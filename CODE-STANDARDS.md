# Code standards

Read this before writing or modifying code. These are baseline engineering rules that apply to every feature, fix and refactor across the repository. Deeper architecture, security and app-specific details live in [architecture and design](docs/agents/architecture.md), [web rules](apps/web/AGENTS.md), [API rules](apps/api/AGENTS.md) and [database security](docs/agents/architecture.md#database-and-authorization-boundary).

## 1. Clarity and simplicity

- Solve the accepted requirement with the smallest explicit flow (KISS, YAGNI). Follow a narrow footprint ladder: extend existing modules, helpers and contracts before adding new components, routes or abstractions. Avoid speculative hooks, generic engines or unused extension points.
- Verify both symptom and intent (`git log` / `git blame`) before calling existing behavior a bug or deleting a guard. Isolation or defensive checks are often load-bearing.
- Share code only when it represents the same stable business meaning and changes for the same reason (DRY). Do not merge separate trust boundaries (request validation, persistence writes, response mapping) just because field names match.
- Balance DRY against KISS and YAGNI using the **rule of three**: tolerate duplication twice and extract on the third real occurrence once the shared concept is clear. Prefer code a teammate can understand in one read over clever constructs, and do not add configuration, parameters or extension points without a current caller. See [balancing YAGNI, KISS and DRY](docs/agents/architecture.md#design-principles-yagni-kiss-dry).
- Keep functions cohesive and easy to trace from entry point to persistence and response. Match local formatting and import conventions.
- Express behavior with clear domain names, explicit types and focused functions. Mechanical comment/JSDoc/TODO and HTTP-boundary/CSS guards are enforced by `pnpm lint:standards` (`scripts/dev/check-diff-standards.mjs`) and `pnpm lint:web`; do not duplicate their rules here. Keep rationale in Markdown docs or the issue/MR. Preserve required machine directives, licenses, generated markers and applied SQL history.
- Remove dead or superseded code within the task's scope. Do not sweep unrelated files into a feature diff.

## 2. Types, boundaries and contracts

- Treat every external input (request body, query, path params, headers, cookies, environment variables, third-party responses) as untrusted `unknown`. Validate, normalize and narrow at the entry boundary.
- Use explicit field allowlists for request validation, database writes and public responses. Never pass raw database records straight to clients or spread arbitrary request payloads into persistence calls.
- Keep types honest: do not use `any`, unchecked type assertions or linter/compiler suppressions to silence contract mismatches.
- Separate mechanical checks from engineering judgment: a green linter does not waive these standards (for example, `apps/api/.oxlintrc.json` sets `typescript/no-explicit-any` to error by default and disables it only for `src/credentials/credential-onboarding.service.spec.ts`). Never loosen a lint rule, compiler flag or test to get green. When a narrow suppression is genuinely required for a library or runtime contract (such as preserving Drizzle's awaitable query-builder shape in `apps/api/src/payments/financial-test-support.ts`), keep it on the exact line with the exact rule name, a concise reason and behavior tests covering the guarded path.
- Preserve exact domain types and precision: never use floating-point math for money or mix calendar dates with UTC timestamps.
- Respect layer ownership: UI handles presentation and session integration; backend owns domain logic and authorization; the database enforces durable integrity and row-level boundaries.
- Update contracts, validators, mappers, callers and tests together in the same change.

## 3. Performance by default

- **No N+1 loops:** Never issue per-item HTTP calls, SQL queries or sequential per-row writes inside loops. Batch reads (joins, CTEs, `IN` / `ANY` queries) and batch writes in a single statement.
- **No unnecessary request waterfalls:** When a view needs multiple related pieces of data, parallelize independent calls or return one cohesive payload instead of chaining sequential round trips. Avoid network calls for static data that does not change at runtime.
- **Bound every list:** Paginate or cap every collection query with deterministic ordering. Never fetch unbounded tables into memory to filter, count or slice in application code.
- **No speculative background fetching:** Disable automatic prefetching on dynamic list rows, filter controls and pagination links so viewing a list does not trigger server renders or API calls for items the user never opens. Primary navigation (sidebar, quick-access tiles, admin sections) also disables prefetching so every click shows the route loading state immediately (see `apps/web/AGENTS.md`).
- **Immediate UI feedback and minimal client code:** Every dynamic or async route and action must render an explicit loading state immediately on transition, plus clean empty, error and denied states. Keep non-interactive rendering on the server and place client boundaries only where interactivity or browser APIs are required.
- **Keep database transactions short and minimal:** Do not open redundant transactions for the same request, avoid repeated metadata or catalog introspection on every request, and never perform remote HTTP or external provider I/O inside an open transaction.
- **Index hot paths:** When adding or changing a query that filters, joins or sorts on a frequent path, verify index coverage and add an additive migration when needed.
- **Safe caching only:** Never cache authorization decisions or tenant business data across users or requests. Only deduplicate identical reads within a single request when safe.
- **Reference each RLS table once per query:** PostgreSQL 17 expands every policy for every reference to an RLS-protected table (`app.payments`, `app.payment_reversals` and similar), so repeated references multiply planning and buffer cost. Read the table once in a `MATERIALIZED` CTE and combine predicates (`OR`, letting the planner use `BitmapOr`) instead of repeating the reference.
- **No `SECURITY DEFINER` in `SELECT` policies:** A definer helper hides row selectivity from the planner and regressed scale-tier reads several-fold. Single-row `INSERT ... WITH CHECK` helpers are allowed only when they pin `search_path`, fail closed on a `NULL` actor and enforce `private.credential_gate_allows_business_access()` themselves.
- **Skip `RETURNING` on RLS inserts when the values are known:** `RETURNING` makes PostgreSQL also apply the table's `SELECT` policies. When client-generated UUIDs and the transaction `now()` already supply the needed values, omit it.
- **One write transaction, fixed lock order:** Never split a write into a preflight transaction plus a write transaction. Take `organization_mutex` before any `FOR UPDATE` on `private.staff_cash_pins`; inverting the order risks deadlocks.
- **Transaction timestamps are start times:** `now()` is the transaction start, so concurrent transactions never guarantee ordering such as `reversed_at >= received_at`. Prove hot-path SQL or RLS changes at the 10k/100k tiers with `pnpm perf:database` and `EXPLAIN (ANALYZE, BUFFERS)`.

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

- Follow the [Testing Keep Bar](docs/TESTING.md): proof of a fix is not automatically a permanent CI test. Delete temporary proof tests before commit unless types, schemas, lint, and existing tests would miss a hotfix-worthy or Sacred Keep List regression; prefer extending an existing test file before adding a new one.
- Test observable behavior across four paths whenever applicable: happy path, invalid input, unauthorized or cross-tenant denial, and failure/recovery edge cases. Name tests for the behavior they prove, not internal function names.
- Build features and fixes in small vertical slices (Red → Green → Refactor): write one failing behavior test for the real boundary, make it pass with minimal code, then clean up. Avoid writing a speculative batch of tests before the first slice runs.
- Wait on observable state (rendered element, HTTP response, stored row), never on arbitrary sleeps or inflated timeouts to mask flakiness.
- Use real integration or database tests for persistence, constraints and authorization policies; mocks alone cannot prove database security.
- Add regression tests for fixed defects and structural assertions (such as fixed query/request counts or boundary checks) on performance-sensitive paths.
- Never weaken tests, assertions, type checks, database constraints, grants or security policies to make a check pass.
