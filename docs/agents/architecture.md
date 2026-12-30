# Architecture, security and stack reference

Read the section your task touches:
[database and authorization](#database-and-authorization-boundary) ·
[session expiry](#session-expiry) ·
[module boundaries](#module-boundaries-and-ownership) ·
[design and RLS principles](#design-principles-yagni-kiss-dry) ·
[API reference](#api-implementation-reference) ·
[web reference](#web-implementation-reference) ·
[task map](#task-and-reference-map) ·
[official docs](#stack-ownership-and-official-docs)

## Module boundaries and ownership

Gymtrack has two deployable apps — Next.js web (`apps/web`) and modular
NestJS API (`apps/api`) — backed by Supabase Auth and PostgreSQL (Drizzle /
Postgres.js). Keep new domain features in Nest modules, not separate services.

| Boundary | Responsibility & example |
| --- | --- |
| Web feature | Pages, components, Server Actions (`apps/web/src/app/dashboard/members/`) |
| Web transport adapter | Verified identity, outbound HTTP, safe results (`apps/web/src/lib/api/server-api.ts`, `customer-api.ts`) |
| API HTTP adapter | Decode/validate input, call service, map responses (`apps/api/src/members/members.controller.ts`) |
| Domain operation | Permission-aware services; pure rules (`apps/api/src/payments/calendar.ts`) |
| Database unit of work | Identity transaction, live scope, locking (`apps/api/src/database/database.service.ts`, `customer-scope.ts`) |
| Durable integrity | Versioned SQL (`supabase/migrations/`), grants, constraints, RLS, idempotency |
| Environment & release | Local DEV: [Infisical or local env files](../../AGENTS.md#env-variables). Hosted: encrypted config repo (`trackgym101/-gymsas-config`), [delivery](../delivery.md), [rollout](../production/rollout.md) |

The API never imports web code; browser code never imports database or server
transports. Avoid sibling-controller calls and `forwardRef` cycles.

## Design principles (YAGNI, KISS, DRY)

- **YAGNI:** Implement today's accepted behavior; do not add generic CRUD
  engines, speculative flags, or extension points without a real caller.
- **KISS:** Prefer plain functions and straightforward control flow over clever
  abstractions or class hierarchies.
- **DRY (rule of three):** Give each business rule one owner, but keep
  request, persistence, and response allowlists explicit at their own
  boundaries; tolerate duplication twice and abstract on the third real
  occurrence.
- **No explanatory comments:** Express intent through domain names, types, and
  focused functions (keep durable constraints in Markdown docs and task history
  in issues/MRs; preserve only machine-required directives and applied SQL).
- **Optimize from evidence:** Review query, transaction and request paths in the
  code by default. Measure before/after with representative data when the owner
  [asks for it](../../AGENTS.md#local-verification), and never claim an unmeasured gain;
  keep transactions short and remote I/O outside them; never weaken locks,
  grants, or authorization for speed. PostgreSQL 17 expands RLS policies per
  table reference, so planning cost grows with each repeated reference to an
  RLS table in one query; read it once (for example in a `MATERIALIZED` CTE).
  Row-independent policy authorization sets can use uncorrelated `IN`
  subplans, but avoid turning a selective parent lookup into a hashed scan of
  the whole child table; prove both selective and full-scan plans plus exact
  visible-row parity before changing a policy. Multi-table commands such as
  register-and-collect stay sequential statements (its cash PIN policy and
  replay record are read as scalar subqueries of the site and plan selection,
  which the write then reuses, and its two command records share one
  statement): writable-CTE siblings share
  one snapshot and command id, so `validate_membership_period`,
  `validate_period_settlement` and `private.can_insert_payment` cannot see rows
  inserted beside them. Policies read session settings
  as `(SELECT current_setting(...))` (or inside a scalar `(SELECT ...)`
  subquery) so PostgreSQL evaluates each one once per statement as an InitPlan
  instead of once per row; new policies keep that form. A `SELECT` policy that
  needs the platform-admin check calls
  `(SELECT private.actor_is_platform_admin())` instead of repeating the
  `private.platform_admins` subquery in each policy. The function is
  `SECURITY INVOKER` and adds no privilege. `SELECT` policies on business tables get the caller's gyms and
  sites the same way, from the `private.actor_*_ids()` helpers:
  `organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])`.
  In PostgreSQL 17 measurements, membership subqueries nested in
  these policies made up most of the planner memory of a dashboard, and a
  backend stayed close to the size of its largest plan. The helpers are
  PL/pgSQL so a connection can reuse the plans of their queries; the
  SQL-language versions were planned again on each execution there. They are
  `SECURITY INVOKER` and `STABLE`, read live rows through the policies of
  `app.staff_memberships`, `app.site_assignments` and
  `app.staff_role_permissions`, and are called in an uncorrelated scalar
  subquery with constant arguments. Rules for them:

  - A site helper may replace a gym and site check only where a foreign key
    ties the row's site to its gym. `customers`, `memberships`,
    `site_assignments`, `payments` (`collected_site_id`),
    `announcement_sites`, `dashboard_cash_collectors` and
    `dashboard_cash_site_state` have a composite key to
    `app.sites (organization_id, id)`. `membership_periods` gets it through
    its key to `memberships`, and `dashboard_cash_daily` through its key to
    `dashboard_cash_collectors`. Keep one of these forms on a new table.
  - A member can move to another site. `memberships` and `membership_periods` follow by
    `ON UPDATE CASCADE`, which bypasses row security, and only
    `private.move_member_site` may start it. `payments.collected_site_id` never
    changes, so do not assume it equals the site of the period.
  - A record that must follow the member, such as `member_reminders`, stores no site. Its
    `SELECT` policy asks whether the caller sees the row in `app.customers`.
  - `customers.archived_at` hides a member from daily lists. Row security does not: a new
    list of members, memberships or amounts must use `memberArchived` or `outsideArchives`
    from `apps/api/src/members/member-archive.ts`.
  - `actor_custom_role_ids` and `actor_staff_membership_ids` decide who reads
    `announcement_roles` and `announcement_people`. Those tables have a
    composite key to `app.staff_roles` and `app.staff_memberships` by
    `(organization_id, id)`. `announcement_reads` uses the second helper for
    the reader's own rows and has the same key to `app.staff_memberships`.
    `staff_notifications` does the same and also checks the site of the item; only
    `private.add_staff_notification` adds its rows.
  - `actor_visible_*` covers the caller's own memberships plus the staff
    administration and invitation settings. A new `SELECT` policy on
    `app.staff_memberships` does not widen `app.organizations` or `app.sites`
    until those helpers include it.
  - PostgreSQL cannot see a policy loop through a function. Never read a table
    in a helper whose own policy calls that helper.
  - A cheaper policy can change a reusable plan elsewhere. Add the version pair
    to `rls-initplan-parity.integration.test.ts`. Compare the ledger first page,
    lists and dashboard at the 100,000-member scale when a benchmark is
    requested, otherwise report that comparison as unrun.

  Permissive policies stay separate: PostgreSQL already ORs them in one plan,
  so merging them adds no speed, and their names are load-bearing for
  `/health/database`, admin readiness checks and `context-policies.json`.
  Under RLS a caller predicate can be an index condition only when its
  functions are leakproof: `uuid` and `text` equality qualify, while `LIKE`, `ILIKE` and `lower()` do not. When a
  database run is requested, prove a new index with `EXPLAIN` as `gymtrack_runtime`,
  not as the table owner. Otherwise report the plan as unproven.
  High-scale read paths use pre-computed projections (`dashboard_cash_daily`, `dashboard_cash_collectors`,
  `dashboard_cash_site_state` for dashboard cash totals, with guarded fallback
  only when a site is not ready) and seek pagination with a reusable first-page
  plan (`app.payments` Caisse ledger) rather than full-table scans or deep
  `OFFSET` queries. Cross-tab and cross-device announcement freshness uses
  private Supabase Realtime broadcast (`realtime_auth.announcement_channels` +
  `announcement_hints_receive` on `realtime.messages`) rather than idle client
  polling.

## Database and authorization boundary

- Supabase Auth issues JWTs; the API `jose` verifier validates signature,
  issuer, and audience, resolves live access, and sets transaction-local
  `gymtrack.auth_user_id` via `withIdentity` (reads) or `withIdentityWrite`
  (writes). Keep every protected query on the supplied `tx`; never set identity
  at session scope or treat a client-submitted org/site ID as entitlement.
  Credential-gated reads (`withAllowedIdentityRead`) and writes
  (`withAllowedIdentityWrite`, including every `withCustomerWrite`) bind
  identity, read timeouts (writes pass none), the live gate row and the session
  check in one statement through the `SECURITY INVOKER`
  `private.bootstrap_session_read`,
  which runs with full RLS as `gymtrack_runtime`; the gate decision itself
  stays in the API, and the organization mutex and fresh scope read remain
  separate later statements. Apply its migration before deploying the API,
  because a missing function fails every gated read and write closed with
  `CREDENTIAL_STATUS_UNAVAILABLE`.
- Drizzle/Postgres.js connects as restricted `gymtrack_runtime` (never
  superuser, table owner, `BYPASSRLS`, or privileged role member). Verify
  narrow grants, `ENABLE` + `FORCE ROW LEVEL SECURITY`, and policy predicates
  as `gymtrack_runtime`. Security-definer functions must document why needed,
  pin `search_path`, validate inputs, restrict `EXECUTE`, and test abuse paths.
  The restrictive `credential_gate_business_access` policy covers the cash
  settings, PIN and verifier tables as well, so a new table that lets a caller
  read their own row by identity needs it too.
- Business tables are never exposed directly to browser Supabase Data API
  (`anon`/`authenticated`/`service_role`).
- The API uses Supavisor transaction mode (port `6543`) with `prepare: false`,
  `max: 4` for concurrent Vercel Fluid Compute requests, `idle_timeout: 25`
  to keep connections warm between requests, `max_lifetime: 1800` to bound
  stale sockets, and `connect_timeout: 10`.
  `fetch_types: false` skips the per-connection `pg_type` array lookup, so
  postgres.js returns array columns from raw SQL as unparsed text: project
  arrays as `to_jsonb(...)` (Drizzle `.array()` columns parse themselves).
  Migrations use session mode (port `5432`) for session advisory locks.
  With only four slots, long transactions make read-pool admission waits, not
  query time, dominate route p95 under load. `ReadAdmission` therefore admits
  at most two heavy reads (Dashboard overview, Owner ledger, cash summary) at
  once and wakes queued light reads first, so context, bell and list reads
  keep a free slot while heavy reads run. Both lanes share the 32-request
  queue cap and their acquisition deadlines.
- Connection lifecycle review on 2026-12-29 found pending/active slot
  accounting decremented in `finally`, checkout failures released safely, and
  `onModuleDestroy` closing the client. Hosted pooler churn was not measured;
  do not change the frozen pool settings or driver without an authorized
  connection-lifecycle capture and the [driver acceptance thresholds](testing.md#driver-comparison-limits).
- Keep JWTs, auth headers, tokens, credentials, and raw PII out of logs.

### Session expiry

Every session ends at the earlier of two server limits: eight hours after
`auth.sessions.created_at`, and one hour after its last recorded activity. The
signed `session_id` claim selects the session, the database clock decides, and
nothing extends the eight-hour limit.

- **Enforcement.** `private.session_is_active` runs inside the existing gate
  statement (`private.bootstrap_session_read`), so a normal read or write adds
  no transaction, statement, row lock or write. It checks that the session row
  still exists, belongs to the caller and is inside both limits. A session that
  was logged out, revoked, expired or belongs to someone else answers `401`
  `SESSION_INVALIDATED`; a database error answers `503`. A token without a
  valid `session_id` is refused before any query. Routes marked only
  `@CredentialGateExempt()` still get the session check in one short read by
  the guard; `@CredentialGateInService()` says that the service checks the gate
  and the session itself.
- **Deadline recovery.** When local deadlines are missing or unusable, the
  browser makes one uncached `GET /session/activity` through the web relay. The
  API reads the remaining times in a gated read-only transaction. A page that
  just opened stays visible during this check, because the server has just
  authorized it, and a `401` opens `/login?reauth=1` like the server redirects
  do. On a page that was already open, the check hides protected content first
  and a `401` ends the session. After an outage or a timeout the
  page stays hidden and the browser tries again after 5, 15 and 30 seconds, then
  only on **Réessayer**, a return to the tab or a restored connection, with at
  most one automatic check per 5 seconds. There is no idle polling.
- **Several tabs.** Each tab keeps the later confirmed idle time and the earlier
  8-hour limit of its own memory and `localStorage`. A renewal that cannot be
  stored removes the old copy instead. A tab whose idle time ends without a
  stored copy that confirms it hides the page and asks the server once before it
  ends the shared session. If the browser refuses both the write and the removal,
  another open tab can still end the session on the old copy.
- **Renewal.** Only `POST /session/activity` renews. The browser sends it after
  a real key press, click, touch or wheel, never for page loads, token
  refreshes, access checks, Realtime events or other automatic requests. An
  API request by itself is therefore not activity. The caller can renew only
  its own session, and only while it is still active.
- **Timing tradeoff.** The database rewrites the activity time at most once per
  five minutes, and the browser asks again after 5 minutes 15 seconds. Input
  inside that window is not recorded, so an idle session ends 55 to 60 minutes
  after the last input (54 minutes 45 seconds at worst), never later than 60.
  This saves one write and row lock per request.
- **Token refresh.** `public.custom_access_token_hook` refuses to issue or
  refresh a token after either limit, never renews activity, and caps `exp` at
  the earlier limit. Supabase Auth computes `expires_at` before the hook runs,
  so the web client rewrites it from the signed token
  (`src/lib/supabase/token-expiry-fetch.ts`). Without the hosted hook, API
  checks still hold, but refresh keeps issuing tokens that the API refuses.
- **Refresh near the end.** A refresh cannot move a capped `exp` until activity
  is renewed, yet Supabase refreshes on every read in the last 90 seconds. For
  a token issued with 120 seconds or less, the same file answers a refresh with
  the unchanged stored session until half of that life is left. One client
  therefore sends at most seven refreshes before the end instead of one per
  read, and a renewed session gets a longer token before the old one expires.
  Requests that refresh at the same moment still each send their own.
  A stored lifetime that disagrees with a correct `expires_at` is corrected when
  the token arrives, so reuse never extends the window. Identical session cookies
  are not written again. The Supabase client still emits `TOKEN_REFRESHED` for
  each reused answer; with an unchanged token, Realtime sends nothing.
- **Realtime.** Restrictive policies check the signed user and session against
  `auth.sessions`. Until the hook or a renewal creates the activity row,
  creation time starts the idle window. Channel checks never extend it. Realtime caches channel
  authorization until the token expires, which is why the hook caps `exp`. The
  disconnect of an open hosted channel must be proved on DEV; a policy test
  cannot prove it.
- **Existing sessions.** There is no trusted history to import. A session
  without an activity row counts as inactive since its creation, so sessions
  older than one hour need a new sign-in when the API is deployed. Never fill
  the table from browser or refresh times.
- **Outside this boundary.** Service-role and Auth Admin credentials bypass
  RLS, so user-initiated Storage access must go through the guarded API.
  Public buckets and signed URLs are not limited by session rows; none are used
  for private data today, and a new direct-access feature needs its own limit.

The browser behavior is in the [UI guide](../UI-UX.md#session-end-warning) and
the rollout order in the
[migration runbook](../database-migrations.md#session-expiry-migration-and-hook).

## API implementation reference

Read with the [API rules](../../apps/api/AGENTS.md). Source paths are relative to
`apps/api` unless they start at the repository root.

This is an ESM/NodeNext app: runtime relative imports use `.js`; decorator injection tokens must exist at runtime, not only as erased type imports.

### API modules and entry points

- Controllers validate/map HTTP; injectable services implement operations. Export dependencies explicitly through domain modules. Reuse existing helpers before introducing a repository layer/shared package; do not import the web app.
- Customer operations start in `src/customer-domain`, `src/members`, `src/membership-plans`, `src/memberships` and [their contract](../customer-domain-api-contract.yaml). Calendar/financial work uses `src/payments`, [its scope](../api/payments.md) and [contract](../payment-periods-api.yaml). `cash-command.controller.ts` owns cash recording, reversals, cash-code issuance and cash PIN policy commands.
- Module map: `src/gym-subscriptions` owns the GymTrack plans and what each gym has, `src/member-reminders` owns the confirmed reminders that the member and deadline routes share, `src/message-texts` owns the WhatsApp texts each gym writes, `src/offers` owns the offers on membership plans, `src/auth` verifies identity, `src/me` resolves live access context, `src/platform-admin` guards platform capability, `src/admin-*` implement Admin Lite operations, `src/owner-invitations` handles invitations and `src/database` owns the restricted connection, schema mappings and transaction helpers.
- Reuse platform-admin guard/provisioning/lifecycle contracts for admin work. The canonical Admin Lite SQL foundation is existing history, not a migration to recreate. New application routes omit `/v1`; moving existing `/v1/me/context` requires coordinated caller/tests. Supabase `/auth/v1` is unrelated.

### API identity, credential gate and transactions

- `src/auth/supabase-jwt.service.ts` verifies signature, issuer, audience, subject and authenticated role. Identity comes from the verified token; organization membership/site access is resolved live. Do not accept body/header user identity or replace this with a tutorial auth stack.
- Protected reads use `DatabaseService.withIdentity` (or `withAllowedIdentityRead`), writes use `withIdentityWrite` (or `withAllowedIdentityWrite`). Gated reads and writes bind `gymtrack.auth_user_id`, read/write timeouts (`10s` statement / `3s` lock on writes) and the live credential gate row with its session check in **one** SQL call via `SECURITY INVOKER` `private.bootstrap_session_read`—never add a separate pre-check query. Customer-domain writes go through `withCustomerWrite` (one bootstrap statement, organization lock, fresh scope, then business work). Mark such routes `@CredentialGateInTransaction()` so the guard does not open a separate gate transaction, and add them to `src/auth/credential-gate-inventory.spec.ts`. Pass raw input to the service and validate it after the gate, before acquiring the organization lock. Never recheck the gate to translate a validation failure. Routes with database or provider work outside `withCustomerWrite`/`withAllowedIdentity*` stay guard-gated. Every related query, audit insert and scoped lookup uses the supplied `tx`, never `database.db` outside `src/database/` (except unauthenticated public invitation acceptance in `src/owner-invitations/`). Do not substitute `SET LOCAL ROLE` or `request.jwt.claims`.
- Customer operations reuse `withCustomerRead`, `withCustomerWrite` and `customerPredicate` in `src/customer-domain/scope/customer-scope.ts`; writes include the organization mutex and fresh permission resolution. See `src/members/members-write.service.ts` for an existing path. Preserve API checks plus restricted-runtime RLS/constraints; platform-admin status does not imply business access.
- Keep atomic writes, idempotency records and audits together. Use constraints/affected-row checks for races and test rollback/conflict. Avoid remote calls inside open transactions. Singleton providers may hold safe dependencies, never a caller's token/tenant/request state; do not add request-scoped providers merely to pass identity already available as an argument.
- Lock, pool, RLS and projection rules: [performance by default](../../CODE-STANDARDS.md#3-performance-by-default). `ReadAdmission` keeps heavy reads (dashboard overview, Owner ledger, cash summary) to two slots so light reads (context, `/access-check`, bell, lists) never starve.
- [Session limits](#session-expiry) are part of the gate. `@CredentialGateExempt()` alone keeps a session check in the guard; use `@CredentialGateInService()` only when the service evaluates the gate in its own transaction. Never renew activity outside `POST /session/activity`. `SupabaseJwtService.verify` always returns a UUID `sessionId`; the gate skips the session check only when it is `undefined`, which exists for tests that replace `verify`.
- `src/database/database.service.ts` owns the Postgres.js client and serverless connection limits. Preserve its reviewed pooling/prepared-statement settings unless the task specifically changes hosting/connection behavior with evidence. Ordinary runtime stays non-owner, non-superuser and non-BYPASSRLS.

### API validation and mapping

- Treat body/query/path/header values as unknown. Reuse feature validators (`src/customer-domain/validation`, `src/payments/validation.ts`), reject unintended writable fields, bound pagination and make coercion explicit. TypeScript annotations alone do not validate requests. New validation libraries/global pipes require an intentional change, not tutorial copying.
- Preserve the feature's error contract. Customer routes use `CustomerDomainHttp` and their domain exception filter; do not make that filter global across unrelated admin/context routes. Translate known conflicts and return deliberate response shapes. Never expose raw SQL/provider errors, credentials or false write success.
- Public resource types and response mappers use a fixed field allowlist. Follow `src/customer-domain/contracts/resources.ts`'s `Member` and `toMember`: adding a table column must not widen the public contract. Test the real mapper with an extra internal property and preserve null/date semantics. Reuse existing HTTP key assertions where they already cover the operation.
- Keep exact decimal and bigint money semantics, site-local dates and UTC timestamps. Use existing calendar/validity functions and captured agreement terms; do not derive period amounts from a mutable plan or use JS Number for bigint money.
- Change HTTP contracts, validators, response mapping and callers together. `pnpm check:contract` applies base structural/conformance checks to the tracked OpenAPI specs and keeps the frozen customer-domain assertions. It is not a full conformance scanner; contracts still need YAML/reference review and relevant HTTP/response tests, and missing automated coverage must be disclosed.
- Keep essential startup validation in `src/runtime-config.ts`, wired through `ConfigModule`. Validate only values required by the operation/process; preserve optional integration behavior and supported local fixtures. Errors name invalid variables without echoing their values. URL syntax validation does not prove database/Auth connectivity.

### API verification

Review changes against [the canonical lint and suppression policy](../../CODE-STANDARDS.md#2-types-boundaries-and-contracts). Check unsafe or chained assertions, explicit `any`, lint and TypeScript suppressions, expanded rule exceptions, and reduced lint severity or coverage. Preserve validation and regression assertions when resolving findings. Unused directive checks complement review of active suppressions.

Run [code checks only](../../AGENTS.md#local-verification) by default. The [verification decision table](testing.md#choose-your-verification-path) lists the opt-in runtime paths. When the owner asks for the shared DEV runtime, use `pnpm dev:api` with [Infisical DEV `/api` or local env files](../../AGENTS.md#env-variables), DEV Auth and restricted runtime `DATABASE_URL` (never migration credentials) per [local setup](../database-migrations.md#local-application-development). `/health` is liveness; `/health/database` checks runtime role/business RLS and the credential gate's mapped read projection, runtime SELECT access, effective RLS, FORCE RLS and non-ownership. This does not certify every feature table/policy, provider configuration or functional acceptance. See the [onboarding delivery boundary](../database-migrations.md#historical-boundary-notes).

Tests use Vitest: unit `*.spec.ts`, in-process HTTP `*.e2e-spec.ts`, and real PostgreSQL `test/*.integration.test.ts` have separate configs. Reuse `test/support/customer-postgres-harness.ts` and owned synthetic fixtures. Test input/error contracts, missing/invalid identity, custom-role stored vs. activated grants (`RBAC_CUSTOM_ROLE_ACTIONS`), success and tenant/site denial; business-table changes require real PostgreSQL/RLS acceptance even without SQL edits, from CI or a requested local run. Mocks cannot establish policy safety.

Preview with [`pnpm verify:smart --plan`](testing.md#changed-test-runner-and-focused-checks), then run the relevant static checks and focused pure unit tests yourself. Do not run `--quick` or `--final` automatically: they can start runtime work. [Report the boundary proof that was not run](testing.md#report-unrun-proof). Do not run `pnpm check:api` or full local suites by default; the complete API pipeline remains in required CI. Broaden locally only for an explicit request. Follow [agent execution](workflow.md) for opt-in delegation, per-machine heavy-job coordination and Windows/Linux shell handling. `pnpm test:database` supplies separate disposable acceptance when the owner asks for it; optional local PostgreSQL is not an app-start requirement, and CI must still supply required real database proof. Schema/grants/RLS changes follow the [migration runbook](../database-migrations.md); API-only work does not claim migration ownership. Finish with current-head CI/review evidence in the [task workflow](workflow.md).

### API Observe instrumentation

Integrate Observe **once** at API bootstrap (`src/observe.ts`); never add vendor hooks to feature modules or replace the database driver. It is off by default, stays off in production, CI and non-`develop` previews ([enablement](../observability/runtime-monitoring.md#api-observe-hosted-trial-evidence)), and keeps source context, body capture, log forwarding, runtime metrics and outgoing spans disabled with query strings redacted. Add custom spans only with demonstrated need and privacy review; the vendor may still record URL path parameters and error messages, so real customer traffic needs hosted privacy acceptance of both first.

## Web implementation reference

Read with the [web rules](../../apps/web/AGENTS.md). Source paths are relative to
`apps/web` unless they start at the repository root.

### Web request path

- `src/app/dashboard` is the staff entry and `src/app/admin` the separate platform-admin area; `login`, `forgot-password`, `reset-password`, `signup`, `invite`, `select-organization`, `no-access` and `no-sites` cover explicit session/access journeys. A `401` usually means an invalid or expired session, while no-access/no-sites states can be legitimate.
- `src/proxy.ts` refreshes Supabase cookies and makes optimistic routing decisions. It passes the request through when verification fails transiently (network, timeout, 429, 5xx) and for the `PROXY_PASSTHROUGH_ROUTES` JSON/export handlers, so every page and handler must keep verifying identity itself. `src/lib/supabase/server.ts` verifies claims; `src/lib/api/auth.ts` adapts verified request identity. Do not trust `getSession()` alone or treat Proxy/layout rendering as authorization for an operation.
- `src/lib/api/server-api.ts` owns outbound bearer headers, API URL and server-only Vercel bypass. Preserve its native `import "server-only"` marker and keep it out of Client Component imports, including through wrappers/re-exports. The bypass grants deployment access, not Gymtrack authorization. Never publish it via `NEXT_PUBLIC_*` or pass server tokens into rendered props.
- Business callers use `src/lib/api/customer-api.ts`, explicit organization selection and feature-owned `ResponseValidator`s. Preserve `/v1/me/context`; customer resources are `/members`, `/membership-plans` and `/memberships`. Inspect adapter support before adding financial routes or headers; [financial contracts](../payment-periods-api.yaml) are separate.
- Keep business operations in NestJS. Server Actions/Route Handlers validate their untrusted input and relay through the existing API path; they do not query business tables or replicate API authorization. Every operation must reach server-side authorization, even when UI controls are hidden or a layout previously allowed access.

### Web rendering, sessions and mutations

- For UI work, read the [UI/UX guide](../UI-UX.md). Use the installed shadcn/ui components and CLI configuration in this app; keep feature behavior and API contracts intact when migrating existing screens.
- Reuse the controls, feedback and table primitives in `src/components/ui/`, including Dialog, Sheet and AsyncCombobox. Keep feature-specific data and permission checks outside shared UI.
- Resolve dashboard organization selection through `src/app/dashboard/_lib/selected-organization.ts`. Share one request-local customer API requester through selection and that invocation’s API calls. Apply feature permissions using verified context. Customer `GET`s request the selected-workspace projection by default, so `result.organization` comes from the read's own transaction. Take the page's organization from its primary read (`selectedOwnerRead` for Owner screens, including the revenue ledger, which sends `view=ledger` so the API itself refuses non-Owners before reading payments) rather than calling `getContext()` again. Fall back to context only to phrase a refusal. When the API enforces the write's full scope, site predicate and co-grants in one transaction, use `requester.mutate()` to skip the pre-write context read. Member, plan and membership saves work this way: the API refuses a wrong tenant, site, grant or organization state inside the write, so a save makes no context read: member and plan saves make one API call, and a membership edit makes its own read and the write. Cash collection, reversal, renewal, cash-code, PIN and membership-creation actions keep their context read.
- `/logout` signs out the current device only. It expires every `sb-` cookie it received and redirects at once, then `after()` revokes that session with `scope: "local"`, retries once and logs `gymtrack.web.logout.revocation` when both attempts fail. Other devices keep their sessions. Once that revocation succeeds, the API refuses the old access token on its next request.
- `SessionExpiryGuard` wraps the dashboard, admin and profile pages and shows the [end-of-session warning](../UI-UX.md#session-end-warning). `src/lib/auth/session-expiry.ts` keeps the limits in `localStorage` and calls `/api/session/activity` only after a trusted key, pointer or wheel event, at most every 5 minutes 15 seconds. Never `POST` to that route from a timer, a page load, Realtime or an access check. The timers there compare local clocks and send nothing, except the [bounded `GET` checks](#session-expiry) while the limits are unknown.
- Use `src/lib/format.ts` for site-zone timestamps, calendar dates and exact MAD minor-unit display. Take the time zone from the site that owns the record.
- Use Server Components for noninteractive work and place `use client` at the smallest interactive boundary. Send minimal serializable view data to clients. Browser APIs belong in client code; server credentials/modules do not.
- Keep protected fetches private and uncached across identities. The canonical transport uses `cache: "no-store"`; do not replace it with a shared cache or enable Cache Components during an unrelated feature. Request-local identity memoization is different from a cross-request cache.
- Reuse feature contracts, action patterns, formatting helpers and UI components. See `src/app/dashboard/members/actions.ts` for mutation result handling. Keep `redirect()` outside generic catches; model expected validation/access/service failures as safe outcomes and preserve loading/empty/error/denied states.
- Revalidate the affected views only after a confirmed write. An `uncertain-mutation` needs reconciliation, not automatic resubmission. Preserve the Member action-state guard before dispatch, retained controlled draft (submit cash-collection forms through `onSubmit` with `startTransition`, not the form `action` prop, because React's post-action form reset clears controlled selects; clear the cash code on every attempt), disabled fields/submit and accessible recovery link outside the disabled fieldset. A create result without a known ID recovers through the scoped list; an update may recover through the known record. Form state is not durable deduplication across remounts, reloads or tabs. For commands supporting idempotency, follow the feature's same-key/same-body retry contract; the existing adapter does not accept arbitrary caller headers. Keep only the opaque registration attempt key in tab storage, scoped to actor and organization, until the receipt is acknowledged. After reload, allow same-key recovery only; never persist the PIN or personal form fields. A read-only receipt lookup can recover a committed collection even when its plan is no longer offered. An unconfirmed lookup must not clear the key.
- Preserve site-local date versus timestamp semantics. Membership validity and period settlement are different concepts. Handle signup/login/callback/invitation/logout, no-access/no-site and expired/revoked sessions explicitly where affected.
- Use labels, keyboard/focus behavior, contrast and responsive layouts. Show real submitting/success/error states; avoid fake success and unnecessary client effects when event handling or server rendering suffices.

### Navigation, notifications and tab return

- Login streams directly into `/dashboard?entry=login` with `0` extra `/v1/me/context` calls, bare `/dashboard` opens the same way for a user with one gym and falls back to the context for every other route, and notification badges seed from the first workspace record (`0` initial `/announcements/count` calls) and refresh via cross-tab hints / private Supabase Realtime broadcast—never add `setInterval` polling loops in `src/app/dashboard/`.
- Keep selected organization/site tied to fresh context; advance request generation on identity/selection/login changes (`isCurrentCustomerApiResult`) and clear identity-bound state on logout/account changes. Keep protected content masked until hydration checks `sessionRevision` (reloading on session change or BFCache restore).
- When a tab hidden `>= 60 s` returns with an unchanged `sessionRevision`, keep content masked and run **one** `GET /access-check` (`checkWorkspaceAccess`), revealing the view only when org and `accessFingerprint` still match (otherwise reload). Brief tab switches (`< 60 s`) make `0` requests and keep local form state; coalesce `online` retries and treat outages as unavailable, not logout. `SessionCheckScreen` is the only thing shown meanwhile: never put private data in it, and restore scroll and focus through `captureViewPosition`.

### Session-scoped view-data store

Source: `src/lib/view-data`.

- Reuse selector data only through `useViewData().read` (one bounded in-memory store per `DashboardShellProvider`, never module-level or in storage). Keys bind `sessionRevision`, `organizationId`, `accessFingerprint`, resource and normalized filters (refusing PII/PIN/token inputs), require a type guard, never store failures, share equivalent pending loads, abort only when the last consumer cancels, and respect `freshForMs` (clamping caller-supplied `fetchedAt` to `now()`).
- Purging on scope/session/logout/BFCache changes runs in a layout effect (before passive page seeding), aborts pending loads (`ViewDataResetError`), and discards superseded completions. Wrap writes with `useInvalidatingAction(action, event, shouldInvalidate?)` (`plan-changed`, `role-changed`); server authorization still runs on every read and write.
- **Staff roles & registration plans:** Staff list never requests roles; `CreateStaffForm` loads `/staff-roles` when the **Ajouter une personne** dialog opens via `loadStaffRoleOptions` (5-min reuse, invalidated by an account creation). Registration seeds `plan-options` with `plansFetchedAt` (replacing only when `samePlanOptions` differs), **Register another member** reuses fresh options (`0` extra reads; receipt mismatch invalidates), and `registerAndCollectAction` omits `revalidatePath` (using `markDashboardDataChanged` + `claimDashboardHistoryRefresh` on `popstate` instead so `registration.twice` avoids redundant server plan reloads). Membership detail keeps its two overlapping reads (`include=relations` + `/membership-periods`).
- Whenever editing Dashboard, Register, Staff or Caisse reads, trace the requests and statements in the code against the [screen budgets](../../tests/e2e/README.md#screen-request-budgets). Run `screen-requests.spec.ts` only on request, otherwise report the budgets as unmeasured.

### Web frontend performance

- Start independent server reads together (`Promise.all` or sibling `<Suspense>`) and `await` only in the consuming branch; stream slow sections with skeletons/`loading.tsx`.
- Deduplicate per-request reads with `React.cache()`. Never use `"use cache"` or `unstable_cache` for tenant data.
- Revalidate the narrowest affected path; never call `revalidatePath("/", "layout")` and never add `router.refresh()` after a Server Action that already revalidated.
- Keep `prefetch={false}` on dynamic rows, filters, pagination and primary navigation (Next.js 16.4.5 skips `loading.tsx` on in-flight link prefetches). Cancel superseded searches/pickers with `AbortController`.
- Lazy-load heavy secondary dialogs/charts with `next/dynamic`, use lazy `useState(() => ...)`, always `await` `params`/`searchParams`/`cookies()`/`headers()`, register barrel UI packages in `experimental.optimizePackageImports`, and review the import cost before adding client deps ([bundle snapshot](testing.md#web-bundle-comparisons) on request).

### Web verification

Run [code checks only](../../AGENTS.md#local-verification) by default. A UI edit does not ask for a browser, screenshot or running app. The [verification decision table](testing.md#choose-your-verification-path) lists the opt-in runtime paths. When the owner asks, use the disposable local browser stack (`pnpm qa:journeys`) for end-to-end local acceptance, and `pnpm qa:prove` with the [required arguments](../../tests/e2e/README.md#prove-an-application-regression) for base-vs-head regression proof. For requested local dev against shared DEV, use [Infisical DEV `/web` or local env files](../../AGENTS.md#env-variables) with `NEXT_PUBLIC_API_URL=http://localhost:3001`, run `pnpm dev:web` on port 3000 and API on 3001 per [local setup](../database-migrations.md#local-application-development), and do not start a local Supabase stack to work around configuration.

The web unit tests are `*.test.mjs` using Node's test runner and type stripping; root Playwright journey tests are separate. Pure modules use explicit `.ts` imports where required by Node; app aliases follow `tsconfig.json`. Preview with [`pnpm verify:smart --plan`](testing.md#changed-test-runner-and-focused-checks), then run the relevant static checks and focused pure unit tests yourself. Do not run `--quick` or `--final` automatically: they can start runtime work. [Report the boundary proof that was not run](testing.md#report-unrun-proof). Do not run `pnpm check:web` or full local suites by default; the complete web unit/build pipeline remains in required CI. The [CI browser tests](../ci-cd.md#browser-tests) run every day and for `main`, not for pull requests into `develop`. Broaden locally only for an explicit request. Follow [agent execution](workflow.md) for opt-in delegation, per-machine heavy-job coordination and Windows/Linux shell handling. Do not edit `.next`/generated route types to fix source errors.

For changed user-visible UI or critical journeys, review these in the code, and check them in a browser only when the owner asks for a browser pass: direct navigation and refresh, desktop and mobile layout, keyboard/focus behavior, Owner/Manager/Custom-role (`RBAC_CUSTOM_ROLE_ACTIONS`)/site states, stale responses and denied/error paths. Record whether evidence came from unit checks, disposable browser runs or shared DEV; none establishes hosted acceptance. The owner controls provider deployment and hosted endpoint checks by default. Agents may execute reviewed PROD steps only under [standing authorization](../../AGENTS.md#standing-authorization) for an explicitly authorized production release. Hosted DEV and preview checks stay with the owner. Report what remains unverified and follow the [task workflow](workflow.md) for CI/review.

## Task and reference map

Shared skills live only in `.agents/skills/`. Confirm the authorized worktree,
scope and target before side effects. Use the local Factory skill when installed.
External skills are optional, never required or committed, and never override
Gymtrack rules or its stack: `coding-standards`, `typescript-strict`,
`vercel-react-best-practices`, `vercel-composition-patterns`,
`supabase-postgres-best-practices` and `impeccable` (UI polish only).

| Task | Read |
| --- | --- |
| Task loop and delivery | [workflow skill](../../.agents/skills/workflow/SKILL.md), [workflow rules](workflow.md) |
| Triage issues | [triage](../../.agents/skills/triage/SKILL.md) |
| Build or fix | [implement](../../.agents/skills/implement/SKILL.md), [fix-bug](../../.agents/skills/fix-bug/SKILL.md) |
| Verify and test | [verify](../../.agents/skills/verify/SKILL.md), [commands and paths](testing.md), [test Keep Bar](../TESTING.md) |
| Review | [review-mr](../../.agents/skills/review-mr/SKILL.md), [review rules](../../REVIEW.md) |
| CI and shipping | [fix-ci](../../.agents/skills/fix-ci/SKILL.md), [ship](../../.agents/skills/ship/SKILL.md), [CI/CD](../ci-cd.md), [delivery](../delivery.md) |
| SQL, RLS, grants, indexes | [safe-migration](../../.agents/skills/safe-migration/SKILL.md), [migration runbook](../database-migrations.md) |
| Production release or resume | [rollout](../production/rollout.md), after checking [authority](../../AGENTS.md#standing-authorization) |
| API behavior and OpenAPI contracts | [Domain pages and contracts](../api-notes.md), including [profile photos](../profile-photos-api.yaml) |
| UI, design, scope, domain terms | [UI/UX](../UI-UX.md), [DESIGN](../../DESIGN.md), [PRODUCT](../../PRODUCT.md), [CONTEXT](../../CONTEXT.md) |
| Hosted errors, regressions, latency | [Grafana](../observability/grafana-agent.md), [Sentry](../observability/sentry-agent.md), [Supabase](../observability/supabase-agent.md), [runtime](../observability/runtime-monitoring.md) |
| Setup, keys, startup errors | [README](../../README.md#develop-locally) |
| Hosted environment settings | [config repo](https://github.com/trackgym101/-gymsas-config) (`main`), [config workflow](https://github.com/trackgym101/-gymsas-config/blob/main/docs/WORKFLOW.md) |
| Product decisions, research, evidence | [Notion operating guide](https://app.notion.com/p/432c6ef1cf9881869e80f12520b00f7d), only when the task needs it |

**Observability access:** use it only for hosted diagnostics, in this order:
connected MCP, authenticated CLI (`gcx --context gymtrack`, `sentry-mcp`,
`supabase`), then a key through `pnpm env:run` for DEV or
`node --env-file=.env.prod` for PROD. Use `GRAFANA_TOKEN`, `SENTRY_API_TOKEN` or
`SUPABASE_ACCESS_TOKEN` with `read_only: true`. Never use CI-only
`SENTRY_AUTH_TOKEN` for queries or `MIGRATION_DATABASE_URL` for routine
debugging. Without access, mark live checks `BLOCKED` and continue independent
work. Changing dashboards, alerts, issues, projects, DSNs or databases needs
explicit authorization; schema changes always use the migration runbook.

**Notion:** the repository is authoritative for coding rules, procedures and
current behavior. Never copy coding rules to Notion. Routine tracking and
handoffs stay in GitHub.

## Stack ownership and official docs

Read `package.json` and `pnpm-lock.yaml` for pinned Node/pnpm and package
versions (never copy a static version table into docs or upgrade packages just
to make an example compile). There is no shared Zod/runtime-schema package in
the workspace today.

- **Next.js & React:** Check bundled version-matched docs in
  `apps/web/node_modules/next/dist/docs/` first, then
  [App Router](https://nextjs.org/docs/app),
  [Server/Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components),
  [Data Security](https://nextjs.org/docs/app/guides/data-security),
  [Authentication](https://nextjs.org/docs/app/guides/authentication),
  [Rules of React](https://react.dev/reference/rules), and
  [You Might Not Need an Effect](https://react.dev/learn/you-might-not-need-an-effect).
- **TypeScript:** [Type Narrowing](https://www.typescriptlang.org/docs/handbook/2/narrowing.html).
- **NestJS & Drizzle:** [Modules](https://docs.nestjs.com/modules),
  [Providers](https://docs.nestjs.com/providers),
  [Validation](https://docs.nestjs.com/techniques/validation),
  [Authentication](https://docs.nestjs.com/security/authentication),
  [Authorization](https://docs.nestjs.com/security/authorization),
  [Testing](https://docs.nestjs.com/fundamentals/testing),
  [Drizzle ORM](https://orm.drizzle.team/docs/overview).
- **PostgreSQL 17:** [EXPLAIN](https://www.postgresql.org/docs/17/using-explain.html).
- **GitHub Actions:**
  [Workflow events](https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows),
  [Environments and secrets](https://docs.github.com/en/actions/deployment/targeting-different-environments/using-environments-for-deployment),
  [Protected branches](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches).
- **Historical CI evidence (rehearsal only, not authoritative for shipping):**
  retired CircleCI/GitLab collector modules under `scripts/delivery/` and `scripts/ci/circleci-*.mjs` remain as fixtures and compatibility guards only.
