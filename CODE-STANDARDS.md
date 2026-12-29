# Code standards

Read this before writing or modifying code. Start with [security](#4-security-and-fail-closed-defaults), [boundaries](#2-types-boundaries-and-contracts) and [performance](#3-performance-by-default): no deadline, green check or simplification waives them. These are baseline engineering rules that apply to every feature, fix and refactor across the repository. Deeper architecture, security and app-specific details live in [architecture and design](docs/agents/architecture.md), [web rules](apps/web/AGENTS.md), [API rules](apps/api/AGENTS.md) and [database security](docs/agents/architecture.md#database-and-authorization-boundary).

## 1. Clarity and simplicity

- Solve the accepted requirement with the smallest explicit flow (KISS, YAGNI). Follow a narrow footprint ladder: extend existing modules, helpers and contracts before adding new components, routes or abstractions. Avoid speculative hooks, generic engines or unused extension points.
- Verify both symptom and intent (`git log` / `git blame`) before calling existing behavior a bug or deleting a guard. Isolation or defensive checks are often load-bearing.
- Share code only when it represents the same stable business meaning and changes for the same reason (DRY). Do not merge separate trust boundaries (request validation, persistence writes, response mapping) just because field names match.
- Balance DRY against KISS and YAGNI using the **rule of three**: tolerate duplication twice and extract on the third real occurrence once the shared concept is clear. Prefer code a teammate can understand in one read over clever constructs, and do not add configuration, parameters or extension points without a current caller. Record the actual constraint before adding abstractions or scaling infrastructure. See [balancing YAGNI, KISS and DRY](docs/agents/architecture.md#design-principles-yagni-kiss-dry).
- Keep functions cohesive and easy to trace from entry point to persistence and response. Match local formatting and import conventions.
- Express behavior with clear domain names, explicit types and focused functions. Mechanical comment/JSDoc/TODO, DB/pool/RLS, low-call web and CSS guards are enforced by `pnpm lint:standards` (`scripts/dev/check-diff-standards.mjs`) and `pnpm lint:web`; do not duplicate their rules here. Keep rationale in Markdown docs or the issue/MR. Preserve required machine directives, licenses, generated markers and applied SQL history.
- Remove dead or superseded code within the task's scope. Do not sweep unrelated files into a feature diff.

## 2. Types, boundaries and contracts

- Treat every external input (request body, query, path params, headers, cookies, environment variables, third-party responses) as untrusted `unknown`. Validate, normalize and narrow at the entry boundary.
- Use explicit field allowlists for request validation, database writes and public responses. Never pass raw database records straight to clients or spread arbitrary request payloads into persistence calls.
- Keep types honest: do not use `any`, unchecked type assertions or linter/compiler suppressions to silence contract mismatches.
- Separate mechanical checks from engineering judgment: a green linter does not waive these standards (for example, `apps/api/.oxlintrc.json` sets `typescript/no-explicit-any` to error by default and disables it only for `src/credentials/credential-onboarding.service.spec.ts`). Never loosen a lint rule, compiler flag or test to get green. When a library or runtime contract genuinely requires a narrow suppression, keep it on the exact line with the exact rule name, a concise reason and behavior tests covering the guarded path.
- Preserve exact domain types and precision: never use floating-point math for money or mix calendar dates with UTC timestamps.
- Respect layer ownership: UI handles presentation and session integration; backend owns domain logic and authorization; the database enforces durable integrity and row-level boundaries.
- Update contracts, validators, mappers, callers and tests together in the same change.

## 3. Performance by default

Optimize from evidence on every change: target **one user action → one primary API request → one short database transaction**. State the call/query/index impact before editing, keep `pnpm lint:standards` green and stay within the `screen-requests.spec.ts` budgets that CI runs. Review performance in the code by default. Query plans, database tests and benchmarks named below run only [on explicit owner request](#local-checks-code-only-by-default); otherwise report them as unrun proof.

### Request, caching and UI discipline

- **No N+1 loops or request waterfalls:** Batch reads (joins, CTEs, `IN`/`ANY`) and writes in one statement. Start independent server reads in parallel (`Promise.all` or sibling `<Suspense>`) or return one cohesive payload; never call `GET /v1/me/context` when the primary read already returns the selected-workspace projection.
- **No idle polling or speculative prefetching:** Never add `setInterval` polling loops in dashboard screens—seed state from the workspace record and use private Supabase Realtime broadcast for cross-tab/cross-device freshness. Keep `prefetch={false}` on dynamic rows, filters, pagination and primary navigation.
- **Narrow revalidation, safe caching only:** Never use `revalidatePath("/", "layout")`, and never use `"use cache"` or `unstable_cache` for tenant business data (cross-tenant leak risk). Deduplicate intra-request server reads with `React.cache()`, and reuse client selector data only via the session-scoped `useViewData()` store.
- **Bound every list & prefer seek pagination:** Cap every collection with deterministic ordering. High-volume ledgers (`app.payments`) use keyset/seek pagination (preserving the reusable first-page plan), never deep `OFFSET` scans or in-memory filtering.
- **Immediate UI feedback:** Every dynamic route/action renders explicit loading, empty, error and denied states with minimal `"use client"` boundaries.

### Database, RLS and pool discipline

- **Protect the 4-slot Supavisor pipe:** Keep `RUNTIME_DATABASE_CLIENT_OPTIONS` at `max: 4`, `prepare: false`, `fetch_types: false` (never Drizzle `.prepare()` or `prepare: true` on port `6543`). Keep transactions short with zero remote HTTP inside them, route heavy reports/ledgers through `ReadAdmission` (max 2 concurrent), and map PostgreSQL statement timeouts (`57014`) to HTTP `503`, never `500`. Under `fetch_types: false`, project raw-SQL PostgreSQL arrays with `to_jsonb(...)`.
- **Wrap every RLS session lookup in an `InitPlan`:** Always write `(SELECT current_setting('gymtrack.auth_user_id', true))` (or wrap it inside a scalar `(SELECT ...)` subquery) so PostgreSQL evaluates it once per query instead of once per row. Name explicit target roles (`TO gymtrack_runtime` / `TO authenticated`) and index every column referenced in RLS predicates (`organization_id`, `site_id`, etc.).
  ```sql
  -- BAD (evaluated per row)
  WHERE m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
  -- GOOD (evaluated once per statement via InitPlan)
  WHERE m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
  ```
- **Reference each RLS table once per query & avoid correlated `EXISTS` on big tables:** PostgreSQL 17 expands RLS policies per table reference. Read an RLS table once in a `MATERIALIZED` CTE (combining predicates with `OR` / `BitmapOr`) and prefer uncorrelated `IN` subplans over correlated `EXISTS` on high-row tables (`app.payments`, `app.membership_periods`), proving both selective and scan plans with `EXPLAIN (ANALYZE, BUFFERS)`.
- **Read the caller's gyms and sites through `private.actor_*_ids()`:** `SELECT` policies on business tables use `organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])` and its site and permission siblings instead of repeating an `app.staff_memberships` subquery. Nested membership subqueries caused most of the measured dashboard planner memory. See the [helper rules](docs/agents/architecture.md#design-principles-yagni-kiss-dry).
- **Pick the page before joining, and test a missing row on its join column:** A paged list selects the page's ids first and joins members, plans or settlements to those rows only. Filter "has no settlement" with `isNull` on the joined key (`periodSettlements.membershipPeriodId`), so the planner can recognize an anti-join, and check the plan with `EXPLAIN`.
- **Preserve pre-computed projections:** Dashboard cash summaries read `dashboard_cash_daily` / `dashboard_cash_collectors` / `dashboard_cash_site_state` (with guarded fallback only when a site is not ready). Do not add full-table scans over `app.payments` for dashboard views.
- **Register new private functions:** Add every new `private.*` function to the migration-gated allowlist in `scripts/db/verify-state.mjs`; CI proves it with `pnpm test:delivery`.
- **No `SECURITY DEFINER` in `SELECT` policies:** Definer helpers hide selectivity from the planner and regress scale-tier reads. Single-row `INSERT ... WITH CHECK` definer helpers are allowed only when they pin `search_path`, fail closed on a `NULL` actor and enforce `private.credential_gate_allows_business_access()` themselves.
- **Skip `RETURNING` on RLS inserts when values are known:** `RETURNING` forces PostgreSQL to evaluate `SELECT` policies too; omit it when client UUIDs and transaction `now()` already supply the needed values.
- **One write transaction, fixed lock order, realistic timestamps:** Never split a write into a preflight transaction plus a write transaction. Take `organization_mutex` before any `FOR UPDATE` on `private.staff_cash_pins`. Remember `now()` is transaction start time, so concurrent transactions never guarantee ordering like `reversed_at >= received_at`. Prove hot-path SQL/RLS changes at 10k/100k tiers with `pnpm perf:database`.

## 4. Security and fail-closed defaults

- **Authorize first:** Verify identity and live permissions before validating resource details or reading data so unauthorized callers receive an access denial rather than existence or validation hints.
- **Fail closed:** Missing authentication, missing permissions, unexpected states or unavailable security dependencies must deny access or fail safely, never fall through to allow.
- **Never trust client-supplied scope:** Submitted tenant, organization, site or role identifiers select intent only; always verify live entitlement on the server.
- **Protect secrets and internal detail:** Never log, return or commit credentials, tokens, raw claims, full personal records or raw database/provider errors.

## 5. Reliability and error handling

- Model expected failure states explicitly (invalid input, unauthorized, forbidden, not found, conflict, unavailable). Never swallow errors with empty `catch` blocks or convert failures into fake success.
- Keep multi-step mutations atomic and race-safe using database constraints, locking or affected-row checks; ensure retries and concurrent requests cannot create duplicate side effects.
- Prevent stale UI state: ignore out-of-order async responses and clear user-scoped state whenever identity or active context changes.
- Ship backward-compatible changes: new schema changes must not break currently deployed code, and new application code must fail closed if a required migration has not been applied yet.

## 6. Testing and verification

### Local checks: code only by default

Spend local effort on code quality and performance: read the diff, trace callers, and count requests, queries and transactions.

- **Allowed without asking:** diff review, lint, typecheck, `pnpm lint:standards`, `pnpm lint:tests`, `pnpm check:contract`, `pnpm docs:check`, and focused, isolated pure unit tests that need no runtime setup (no server, browser, database, network or env values).
- **Only when the owner explicitly requests that specific activity:** running the app or a dev server, builds, browser or UI checks, screenshots, runtime tests (HTTP, integration, e2e, journeys), any database, external services (hosted apps, provider dashboards, telemetry) and benchmarks. Reading the task's GitHub issue, PR and CI results stays normal work. One request does not cover another activity, and a UI edit never implies one. Exception: the registration, DEV apply and DEV verification of your own pull request's migration need no request ([standing authorization](AGENTS.md#standing-authorization)).
- **Select checks by hand:** run `pnpm verify:smart --plan --base <target-sha>`, which executes nothing, then run only the allowed checks it lists. Do not run `--quick` or `--final` by default: both can launch runtime work.
- **Do not prompt routinely** for permission to run the rest. List each required check that did not run and what stays unproven. Never describe it as passed.
- **Gates stay.** Required CI, review, merge, migration and release rules still apply. This limits local execution, not the proof a merge needs. An explicit request does not waive [authorization](AGENTS.md#standing-authorization).

### Test design and evidence

- Follow the [Testing Keep Bar](docs/TESTING.md): proof of a fix is not automatically a permanent CI test. Delete temporary proof tests before commit unless types, schemas, lint, and existing tests would miss a hotfix-worthy or Sacred Keep List regression; prefer extending an existing test file before adding a new one.
- Test observable behavior across four paths whenever applicable: happy path, invalid input, unauthorized or cross-tenant denial, and failure/recovery edge cases. Name tests for the behavior they prove, not internal function names.
- Build features and fixes in small vertical slices (Red → Green → Refactor): write one failing behavior test for the real boundary, make it pass with minimal code, then clean up. When that test needs a runtime, write it, leave its run to CI and say so. Avoid writing a speculative batch of tests before the first slice runs.
- Wait on observable state (rendered element, HTTP response, stored row), never on arbitrary sleeps or inflated timeouts to mask flakiness.
- Use real integration or database tests for persistence, constraints and authorization policies; mocks alone cannot prove database security.
- Add regression tests for fixed defects and structural assertions (such as fixed query/request counts or boundary checks) on performance-sensitive paths.
- Never weaken tests, assertions, type checks, database constraints, grants or security policies to make a check pass.
- Before editing, name the acceptance check: a command, count, status, query plan or visible state that would fail without the change. Afterwards report the exact command, environment, SHA and result, including non-zero test counts. When a benchmark is requested, measure before and after on the same data and host.
- State what did not run and why. Local, CI, shared DEV and hosted results are separate evidence; never present one as another.

## 7. Documentation and retrospectives

- **One owner per rule:** `README` setup, `PRODUCT` product scope, `DESIGN` visual system, `CONTEXT` domain, this file coding rules, `AGENTS` critical rules and routing, `REVIEW` defects. Link to the owner instead of copying. Update it in the same PR using the [docs impact map](docs/agents/workflow.md#docs-impact-trigger-map), prune stale text and check links and anchors.
- Aim for fewer than 5,000 bytes per `AGENTS.md` with critical rules first. `CLAUDE.md` files stay one-line imports of the adjacent `AGENTS.md`. Preserve Next.js-managed markers.
- Keep task history and evidence in the GitHub issue or PR; never add one-off plan, audit or ticket files under `docs/`. Follow the [branch and issue rules](docs/agents/workflow.md#5-github-issues-branches-and-handoff).
- **Disclose meaningful decisions** in the PR and handoff when a choice changes behavior, security, data, scope, cost or a public contract: the choice, reason, rejected alternative and how to reverse it. Leave out routine choices.
- Follow [retro by exception](docs/agents/workflow.md#retro-by-exception). Preserve unresolved proposals in the [retro log](docs/agents/retro-log.md) until the owner decides or an issue tracks them.
