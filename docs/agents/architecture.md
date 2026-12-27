# Architecture, security and stack reference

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
- **Optimize from evidence:** Measure before/after with representative data;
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
  In the PostgreSQL 17 measurements for #613, membership subqueries nested in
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
  - `actor_custom_role_ids` and `actor_staff_membership_ids` decide who reads
    `announcement_roles` and `announcement_people`. Those tables have a
    composite key to `app.staff_roles` and `app.staff_memberships` by
    `(organization_id, id)`. `announcement_reads` uses the second helper for
    the reader's own rows and has the same key to `app.staff_memberships`.
  - `actor_visible_*` covers the caller's own memberships plus the staff
    administration and invitation settings. A new `SELECT` policy on
    `app.staff_memberships` does not widen `app.organizations` or `app.sites`
    until those helpers include it.
  - PostgreSQL cannot see a policy loop through a function. Never read a table
    in a helper whose own policy calls that helper.
  - A cheaper policy can change a reusable plan elsewhere: compare the ledger
    first page, lists and dashboard at the 100,000-member scale, and add the
    version pair to `rls-initplan-parity.integration.test.ts`.

  Permissive policies stay separate: PostgreSQL already ORs them in one plan,
  so merging them adds no speed, and their names are load-bearing for
  `/health/database`, admin readiness checks and `context-policies.json`.
  Under RLS a caller predicate can be an index condition only when its
  functions are leakproof: `uuid` and `text` equality qualify, while `LIKE`, `ILIKE` and `lower()` do not. Prove a
  new index with `EXPLAIN` as `gymtrack_runtime`, not as the table owner.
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
  to keep connections warm between requests, and `connect_timeout: 10`.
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
