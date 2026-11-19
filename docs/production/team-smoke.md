# Team smoke checklist — deployed web/API revisions

This is a **manual, owner/team-run** checklist for a controlled DEV release and
its promotion. It proves that a specific pair of deployed revisions still serves
the documented access boundary and Member journey. It is not hosted acceptance
by an agent, not a substitute for CI, and not authorization to deploy, promote,
change provider settings or write to a real customer organization.

Reviewed against application baseline `origin/develop` @ `30257d45`. Paths below
were taken from that source; re-check them if the deployed revision differs. The
owning rules are [delivery status](../simple-delivery.md),
[agent delivery runbook](../agent-delivery-runbook.md),
[environment navigation](../environments.md) and
[CI/review requirements](../agents/git-ci-shipping.md). Product meaning is in
[CONTEXT](../../CONTEXT.md).

**Hard limits.** Use one owned synthetic test gym and at most two synthetic
Members. No suspension/activation, invitation issuance, credential change,
demo-request POST, bulk import, deletion, shared-DEV reset, provider/config
change or unscoped crawl. Agents do not call hosted endpoints; the team records
what it observes. Do not put credentials, tokens or rotating deployment IDs in
the evidence record.

## 0. Freeze both deployed revisions before any request

"Both deployed revisions" means the **API revision and the web revision** of
each stage under test. A stage is either the currently served stable DEV route
or the candidate revision on its preview route. Record one row per app per
stage; do not infer a SHA from a branch name, a merge, a CI status or an older
deployment ID ([delivery status](../simple-delivery.md),
[credential recovery](../credential-password-recovery.md)).

| Stage | App | URL/base URL | Deployed Git SHA | Target | Observed at (UTC) |
|---|---|---|---|---|---|
| Current stable | web | | | DEV (`develop` alias) | |
| Current stable | API | | | DEV (`develop` alias) | |
| Candidate | web | | | preview/candidate route | |
| Candidate | API | | | preview/candidate route | |

Also record the Supabase project observed for each row (DEV project ref from
[environments.json](../environments.json) is the expected one) and the hosted
migration ledger version/pending count. A ready preview does **not** prove the
stable route moved. Run sections 1–5 against each stage and keep results
separate per app; then repeat after promotion (section 6).

Non-destructive readiness probes for every row: `GET /`, `GET /health` and
`GET /health/database` (`apps/api/src/app.controller.ts`,
`apps/api/src/database/database.service.ts`). `200` with a healthy readiness
body is expected; `503`/`5xx` is a stop condition. These routes are public and
read-only.

## 1. Unauthorized direct API

Call the API directly (not through the web app) with **no** `Authorization`
header, then with an invalid/expired bearer. The choke point is
`SupabaseJwtGuard` (`apps/api/src/auth/supabase-jwt.guard.ts`); customer routes
are wrapped by `@CustomerDomainHttp()`
(`apps/api/src/customer-domain/contracts/customer-http.decorator.ts`). Contract:
[customer-domain-api-contract.yaml](../customer-domain-api-contract.yaml).

| Probe | Expected | Stop if |
|---|---|---|
| `GET /v1/me/context` | `401`, no context data | `200`/partial data |
| `GET /members?limit=25&offset=0` | `401` | any `2xx`, member data or names |
| `GET /members/<some-uuid>` | `401` | any `2xx` or a member body |
| `POST /members` with a valid-looking body | `401`; **no row created** | `2xx`, `201`, or a row appears |
| `GET /membership-plans`, `GET /memberships`, `GET /staff` | `401` | any `2xx` |
| `GET /v1/admin/organizations` | `401` (JWT guard before `PlatformAdminGuard`) | any `2xx` or admin data |
| `GET /` , `GET /health` , `GET /health/database` | `200` (public, intentional) | `5xx` |

Verify the "no row created" claim with an **authorized** read of the test gym
list before and after the unauthorized `POST`: the synthetic count must not
change. A valid bearer with a missing/invalid `x-organization-id` header must
fail scope validation (`400`), not fall back to another tenant. Do **not** POST
`/demo-requests`; it is the deliberately anonymous public write and is out of
scope here.

## 2. Unauthorized direct web

Navigate directly to URLs (do not use in-app links). Optimistic routing is in
`apps/web/src/proxy.ts` and `apps/web/src/lib/auth/proxy-routing.ts`; layouts and
Server Components still re-verify identity, so a redirect is only the first
signal, not authorization proof.

