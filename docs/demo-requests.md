# Public Book a Demo requests (GYM-76)

Status (2026-10-21): **merged into `develop` by MR !94 at
`5904c7cb198754cda93fd2efbc9ef7f4a217e524`; shared Supabase DEV is applied
through `20261019180000`.** The owner executed the guarded stage-two command
and supplied a successful `verify-state.mjs after 20261019180000` result.
The owner confirmed this is unused DEV and accepted possible breakage of
older previews; legacy-writer retirement was not independently established.
Preserve both migration receipts and do not rerun either stage. Restricted-runtime
verification at 180000 and authenticated application QA remain outstanding.
This is database-boundary evidence, not application or hosted acceptance.

The HTTP contract is [demo-requests-api.yaml](demo-requests-api.yaml). Product
vocabulary is in [CONTEXT.md](../CONTEXT.md).

## Approved product decisions

The product owner answered both open GYM-72 questions on **2026-10-19** in the
GYM-76 thread:

| Decision | Approved rule |
| --- | --- |
| D4 — business duplicates | **Every distinct submission is recorded.** There is no email-based deduplication and no account-existence oracle. Only a technical retry with the same `Idempotency-Key` and identical normalized body is collapsed. |
| D5 — wording | **"Demander une démo" is a request for review.** The team reviews and answers it. No appointment, calendar slot, approval or email delivery is promised. |

These are recorded here, in the GYM-76 issue and in the MR. GYM-72's design
register (`docs/architecture/sprint2-organization-onboarding-lifecycle.md`) is
left unchanged so its delivery status is not rewritten.

## Delivered behavior

- The French public homepage links to `/book-demo` from the header, hero,
  closing panel and footer. It no longer offers any public signup action.
- `/book-demo` collects exactly four fields — full name, email address, phone
  number and gym name — with visible labels, autocomplete tokens, inline errors,
  a submitting state, a success state and explicit retryable failure messages.
  No marketing field, consent checkbox, CAPTCHA service or email automation was
  added; those need separate policy review.
- The same-origin Route Handler `POST /book-demo/submit` checks the exact
  four-field shape and the retry key, then relays through an explicit anonymous
  server transport. It never resolves a session. Both the relay and the API
  bound the request by actual bytes (8 KiB): the relay reads the stream with a
  hard cap before parsing; the API installs a pre-parse guard that rejects a
  declared length over 8 KiB, a compressed body whose decoded size is hidden,
  and any unverifiable transfer encoding (for example `chunked`). The guard and
  the error filter match the route case-insensitively, as Express routing does.
  A streaming upload that exceeds the relay's cap may surface as a failed
  request rather than a parsed 413; either way it never shows success.
- `POST /demo-requests` (unversioned, NestJS) validates and normalizes, applies
  deployment-wide quotas, and inserts one pending row. A successful submission
  creates **one pending request and zero Auth users, organizations, staff
  memberships or role grants**.
- `GET`/`DELETE`/`PATCH /demo-requests` return 404: there is no public read,
  list, update or delete surface.

## Data and database boundary

Forward SQL: `supabase/migrations/20261019130000_demo_requests.sql`, registered
in `manifest.json` with a reviewed `scripts/db/catalogs/20261019130000.json`
generated from the complete ordered schema: existing migrations → GYM-81 RBAC
(`20261019120000_rbac_foundation.sql`) → demo requests. It was not copied from a
pre-RBAC snapshot or manually combined. The RBAC migration, its checksum and its
`scripts/db/catalogs/20261019120000.json` are preserved byte-for-byte; only the
unapplied demo migration was renamed off the colliding `20261019120000` version.

`private.demo_requests` (FORCE RLS, owner `postgres`) stores the four normalized
fields, server-owned `id`/`status='pending'`/`decision_version=0`/timestamps, an
`idempotency_key_hash` unique digest and a `request_fingerprint` digest. The
decision columns (`decided_at`, `decided_by_auth_user_id`) and the status check
constraint give GYM-77 a stable base. `private.demo_request_rate_limits` stores
cross-instance quota counters keyed by a one-way digest.

