# Mandatory password-change recovery

Implementation and disposable tests do not authorize deployment or live account
mutation. The Alpha Gym procedure below is **prepared, not executed**. Deployment
and account recovery require separate operator approval. Never target PROD.

## Diagnosis and provider contract

The operator's DEV read-only snapshot at 2026-10-27 22:09:48 UTC resolves Alpha Gym
through its provisioning ledger and Owner membership. The gate is generation 1,
`change_required`, with password mutation
`2386bd71-6257-4cd8-99d2-3fad8fbe20f5` in `auth_updated`. Operation, generation and
mutation match the Auth app metadata. The original `changePassword()` claim
rejects `pending`, `unknown` and `auth_updated` before any new provider write,
with HTTP 503 / `CREDENTIAL_RECONCILIATION_REQUIRED`. This is the confirmed current
blocker. The initial credential delivery is `sent`.

The original interruption is **not established**. The snapshot's gate update at
19:38:15.453 UTC predates the two later request observations. A logout rejection,
process interruption, or eligibility/completion/audit failure could leave this
state. Auth's later `updated_at` is not a password-change timestamp. Attempt A
(21:24:25.85, HTTP 503, 238 ms) and attempt B (21:38:53.10, JWKS GET, status
unknown) cannot identify the earlier interruption. Nest's default exception
filter does not log built-in HTTP exceptions; startup-only logs do not eliminate
these branches. See [Nest exception filters](https://docs.nestjs.com/exception-filters).

The Supabase Auth Admin password update already revokes refresh sessions. In
official Auth v2.186.0, pinned commit
`effd66245bd981ba5a07aa6b7441ad37578f9b73`:

- [Admin update](https://github.com/supabase/auth/blob/effd66245bd981ba5a07aa6b7441ad37578f9b73/internal/api/admin.go#L191-L214)
  calls `UpdatePassword(tx, nil)` inside its database transaction;
  [app metadata](https://github.com/supabase/auth/blob/effd66245bd981ba5a07aa6b7441ad37578f9b73/internal/api/admin.go#L289-L293)
  is updated in that same transaction.
- [UpdatePassword](https://github.com/supabase/auth/blob/effd66245bd981ba5a07aa6b7441ad37578f9b73/internal/models/user.go#L354-L383)
  persists the password and, with a nil session, deletes all the user's sessions.

Consequently the old follow-up logout can encounter `session_not_found`: it uses
the session just removed. This is a supported explanation, **not proof of Alpha
Gym's historical logout result**. No 401/403 is reclassified as success. The
standalone logout adapter retains its strict result handling.

Installed client versions inspected: Supabase JS/Auth 2.117.2, SSR 0.12.7,
Nest 12.1.0 and Next 16.3.6. Client versions do not identify the hosted Auth server.
Before deployment/recovery the operator must verify the deployed DEV Auth
version and this atomic Admin-update contract against that version. Source
inspection and provider doubles do not establish hosted behavior. A disposable
DEV Auth contract test requires separate provider-operation approval: establish
two sessions, perform one Admin password+unique-receipt update, confirm the exact
receipt, both old refresh sessions rejected, old password rejected, and new
password accepted. Do not log credentials, tokens or provider responses.
See [sign-out semantics](https://supabase.com/docs/guides/auth/signout),
[Admin sign-out](https://supabase.com/docs/reference/javascript/auth-admin-signout)
and [Auth error codes](https://supabase.com/docs/guides/auth/debugging/error-codes).
Access JWTs can survive provider logout until expiry; Gymtrack's cutoff denies
them immediately at its protected boundaries.

## Recovery contract

`POST /v1/me/password-change/resume`, with an empty JSON object, is authenticated
by the existing JWT guard. It accepts no identity, organization, operation,
generation or mutation from the request body. It reads the caller's exact
provider receipt using the existing server-side Admin GET adapter. The adapter
requires the returned principal ID to match. Generation, operation anchor and
mutation must match the owned `password_change` marker exactly.

An exact receipt establishes the committed Admin password transaction and its
revocation under the contract above. It does **not** establish which plaintext
password currently authenticates, or prove that no later out-of-band password
change occurred. That discrepancy needs the controlled checks below.

The completion transaction locks the live gate, rechecks the identity, generation,
Owner/staff anchor, mutation, expiry, revocation and live membership/lifecycle
eligibility, promotes a receipt-confirmed pending/unknown marker if necessary,
and atomically commits completion, the new session cutoff, marker removal and
the `credential.change_completed` audit with operation/generation/mutation.
It never writes Auth or sends another password. Unknown/absent/mismatched
receipts preserve ownership; no lease or timeout clears it. A competing reissue
or completion changes the locked tuple and prevents stale completion. Existing
restricted-runtime policies and triggers enforce the transition; no migration,
grant, RLS or applied SQL changes are required.

The same contract needs the staff operation anchor: staff gates have
`operation_id = NULL` and `staff_operation_id` set. Both the reader and command
now use exactly one anchor. Owner and staff provenance remain distinct.

The web status exposes reconciliation separately from password entry. Safe
allowlisted code/status diagnostics survive Server Actions; arbitrary provider
messages do not. An uncertain result offers status refresh or sign-in, not
another password submission. Completion requires a fresh login. A completed
credential still gives a provisioning organization only first-site setup access.

## Operator deployment steps (separate approval)

1. Require independent review and both required application/database CircleCI
   jobs on the exact MR head, then follow the normal separately approved merge
   and DEV deployment process. This task does not authorize either action.
2. Verify both deployed API and web Git SHAs explicitly, preview/develop target,
   DEV URLs and Supabase project `hlycqcypnlycidpgkkyb`. Do not infer a deployment
   revision from the branch or the earlier deployment IDs. Verify the hosted Auth
   contract above before enabling use of this recovery path.
3. No schema delivery is needed. Independently check the hosted migration ledger
   through `20261024000000` with zero pending using the existing read-only
   delivery verification. Disposable application of the repository's migrations
   does not establish hosted ledger state.
4. Verify a separately approved disposable Owner normal flow and interrupted
   recovery, including provider refresh revocation, before Alpha Gym recovery.

## Alpha Gym procedure requiring exact operator approval

Expected scope:

| Field | Expected value |
| --- | --- |
| Organization slug | `alpha-gym-c02a93ea8a5a` |
| Organization | `b3d67e4f-5e27-40ee-b12d-484ad1011592` |
| Application | `e593d75d-a43d-4f6c-bac6-6379689eaa20` |
| Provisioning operation | `c02a93ea-8a5a-4afe-8bd8-dcc1ba8f3657` |
| Owner Auth identity | `aded67d0-97fd-46bd-9406-b8d8225ae8ac` |
| Owner membership | `a3d4be7e-74c7-4dae-848b-ec0140220a10` |
| Generation / mutation | `1` / `2386bd71-6257-4cd8-99d2-3fad8fbe20f5` |
| Expiry in supplied snapshot | `2026-10-30 17:32:36.496 UTC` |

1. In Supabase **DEV**, execute
   [alpha-gym-password-change-readonly.sql](alpha-gym-password-change-readonly.sql).
   It uses `BEGIN READ ONLY`, resolves the ledger/membership identity from the
   exact slug, and outputs only correlation/state/timestamps, delivery status,
   allowlisted Auth metadata and a matching completion-audit aggregate. Require
   exactly the expected operation/identity, unrevoked Owner, provisioning status,
   unchanged generation/anchor/password mutation and a still-valid expiry.
   Require Auth operation/generation/mutation to match. Stop on any discrepancy,
   unresolved identity, unexpected multiple rows, or unexpected audit result.
   Do not clear markers or substitute dashboard UPDATEs.
2. Resolve the plaintext discrepancy **before completion** under the recovery
   approval: in isolated browser contexts with persistence/auto-refresh disabled,
   make one controlled sign-in with the known temporary credential and one with
   the user's intended new credential. Keep inputs and session material private;
   record only accepted/rejected, observation time and verified principal ID.
   Require temporary rejected and new accepted for this exact Owner. If the old
   credential works, the new fails, both work, either outcome is uncertain, or
   the intended new credential is unavailable, stop. A receipt is insufficient
   to choose a password. Investigate Auth events/out-of-band updates and propose
   a separately approved established Admin reissue; do not attempt one here.
3. In the accepted new-password session visit DEV `/start`. Confirm the recovery
   state. Click **Confirm existing password change** once. The Server Action
   sends `POST https://api-dev.gymtrack.space/v1/me/password-change/resume` with
   `{}` through the existing transport. The API performs a provider GET and local
   atomic completion only. Expected HTTP 201 body is `{ "changed": true }`;
   the Next.js action's HTTP 200 alone does not establish completion.
4. On success sign out locally as prompted, then log in afresh with the same
   new credential. The pre-completion JWT must be denied by Gymtrack's cutoff.
   Where an original pre-update refresh session is securely available, test it
   once and require rejection; do not print or share it. If unavailable, record
   that historical refresh-token evidence as missing. A newly created login
   session is not expected to have been revoked by the earlier password update.
   Provider revocation is established by the verified atomic contract/receipt
   plus the approved disposable two-session contract test, not by a timestamp.
5. Re-run the read-only SQL. Require `completed`, non-null `completed_at`,
   `invalid_before = completed_at`, cleared mutation fields, unchanged generation
   and operation, and exactly one matching `credential.change_completed` audit
   for the original mutation. Auth receipt and original delivery stay unchanged.
   Organization must remain `provisioning` before first-site creation. Verify
   business routes remain denied while `/start` leads to first-site setup.

Concurrency/failure: do not run a reissue or password submission alongside this
procedure. The API nevertheless locks/rechecks the live tuple. Any non-success
or lost response requires a read-only status/audit check first. If already
completed, verify the cutoff/audit and sign in afresh; never repeat a password
write. If still owned, check the exact receipt and eligibility again before
another separately approved resume. Unknown provider reads retain the gate.
Audit/completion failure rolls back cutoff and completion together. Revoked or
ineligible accounts remain denied. If expiry has passed, this procedure stops:
resume must reject it; never extend expiry or clear ownership manually. The
operator must approve a separate existing Admin reissue using authoritative
receipt reconciliation, followed by a new generation's normal onboarding.

## QA-06 evidence still required

- Exact deployed API/web revisions and hosted provider contract verified.
- This exact recovery procedure approved and executed with successful preflight.
- Temporary credential rejected; intended new credential accepted for the Owner.
- Original refresh revocation evidence recorded (or its explicit limitation),
  and pre-completion Gymtrack access JWT denied after cutoff.
- Fresh new-password login succeeds; gate, cutoff and single audit verified.
- `/start` leads to first-site setup; provisioning business routes stay denied.

Real restricted-runtime tests cover recovery/rollback/races and first-site
eligibility using provider doubles. They do not certify hosted Auth, browser
acceptance, Alpha Gym recovery or Sprint 2 approval.