| Signed-out direct GET | Expected |
|---|---|
| `/start`, `/dashboard`, `/dashboard/members` | redirect to `/login` |
| `/dashboard/members/new`, `/dashboard/members/<member-id>` | redirect to `/login` |
| `/admin`, `/select-organization`, `/no-access`, `/no-sites`, `/onboarding/first-site` | redirect to `/login` |
| `/login`, `/signup`, `/invite`, `/book-demo`, `/` | render (public) |
| `/login` **while signed in** | redirect to `/start` (never `/dashboard`) |

Check that each redirect drops caller-supplied query/hash rather than acting as
an open redirect (`planProxyRedirect` in `proxy-routing.ts`). After a session
refresh hop the auth cookies must still be present. A protected page rendering
while signed out, a redirect loop, or forwarding of `?next=`-style parameters is
a stop condition.

## 3. Test-gym Member create and read

**Fixture prerequisites (record IDs, never values or tokens).** One synthetic
test-gym organization in shared DEV, `status: "active"`, with at least one
active site; an active Owner account for it whose credential gate is
`completed` (a `403 PASSWORD_CHANGE_REQUIRED` means wrong fixture — stop and
fix the fixture, not the product). Use the stage's `GET /v1/me/context` to
confirm the organization and site and to capture the exact organization ID.
Do not use the Alpha Gym recovery fixture from
[credential-password-recovery.md](../credential-password-recovery.md); that is
a separate approval-gated procedure.

**3a. Direct API (proves the API, not just the UI).** With the Owner bearer and
`x-organization-id: <test gym id>`:

1. `POST /members` with a unique synthetic body such as
   `{"siteId":"<active site>","firstName":"Smoke","lastName":"Member<unique>","phone":"0612345678","email":"smoke+<unique>@example.com"}`.
   Expect `201` and the fixed Member field set (`id`, `organizationId`,
   `siteId`, `firstName`, `lastName`, `phone`, `email`, `status`, `createdAt`,
   `updatedAt`) from `apps/api/src/customer-domain/contracts/resources.ts`.
   `Cache-Control: private, no-store` is expected on the response. Phone/email
   rules are in `apps/api/src/customer-domain/validation/scalars.ts`.
2. `GET /members/<returned id>` with the same header. Expect `200`, the same ID
   and organization/site, and the stored contact values.
3. `GET /members?limit=25&offset=0` and `GET /members?q=<unique>`. Expect the new
   Member in the authorized scope with `limit`, `offset`, `hasMore` — never a
   `total` (frozen page envelope).
4. One negative create with an invalid phone (`06123`) or email: expect `400`
   with `INVALID_MEMBER_PHONE` / `INVALID_MEMBER_EMAIL`, no inserted row and no
   submitted value echoed back. Do not repeat this loop.

Server implementation: `apps/api/src/members/members.controller.ts`,
`members-write.service.ts`, `members-read.service.ts`.

**3b. Web journey (proves the server-rendered path and routing).** Signed in as
that Owner on the web app:

1. Open `/dashboard/members?organization=<test gym id>`: the synthetic Member
   appears; the selected organization is preserved in pagination/search links
   (`apps/web/src/app/dashboard/members/page.tsx`).
2. Open `/dashboard/members/new?organization=<test gym id>`, submit once with a
   unique synthetic name and the active site. Expect a redirect to
   `/dashboard/members/<new id>?organization=<test gym id>`
   (`createMemberAction` in `apps/web/src/app/dashboard/members/actions.ts`,
   `memberDetailHref` in `contracts.ts`). A create result without an ID must
   surface the "uncertain" message and point to the list — never fake success.
3. Reload the detail URL and open it by direct navigation: the record still
   renders (`force-dynamic` page at
   `apps/web/src/app/dashboard/members/[memberId]/page.tsx`). Follow the
   Members breadcrumb back and confirm the organization query survives.
4. Compare the web detail with the direct API read from 3a. Fields must agree.
   The adapter is `apps/web/src/lib/api/customer-api.ts`; the Member validator
   is `apps/web/src/app/dashboard/members/contracts.ts`.

Leave the synthetic Members as evidence or coordinate their cleanup with the
fixture owner. No physical deletion grant is implied.

## 4. Routing and access decisions

Run signed in, with the test gym selected. `/start` is the canonical
post-authentication decision route; its pure rules are in
`apps/web/src/lib/auth/start-routing.ts` and `apps/web/src/app/start/page.tsx`.