Runtime access is intentionally narrow:

- `GRANT INSERT (full_name, email, phone, gym_name, idempotency_key_hash,
  request_fingerprint)` only — status, id, timestamps and decision columns are
  not insertable, so a caller cannot supply them.
- `GRANT SELECT` only on the receipt, key digest and non-PII decision columns
  needed by the idempotency comparison and insert policy. `email`, `phone`,
  `full_name` and `gym_name` are not selectable by `gymtrack_runtime`.
- No `UPDATE`, no `DELETE`, and no grant to `anon`, `authenticated` or
  `service_role`.
- The idempotency `SELECT` policy exposes only the row for the transaction-local
  key digest the trusted API set; the quota table is scoped the same way.

### The technical receipt relation (GYM-77)

A column privilege in PostgreSQL is table-wide while a row-level policy only
filters rows, so the exposure surface of a table is "granted column x visible
row". The public receipt read and the Platform Admin read of applicant PII
therefore cannot live on the same table: the receipt policy is permissive and
key-scoped, so a table that also carries applicant PII would expose that PII
to every runtime transaction holding the matching digest.

`private.demo_request_receipts` (FORCE RLS, owner `postgres`) is that technical
receipt. It holds `idempotency_key_hash` (primary key), `request_fingerprint`
and `created_at` — digests only, no applicant field and no decision state.
Runtime may `SELECT` and `INSERT` only those two digest columns, and the
hash-scoped `SELECT`/`INSERT` policies admit only the transaction-local key the
trusted API set. The applicant PII stays on `private.demo_requests`, where it
is readable through the Platform Admin eligibility policies only.

The forward corrections are:

- `20261019170000_demo_request_receipts.sql` — the expand step. It creates the
  receipt relation, backfills the receipts of the applications that already
  exist, and removes the reviewed table-wide PII privilege. The deployed public
  service keeps working: it still inserts the receipt columns of
  `private.demo_requests` and still reads `request_fingerprint` from it.
- `20261019180000_admin_application_review_isolation.sql` — the correcting
  step. It backfills the receipts of applications the deployed service created
  after the expand step, moves the public receipt read onto the receipt
  relation (`DROP POLICY demo_requests_idempotency_select`) and restores the
  Platform Admin read of applicant PII. After it, a non-Admin runtime
  transaction reads **zero** rows of `private.demo_requests` even with the
  matching receipt digest.