| Verified context / client state | Expected `/start` destination |
|---|---|
| Live pending invitation | `/invite` (outranks every workspace decision) |
| Platform Admin, no staff organizations | `/admin` |
| Platform Admin with staff organizations | chooser (`/select-organization`) |
| Staff organizations present | `/dashboard` |
| No staff membership | `/no-access` |
| API unreachable / unusable | render `unavailable` **in place** — never as `no-access` |
| Explicit API denial | render `forbidden` |

Also check: an active Manager without assigned sites reaches the workspace and
sees the genuine no-site state (`/no-sites` is optional recovery, not a whole
workspace denial); an inactive/suspended organization stays readable but offers
no create control; a guessed foreign member UUID returns the not-found/forbidden
state without leaking names. Organization and site selection must always be
re-derived from fresh `GET /v1/me/context` (`apps/web/src/lib/api/me-context.ts`);
client selection is a requested target, never entitlement.

## 5. After promotion

1. Re-read the deployed SHA for **both** web and API on the **stable** route.
   Each must equal the validated candidate SHA recorded in section 0; a preview
   SHA or an older deployment ID is not proof of promotion.
2. Re-run sections 1–4 unchanged on the promoted stable route with the same
   fixture. API and web outcomes are recorded separately.
3. Confirm there is no mixed revision (new API with old web, or vice versa)
   that changes any expected result, and that the alias no longer serves the
   previous revision.
4. Record UTC window, observed SHAs, fixture IDs and per-section pass/fail in
   the issue/MR. Keep the prior revision available for an owner-controlled
   rollback. An app rollback does **not** undo SQL; do not attempt a database
   rollback from this checklist.

## 6. Evidence required before starting

Do not smoke a revision that lacks its own exact-revision gates
([git-ci-shipping](../agents/git-ci-shipping.md)):

- CircleCI validation for that exact head with the complete job set —
  `web-validation`, `api-unit-validation`, `api-e2e-validation`,
  `delivery-validation`, `database-validation`, `member-browser-validation` and
  `validation-gate` — each terminal-success from the same pipeline and project;
  protected-branch validation on the merged SHA; `scripts/ci/circleci-evidence.mjs`
  passing for that head; independent exact-revision approval.
- Real PostgreSQL acceptance (`pnpm test:database`) where business tables,
  grants or RLS are in scope; `pnpm check:contract` where contracts changed.
- Focused local API/web checks and the bounded Member browser journey recorded
  by the implementer. These are local evidence only and never substitute for
  the deployed observations above.

## 7. Stop conditions

Stop the whole smoke, keep the last confirmed step and all unknown outcomes,
and hand reconciliation to the owner. Do not retry blindly, widen the probe set
or perform a hosted write while a condition is open.

1. Any protected API probe in section 1 returns `2xx`/`403`/`404` instead of
   `401`, or leaks member/organization/admin data.
2. An unauthorized `POST /members` creates a row or returns `2xx`.
3. A signed-out protected web URL renders, loops, or forwards a caller-supplied
   redirect target.
4. `/start` reports an outage as `no-access`, routes to the wrong destination,
   or a second organization / guessed ID reveals another tenant's data.
5. Member create returns success but the read-back is missing, mismatched in
   organization/site/fields, or an "uncertain" mutation is shown as success.
6. A `5xx`, a credential-gate denial on an approved Owner, an RLS/tenant leak,
   or a submitted contact value echoed in an error.
7. Deployed API/web SHA differs from the validated candidate, the two stages
   disagree after promotion, or the hosted ledger is not at the expected
   version / has pending migrations.
8. Any result is ambiguous or partially applied. Follow
   [section 6 of the delivery runbook](../agent-delivery-runbook.md#6-stop-and-recover-from-partial-results);
   a note is coordination evidence, not a durable hold.

## 8. Evidence record template

| Section | Stage/app | UTC window | Result (pass/fail/not run) | Observation or link |
|---|---|---|---|---|
| 0 Revisions | | | | |
| 1 Unauthorized API | | | | |
| 2 Unauthorized web | | | | |
| 3 Member create/read | | | | |
| 4 Routing | | | | |
| 5 After promotion | | | | |
| 6 Prior gates | | | | |

Keep fixture IDs and SHAs; omit tokens, cookies, credentials and environment
values. Distinguish implemented, locally tested, merged, deployed and accepted.