Between the two steps the Platform Admin read of applicant PII does not exist:
the expand step revoked those applicant columns and only the correcting step
restores them. The Admin application review surfaces are therefore **temporarily
unavailable** at that intermediate boundary. That window is expected and is not
a failure of either step, and it is not a success gate for stage one. The
public submit/replay/conflict path is unaffected there, because it never reads
an applicant column back. The exact operator order is in the migration runbook:
[Coordinated GYM-77 / GYM-90 / GYM-91 operator checklist](database-migrations.md#coordinated-gym-77--gym-90--gym-91-operator-checklist).

### The cutover, and the race it has to close

The correcting step removes the public receipt policy. If a legacy writer
commits an applicant row after that step's backfill but before the policy is
gone, the row has no technical receipt, and the repaired service can no longer
heal it: the legacy receipt policy is the only way it could read the digest,
so a retry of that key would answer with a service failure instead of a
replay.

"Deploy the new API first" does not close that race on its own: an old
instance can still be accepting requests, and a transaction it already
started can still commit. The staged cutover closes it with a lock instead of
with an assumption:

- the staged procedure holds a writer-blocking lock on
  `private.demo_requests` in the same transaction that installs the correcting
  migration, so a legacy writer either committed before the backfill snapshot
  — and is covered by it — or is still blocked when the policy disappears;
- the lock wait is bounded, so a stuck writer fails the step rather than
  hanging it;
- the boundary proof then re-reads the target and fails if any applicant row
  has no receipt, so a cutover that did not reach the invariant is reported
  instead of being declared done.

The exact commands, the deployment precondition between the two steps and the
recovery behaviour are documented in
[the migration runbook](database-migrations.md#staged-cutover-apply-gym-77).

The staged procedure checks the live target before it writes anything: the
creator identity and role attributes, the recorded migration history, and the
live private schema against the reviewed catalog of the recorded history. A
target whose schema is ahead of its history — a migration that committed
while its history row was lost — is refused with the version named, and the
migration is never run again.

The API uses `DatabaseService.withAnonymousWrite`, which binds no identity and
sets a 5 s statement timeout and 2 s lock timeout. It is deliberately separate
from `withIdentity`/`withIdentityWrite`; no protected business query may use it.
The application row and its technical receipt are written in that one
transaction, so a failure can never leave a receipt that makes a later retry
look successful.

## Abuse protection

- Counters live in PostgreSQL, not process memory, so the limit is
  deployment-wide across Vercel instances. `INSERT ... ON CONFLICT DO UPDATE`
  serializes concurrent instances on the counter row.
- Explicit thresholds: **5 submissions per client address per 10 minutes** and
  **60 submissions globally per hour**. Both are exported, testable constants in
  `demo-requests.contract.ts`. The global counter is the backstop that address
  rotation cannot escape.
- Client addresses are never stored raw or logged: only
  `sha256(address)` is used as a bucket key. Quota rows older than 24 h are
  deleted opportunistically by a narrowly scoped DELETE policy.
- Trusted address handling: the API trusts `x-forwarded-for` only for the
  configured number of proxy hops, counted from the right, and fails closed to
  a shared `unknown` bucket for malformed or short chains. Vercel overwrites
  `x-forwarded-for` at its edge, so hosted deployments use one hop. The web
  relay forwards the visitor address only with the server-only
  `DEMO_REQUEST_RELAY_SECRET`; without it the API uses its own peer address.
  Direct API calls are still allowed and are bounded by the same per-address and
  global quotas.
- Environment dependencies: `DEMO_REQUEST_RELAY_SECRET` (server-only, same
  value in web and API) and `DEMO_REQUEST_TRUSTED_PROXY_HOPS` (default `1` when
  `VERCEL=1`, otherwise `0`). See both `.env.example` files.

## Retry, duplicate and failure semantics

- Technical retry: the browser keeps the `Idempotency-Key` for an unchanged
  payload. A same-key/same-body replay returns the same neutral receipt (200)
  with no second row. A same-key/different-body request is 409 and changes
  nothing. Two concurrent same-key requests serialize to one created row.
- Business duplicate: a different key with the same email creates a second
  pending row (approved D4); the Admin queue/GYM-77 resolves it. The response
  never reveals whether an address already applied.
- Failure: any database error, timeout or ambiguous outcome becomes 503 with a
  fixed message that says the outcome could not be confirmed, not that the
  request was not recorded. The browser keeps the same key so a safe retry is
  neutral, and a 2xx without the documented `pending` receipt is also treated
  as unconfirmed rather than success. `Retry-After` accompanies 429.
- Browser deadline: the form wraps the relay `fetch` and the response body read
  in one named 15 s deadline (`SUBMISSION_DEADLINE_MS`), which leaves the 10 s
  upstream API transport room to complete normally. Aborting cancels a stalled
  request or body read, clears the timer, re-enables the form and shows the same
  neutral message; it never shows success, never resubmits automatically, and
  preserves the idempotency key for the unchanged payload. A late completion
  from a superseded attempt cannot overwrite the current screen.

## Signup and invitation boundary

`/signup` is retained because the legacy staff invitation flow needs invitees to
create the Auth account tied to an invitation; the invitation remains browser-
only and acceptance is unchanged. It now states that public gym signup is
closed and links to `/book-demo`. A bare Auth signup still provisions no
organization, Owner or staff membership, so it is not a path to gym access.

GYM-87 owns the provider/invitation cutover: outstanding invitation policy,
revoking or narrowing legacy first-Owner issuance, `/start` routing and the
final `/signup` retirement. This ticket does not revoke invitations, disable
provider signup globally, or claim complete signup retirement while that
dependency remains.

## Downstream contract

- **GYM-77** consumes `private.demo_requests`: `id`, `full_name`, `email`,
  `phone`, `gym_name`, `status`, `decision_version`, `submitted_at`,
  `updated_at`, `decided_at`, `decided_by_auth_user_id`. It adds its own Admin
  grants/policies and must not return `idempotency_key_hash` or
  `request_fingerprint` as applicant data. List by `status, submitted_at`
  (index present). The applicant PII is readable through the Platform Admin
  boundary only; the technical receipt it compares lives on
  `private.demo_request_receipts`, so the receipt read carries no applicant
  field. The Admin review routes live under `/admin/applications`, not under
  the public `/demo-requests` path, so the public intake surface stays a
  single anonymous submission.
- **GYM-78** adds the approved-request provisioning link and Owner policy. This
  ticket does not implement approval, provisioning or any tenant grant.

## Verification performed

- API unit/HTTP: `src/demo-requests/*.spec.ts` and
  `test/demo-requests.e2e-spec.ts` (validation, unknown-field rejection,
  formatted and raw-bounded phone, idempotency, retry, pre-parse 8 KiB and
  chunked-rejection guard, 413/429/409/503 mapping, no public read, no identity
  required or trusted). `pnpm check` is exit 0 on the merged tree: web 626, API
  unit 400, API HTTP 48, delivery 126 pass + 5 environment-skipped.
- Real PostgreSQL (disposable, loopback only, PostgreSQL 17.11):
  `pnpm test:database` is 13 files / **208 passed** after the RBAC merge,
  including `test/demo-requests.integration.test.ts` (11 tests): one pending row
  with zero Auth/organization/staff side effects, replay, changed-body conflict,
  approved D4 duplicates, per-address and global quotas, concurrent same-key
  serialization, quota cleanup and direct-runtime denial (PII read, update,
  delete, status injection, no `anon`/`authenticated`/`service_role` grants).
  `node scripts/db/check-history.mjs develop main` exits 0.
- Web: Node tests for validation, idempotency, the submission deadline, viewer
  address resolution, relay mapping/transport and the structural GYM-76 guards.
  Playwright `tests/e2e/book-demo.spec.ts`: **24 passed** across desktop + Pixel
  7, including empty-input focus, exact four-field payload, rate-limit and 503
  retries reusing the same key, a malformed 2xx that is not shown as success,
  oversized-body and over-bound-phone rejections, a stalled submission that hits
  the browser deadline and retries with the same key, and the invite-only
  `/signup` notice.
- The merge preserves GYM-81’s RBAC schema, authorization, UI restrictions,
  tests and default-disabled rollout; its migration, checksum and catalog are
  byte-for-byte unchanged. RBAC/GYM-85 regression tests run in `pnpm check` and
  `pnpm test:database` alongside the demo suites.
- Independent final-SHA reviews were obtained from different provider agents.
  Round 1 findings were fixed (pre-parse/actual-byte body bound with chunked and
  compressed rejection, no false success on a malformed 2xx, separate raw phone
  bound, neutral ambiguity copy, malformed forwarded chains fail closed). Round 2
  additionally required case-insensitive route matching for the guard/filter and
  the relay's own stream cap. Round 3 required complete bracket/optional-port
  validation for forwarded addresses and the raw phone bound in the client form.
  Round 4 required the port range check in both address parsers and a raw-length
  check before trimming. Round 5 reviewed the final code head and returned
  **READY with no findings**. All findings are fixed and covered by tests.

## Historical delivery evidence (2026-10-20)

The shared DEV migration receipt records versions through
`20261019170000`, including `20261019130000_demo_requests.sql`. The
`20261019180000_admin_application_review_isolation.sql` stage is not applied:
the owner has not confirmed legacy-writer retirement and drain. Admin
application review therefore remains unavailable at the current boundary.
The owner handles provider deployment and hosted acceptance; local HTTP
results must be recorded as local acceptance. See MR !95 for the current
checks, receipt reference and compatibility condition.
