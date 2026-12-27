# Testing, validation and debugging

For what belongs in permanent CI tests (Keep Bar, Sacred Keep List, and review rules), see [docs/TESTING.md](../TESTING.md).

## Choose your verification path

Always record the exact command, environment, role/path, and outcome.

| Path | Command(s) | Prerequisites & target | What it proves | What it does **not** prove |
| --- | --- | --- | --- | --- |
| **1. Focused unit, HTTP & standards** | `pnpm verify:smart`, `pnpm checks:changed` (`--test`, `--name`, `--with-lint`), `pnpm lint:standards`, `pnpm lint:web` / `typecheck:web`, `pnpm lint:api` / `typecheck:api`, `pnpm check:contract` | Pinned Node/pnpm; no hosted server/DB | Fast proof of changed logic, validators, mappers, HTTP routing, diff standards | Real PostgreSQL RLS/constraints, rendered browser UX, hosted deployment |
| **2. Disposable PostgreSQL 17 acceptance** | `pnpm test:database` or `pnpm checks:changed --test apps/api/test/<file>.integration.test.ts` | Local PostgreSQL 17 binaries (loopback-only) | Real SQL migrations, grants, constraints, and RLS under `gymtrack_runtime` | Hosted DEV/PROD state or browser integration |
| **3. Disposable browser journeys *(default local acceptance)*** | `pnpm qa:journeys` (`--record` for video), or `pnpm checks:changed --test tests/e2e/<file>.spec.ts --project <proj>` | Local web + API + disposable PG 17 + synthetic auth ([tests/e2e/README.md](../../tests/e2e/README.md)) | Rendered controls, desktop/mobile UI, focus, custom-role activation (`RBAC_CUSTOM_ROLE_ACTIONS`), persistence | Hosted Supabase Auth, Vercel routing, provider config |
| **4. Shared Supabase DEV** | `pnpm dev:api` + `pnpm dev:web` | [Infisical or local env files](../../AGENTS.md#env-variables), `pnpm env:check`, owned synthetic fixtures | Real DEV Auth & `gymtrack_runtime` | Hosted deployment or hosted acceptance |
| **5. Hosted acceptance *(owner-controlled by default)*** | Owner verifies deployed URLs & smoke (or authorized agent under [standing authorization](../../AGENTS.md#standing-authorization)) | Live deployment | Live hosted routing, Auth callbacks, environment health | Never inferred from local runs or CI |

### Minimum useful validation by change

- **Docs-only:** link, anchor, command, and consistency checks (no full app build).
- **Pure domain logic:** focused unit tests for behavior and edge cases.
- **Web session/routing/UI:** focused web tests + lint/typecheck + disposable browser journey (`pnpm qa:journeys`, including mobile emulation for UI/input changes).
- **API HTTP contract:** focused API unit/HTTP tests + lint/typecheck + isolated PostgreSQL acceptance whenever business-table access changes.
- **Database/auth/RLS/migration:** isolated PostgreSQL acceptance with negative tenant/site/role tests + migration/catalog checks.
- **Hot-path SQL / RLS / performance:** `pnpm test:database` + base-vs-head `pnpm perf:database` with `EXPLAIN (ANALYZE, BUFFERS)`.
- **Delivery script / CI:** `pnpm test:delivery` (or targeted script tests) + exact-head CI evidence.

## Changed-test runner and focused checks

Preview with `node scripts/dev/checks-changed.mjs --smart --plan` before installing
dependencies or running expensive checks. Routine local testing runs changed or
targeted tests; full app/repo suites (`check:web`, `check:api`, `check`) stay
in CI unless diagnosing a broader failure or explicitly requested.

```sh
# Add --base <verified-target-sha> to each command if origin/develop is stale.
pnpm verify:smart --plan
pnpm verify:smart --quick
pnpm verify:smart --final
pnpm checks:changed --test apps/api/src/auth/supabase-jwt.spec.ts --name "case"
pnpm checks:changed --test tests/e2e/member-permissions/owner-journey.spec.ts --project chromium-member-permissions
```

- Smart defaults to `--final`. Run focused tests before static checks and selected database, Playwright and server-boundary builds. Review recommendations separately. Web lint includes diff standards. Smart local lint reuses passing hygiene results keyed by path, contents, checker, Node and TypeScript in `.cache/focused-checks/hygiene.json`. Reported savings are prior parsing time, not wall-clock speedup. CI ignores this cache.
- `--quick` defers static checks, manifest verification and those expensive jobs. Web unit files can use two workers when CPU and memory allow. Script tests can still launch subprocesses. Inspect `--quick --plan` for heavy work.
- Final `--test` adds to discovery. Case and project filters are for diagnostics. Quick exits nonzero for an empty selection. Final requires a test from each changed API or web source scope (TS, TSX or MJS), or a Playwright journey. A tooling test cannot satisfy that requirement. A nonzero count alone cannot establish coverage. Verify affected callers, docs, and applicable [boundary evidence](../../.agents/skills/verify/SKILL.md#boundary-evidence-checklist).
- For `checks:changed` and quick mode, `--test` is repeatable and replaces automatic selection; `--name` filters
  cases by regex. Missing files or zero executed tests fail validation.
  Automatic selection includes related tests for `globals.css`, `package.json`/`pnpm-lock.yaml`, `docs/*-api*.yaml`, and
  colocated script tests. It also selects existing API `<name>.spec.ts` and
  web `<name>.test.mjs` siblings of changed source files.
- `--with-lint` runs recommended lint/typecheck, standards for code, hygiene for
  test changes, and contract checks for changed API YAML. Otherwise those
  commands are listed separately.
  `pnpm lint:standards` enforces diff comment/TODO, API DB/pool (`.prepare()`, `prepare: true`, direct `database.db`), web low-call/caching (`revalidatePath(..., "layout")`, `"use cache"`, `unstable_cache`, dashboard `setInterval`), new SQL RLS (`InitPlan` `current_setting()`, no row-parameterized `private.*` helpers in `FOR SELECT`), and web CSS, overflow and raw-amount guards.
- Local verification runs `pnpm lint:web:changed`, which gives Oxlint only the changed web files. It lints every web file
  when lint configuration, dependencies or TypeScript settings change, when a file that can act as a route is added,
  or above 200 changed files. `pnpm lint:web` and CI always lint everything.
- `pnpm typecheck:e2e` reuses TypeScript state in `.cache/e2e-check.tsbuildinfo`. A fresh checkout runs a cold check.
- `pnpm test:web` and `pnpm test:delivery` run two test files at a time on a two-core machine with 2 GB of free memory.
  Node alone would run one. Larger machines, including CI, keep the Node default of one worker less than the core count.
- Web unit tests use Node `--test` with `--import ./apps/web/test-support/server-only-hook.mjs`;
  opt-in isolated React client-component browser tests run via
  `pnpm test:web:browser` (`apps/web/test-support/*.browser.test.mjs`, not part
  of required CI); API unit/HTTP/DB tests use Vitest; browser journeys use
  Playwright via `pnpm qa:journeys` (`--reuse-build` / `--rebuild` control build
  reuse independently for API and web). For browser selections, pass
  `--ephemeral-ports` for dynamic ports and `--parallel-builds` to build both
  targets concurrently when both are stale. Feature changes can recommend
  browser selectors for review without scheduling Playwright.
- `pnpm typecheck:api` stores incremental compiler state in `.cache/api.tsbuildinfo` so a typecheck preserves the verified API build in `apps/api/dist`.
- Base-vs-head regression proof uses `pnpm qa:prove` with the
  [required arguments](../../tests/e2e/README.md#prove-an-application-regression).
- Complete logs are written under `.cache/focused-checks/run-*`.

Run `pnpm run doctor` and `node scripts/dev/checks-changed.mjs --plan` before
isolated journeys. `pnpm qa:preflight` checks the legacy `E2E_START_SERVERS=1`
flow. The [verify skill](../../.agents/skills/verify/SKILL.md) lists the full ladder.

### Focused authentication and authorization smoke

```sh
pnpm qa:journeys --project=chromium-desktop --project=chromium-mobile --project=api authentication.spec.ts authorization.spec.ts
```

Expect 63 cases across the three projects (anonymous navigation, sign-in
redirects, recoverable provider errors, and API authz denials). For hosted CI
evidence, see [docs/ci-cd.md](../ci-cd.md#full-github-validation).

## Writing behavior tests and isolated DB acceptance

- Reproduce defects through the real changed boundary before fixing; extend the
  nearest existing test file rather than testing a duplicate mock object.
- Assert observable behavior and side effects (exact response keys, no write
  after denial, preserved values on failure). Never add arbitrary sleeps or
  weaken assertions/grants to make a gate green.
- API unit, HTTP and database test files share worker processes (`isolate: false`).
  Restore every global, environment value, timer and mock a file changes. Await
  `ConfigModule.forRoot` before restoring the environment, because it writes
  `process.env` late. Find an order-dependent test with
  `pnpm --filter api exec vitest run --maxWorkers=1 --sequence.shuffle.files --sequence.seed=<n>`.
- For isolated PostgreSQL acceptance, reuse
  `apps/api/test/support/customer-postgres-harness.ts` and
  `customer-test-fixtures.ts`. Prove both allowed and denied paths under
  `gymtrack_runtime`. Never run integration/reset commands against shared DEV
  or PROD.
- For new authenticated browser journeys, use the worker fixture in
  `tests/e2e/member-permissions/journey-fixtures.ts`.

## Database performance baseline

`pnpm perf:database` starts a disposable PostgreSQL 17 cluster with every migration, seeds a synthetic organization through superuser SQL and times the real financial read services as restricted `gymtrack_runtime`. It reports a first invocation on a fresh pool and warm p50/p95, transactions and application statements per call, then a second pass with `auto_explain` (`ANALYZE`, `BUFFERS`, parameters omitted) that separates wall time from executor time and keeps the slowest restricted-role plan. The disposable cluster uses `pg_stat_statements` with planning tracking to measure planning, execution and buffer totals directly. The dashboard scenarios run the real `DashboardOverviewService` (service level only: no HTTP, controller streaming deadline, browser or hosted path) as restricted `gymtrack_runtime` for an Owner, a site-restricted custom role (holds `periods.read`), a summary-only custom role holding only `payments.summary.read`, a legacy Manager (deadline sections only), a second tenant and a foreign-organization denial. Extra authorization actors cover an unassigned site, a revoked assignment, a revoked staff membership, a foreign-organization summary grant and no summary grant; the harness reads each actor's effective permissions and assignments from the database and fails on a mismatch. The report's `dashboard` key keeps every observation per actor for the cold first call on a fresh pool and for warm runs: verdict, failure category and phase, sections emitted, populated and degraded (a null section is never populated), sanitized `section_failures` (operation, category, SQLSTATE; no SQL, messages or personal data), per-section and transaction-finish timings, admission and statement counts and digest. Each observation also records `stream_start_ms`, `workspace_delivery_ms`, `identity_bind_ms`, `credential_gate_ms`, `dashboard_entry_ms`, `customer_workspace_ms`, `deadlines_pair_ms`, `upcoming_delivery_ms` and `expired_delivery_ms` (null when missing; the nested `customer_workspace` and `dashboard_entry` values are not added to `identity_bind_ms`, and elapsed workspace delivery is separate from `first_section_ms`, which remains the first non-workspace widget). Direct-login actors (`choose`, `start`, `admin`) are reported under `dashboard.entry` with `dashboard_entry_ms`, recorded route/workspace/section delivery payload observations and no workspace dispatch; exactly one expected route is accepted and unexpected workspace/widget/mixed/duplicate deliveries fail the entry verdict. The compare script adds `workspace_delivery`, `deadlines_pair`, `upcoming_delivery` and `expired_delivery` metrics while retaining legacy report compatibility; `provenance.effective_configuration.deadline_reads` and `dashboard.deadline_reads` identify the selected strategy. Section failures are captured inside each observed operation before the service's savepoint recovery hides them, so several degraded sections in one request are all kept; recovered paired failures record recovery attempts under `recoveries` in the harness only after both expected deadline sections populate, while `dashboard_section_recoveries` is an attempt counter and unrecovered/partial pairs remain `section_failures`. Causes follow production semantics and never come from the SQLSTATE alone: `statement_timeout`, `lock_timeout`, `user_cancellation`, `lock_unavailable`, `admission_deadline`, `acquisition_deadline`, `connect_timeout`, else `unknown_database_failure`. `dashboard_concurrency` runs levels 1/2/4/8 over a pool of 4 for the Owner, restricted, summary-only, single-tenant and mixed-tenant workloads with rotating actors and reports attempted, completed, expected-denial, unexpected-failure and degraded rates separately. After each cell it recovers the Owner, restricted, summary-only and second-tenant actors, verifies them against the oracle and the validated reference digests and records the observations in `recovery` (recovery latency never enters throughput). `dashboard_statements` attributes statements per section from isolated requests diffed after commit and records explicit expected versus observed pg_stat_statements and probe counts (`sequential` baseline Owner/restricted/summary-only/Manager/second-tenant 6/7/3/4/6; `paired` 5/6/3/3/5), so reverting paired to two deadline reads fails acceptance. These counts are application SQL statements excluding transaction control/savepoint statements, and include timeout `SET LOCAL` and scope-bind statements; they are not round trips. Paired executions attribute one `dashboard_deadlines_pair` operation/statement, not individual bucket spans; fallback operations and recovery attempts are counted separately. Every run is checked against an independent oracle computed by superuser SQL (`dashboard-oracle.ts`: sites, collectors, totals, reversals, historical zero groups, section keys, restricted-site isolation, detail identifiers and foreign identifiers), not against the production query; the tiny profile is also checked against a TypeScript site-local calendar model. A denial is acceptable only as HTTP 403 `FORBIDDEN` with `organization_denied` and no sections. `GYMTRACK_PERF_MODE=acceptance` (default) exits non-zero on any unexpected failure, degraded section, recovery failure, count mismatch or distribution drift; `stress` keeps failures and reports `dashboard_acceptance.passed=false`. Unknown modes, profiles or workloads, empty, zero, negative or malformed counts and levels, and a zero-attempt acceptance run are rejected before seeding. The JSON is written before assertions and carries `provenance` (git head, dirty state and source fingerprint, Node, PostgreSQL version, pool size, cgroup limits, effective configuration) and `site_clock`; `host.start` and `host.end` record load and CPU pressure. Before seeding, runs check every site time zone: they refuse to start within 15 minutes before site-local midnight or while PostgreSQL and Node report different site-local dates (offset differences alone are accepted when the site-local dates agree; the error names each zone and both dates, since the database and the TypeScript calendar model would otherwise bucket receipts on different days), wait once for at most 5 minutes after midnight, and fail if the site-local date changes mid-run. `dashboard-benchmark.integration.test.ts` uses the same check to skip its clock-bound assertions. Pre-gate failures such as an admission deadline surface as `credential_unavailable` with the raw cause in `failure`. `GYMTRACK_PERF_LADDER_LEVELS`, `GYMTRACK_PERF_LADDER_ROUNDS` and `GYMTRACK_PERF_LADDER_WORKLOADS` shape the ladder. `GYMTRACK_PERF_PROFILE=tiny|standard|large|history_heavy|recent_heavy` runs `dashboard-profiles.perf.ts` on a deterministic dataset instead (tiny: 4 primary-tenant payments; standard 10,000 with about 20% in the site-local window; large 100,000 with 10%; history_heavy 100,000 with 0.5%; recent_heavy 50,000 with 80%), and `database-baseline.perf.ts` still runs its financial ledger branch on that profile, writing `$GYMTRACK_PERF_OUTPUT.financial.json` so the dashboard profile JSON is not overwritten; performance files run sequentially to keep measurements isolated. Before timing it reports `dataset` facts per organization and site (total, fixture, profile, window, historical, bucket payments, reversals and window reversals of recent or historical receipts, computed from site-local boundaries at one reference time) and fails acceptance when the profile's intended distribution drifts; the second tenant never counts toward primary-tenant figures. Replica-mode synthetic seeding bypasses the dashboard cash projection triggers, so the profile and baseline fixtures run `rebuildDashboardCashProjection` after seeding and before `ANALYZE`; the guard skips that rebuild when the migration is absent so the same harness can run against a base tree. Profile seeding now derives all fixtures/timestamps from `GYMTRACK_PERF_ANCHOR` (no SQL `now()` drift), the profile report includes the anchor, `write_plans`, all emitted statement rows and the second-tenant summary oracle check, and `dashboard-write.perf.ts` writes `$GYMTRACK_PERF_OUTPUT.write.json` with payment/reversal write latency at concurrency 1/2/4/8, lock-wait samples covering payment, reversal and settlement wait queries, deadlock counts, restricted `EXPLAIN (ANALYZE, BUFFERS, SETTINGS, FORMAT JSON)` for the projection query when present, and its `restricted_plan` relation-loop facts. `perf-provenance.ts` excludes untracked `node_modules` dependency paths from dirty/untracked source identity. Ledger recovery recognizes the `ledger_page` activity query alias in `pg_stat_activity`. The dashboard ready path reads that projection instead of the legacy summary rows. Placement is relative to the window, so only the clock matters: do not run across site-local midnight. Use at least `GYMTRACK_PERF_WARM_RUNS=20`, because with fewer than 20 samples nearest-rank p95 equals the maximum. `node scripts/perf/compare-dashboard-reports.mjs --base=a.json,b.json --candidate=c.json,d.json` compares captures from raw observations: attempts, successes, failures, per-run p50/p95, conventional median and range of run p95, absolute max, pooled percentiles, failed-request latency and sample counts. It flags incompatible dataset, scale or server captures, marks reports whose p95 equals the maximum, and withholds the noise heuristic (`insufficient_evidence`, never zero noise) until each side has three distinct comparable captures. A capture supplied twice (same resolved path, identical content under another name, or the same `provenance.generated_at`, git head and start time) counts once and is listed under `duplicates_ignored`; a capture supplied on both sides makes the comparison incompatible. Captures without provenance (legacy) are matched by content only and listed, so independent runs that happen to report identical timings still count separately when their provenance differs; the heuristic is not a significance test, and untouched sections (`first`) show host or tree bias. `cash_summary_plan` and `slowest_plan` keep compact plans (policy subplans elided; `plans_truncated` flags a cut plan) and `misestimates` lists estimated versus actual rows. The default baseline also runs the ledger suite on a frozen eleven-receipt November/December 2026 incident fixture (including a local-midnight receipt and two equal recorded timestamps) in a separate tenant, plus Casablanca Ramadan-transition fixtures and a scalable seeded dataset. Each case is validated against an independent oracle that enumerates expected ids, amounts, stable order, page flags and collection-timezone date semantics; fulfilled wrong rows are reported as degraded and added to acceptance failures, healthy acceptance stops on unexpected errors, and stress reports attempted, completed-correctly, failed and degraded counts separately. Per-attempt latency is recorded separately from batch round duration with p50/p95/max, admission/acquire/finish phases, transaction and ledger durations, application statements, restricted-role `pg_stat_statements` planning/execution/buffer activity, throughput and host memory/CPU/IO pressure. `ledger.concurrency` mixes filtered Owner ledger reads with a second tenant's Dashboard and context reads, validates every result, checks recovery after the queue drains and records separate recovery timings; `ledger.recovery` injects a deterministic 300 ms `ACCESS EXCLUSIVE` lock on disposable PostgreSQL to prove lock-wait observation, statement cancellation/statement-timeout SQLSTATE `57014`, zero lingering runtime backends and correct follow-up requests without claiming the historical 52-second outage was reproduced. `ledger.explain` captures restricted-role `EXPLAIN (ANALYZE, BUFFERS, SETTINGS, FORMAT JSON)` summaries for read-only fixtures and separates planning from execution cost. `cash-summary-and-deadlines.integration.test.ts` exercises the exact web ledger contract through HTTP (`GET /payments?limit=25&offset=0&receivedFrom=2026-12-01&view=ledger`), verifies the request reached the database, covers single/both date bounds, same-day, future, collector, site, pagination, midnight and cross-site collection timezone semantics, and proves Staff, wrong-organization and revoked actors are denied before `payments_ledger` while permitted non-ledger reads stay site-scoped. `GYMTRACK_PERF_DRIVERS=0` skips the unrelated driver comparison. A final `write_plans` pass sets a cash PIN for the owner and runs `register_and_collect` with the same warmup and warm-run counts, reporting wall-time percentiles and per-call planning and execution for each `app.*` insert. `GYMTRACK_PERF_PLANS=0` skips it. `session-gate.perf.ts` times the credential and session gate alone, one Members page and the dashboard, writes `$GYMTRACK_PERF_OUTPUT.session-gate.json`, and fails if any of them opens a second transaction or writes. It never connects to hosted DEV or PROD and is not part of CI or `pnpm test:database`.

Use the same UTC `GYMTRACK_PERF_ANCHOR` for both captures, close to the test date because business windows use the database clock. Set `GYMTRACK_PERF_WARMUP_RUNS` (default 3), `GYMTRACK_PERF_CONCURRENCY` (default 8), `GYMTRACK_PERF_MEMBERS` (default 10000), `GYMTRACK_PERF_PAYMENTS` (default 100000), `GYMTRACK_PERF_WARM_RUNS` (default 15), `GYMTRACK_PERF_OUTPUT` for the JSON report, `GYMTRACK_PERF_REVISION` to label it, `GYMTRACK_PERF_PLANS=0` to skip plans and `GYMTRACK_PERF_EXTRA_SQL` to apply an experimental SQL file before `ANALYZE` (default run and dashboard profiles; its SHA-256 prefix is recorded as `provenance.effective_configuration.extra_sql`). Leave `GYMTRACK_PERF_DEADLINE_READS` unset or `sequential`: the only production deadline strategy. The harness still parses `pipelined` and `paired` but fails on them because those readers are removed. The baseline always installs the disposable #214 invoker candidate and times `summary.owner.rows.<candidate>` and `summary.manager.rows.<candidate>` for every cash-summary candidate. Run it alone on a shared machine; the timings are noisy under concurrent load.

To compare a revision that predates the harness, copy `apps/api/test/performance`, `apps/api/vitest.config.performance.ts` and the `trackPlanning` change to `apps/api/test/support/customer-postgres-harness.ts` into a disposable worktree of that revision (adding `pg` there), then run its Vitest performance config with the same settings. Such revisions report zero statement counts and no `admission` samples; compare the plan pass `pg_stat_statements` count instead.

The fixture defaults to the current instant and records its anchor. Reversed receipts have no active settlement. Unpaid and overdue ledger scenarios require nonempty matching pages. Small datasets or an anchor far from the database clock can fail this requirement.

The contention report separates attempted and successful requests per second and includes a manager reading two gyms. Before any timed sample, a separate connection per driver verifies `gymtrack_runtime` as current and session user, no superuser or `BYPASSRLS`, active row security on `app.payments`, numeric and bigint exactness, JSON/null/boolean values, date and timestamptz values (recording each driver's native result type), write/read/snapshot isolation, read-only write rejection (`25006`), transaction-local identity cleanup after sequential and concurrent transactions, savepoint rollback, interrupted-write rollback, check and idempotency unique-violation translation, and revoked credential-gate denial with restoration after cleanup. postgres.js uses the production `DatabaseService` transactions; pg uses `pg.Pool` with `drizzle-orm/node-postgres`, the same four-connection limit, connect timeout and idle timeout from `RUNTIME_DATABASE_CLIENT_OPTIONS`, the same access mode and snapshot isolation in its `BEGIN`, and loopback-only TLS off inside this harness. That TLS-off local setting must never be copied into runtime TLS verification, which remains owned by `database.service.spec.ts` and `poolOptions`/`poolConnectionString`. The driver comparison runs postgres.js, pg, pg, postgres.js through the application services for context, the first ledger page, all three owner dashboard sections and member creation. The harness rolls back the member-creation transaction and compares stable response fields across runs. A missing or degraded dashboard section fails the comparison. Each worker makes the configured number of warm runs under contention. Samples report cold time, cold connection opens and connect time, warm and concurrent latency summaries, failed-sample latency, attempts, errors, successful and attempted throughput, admission/acquire/finish phases, statements, transactions, opened connections, labeled session counts during and after close, CPU and memory deltas; aggregate summaries pool all ABBA runs per scenario and driver (including failed latency, pooled throughput, phases, statements, transactions, cold connect time, CPU, heap and RSS growth) and warn when fewer than 20 warm samples make p95 equal the maximum. Sample errors are retained in the report, recorded in `drivers.acceptance.failures`, and fail the baseline acceptance check. The credential-gate probe snapshots and restores any pre-existing gate row in cleanup. The harness checks result parity, transaction-local identity cleanup, bigint precision and recovery after division by zero and statement cancellation. These timings exclude HTTP handling, token verification and browser rendering.

Ledger and contention warm-ups are validated and reported separately from measured samples; unexpected warm-up outcomes fail acceptance. Driver warm-ups must match the cold result and do not enter latency summaries. Direct driver cleanup holds all configured slots and checks the actual backend IDs used by the identity and recovery probes. Pooler cleanup is sample-only; reported backend counts do not establish reuse or complete coverage.

Ledger concurrency evidence requires measured samples of all four routes (at least `ceil(4 / concurrency)` rounds). The route order is incident ledger, Dashboard, scalable ledger, then context. With concurrency above 1, each route must overlap a traced database operation from the other group (ledger vs. Dashboard/context); the trace includes admission and acquisition, so it does not prove simultaneous SQL execution or database contention. Concurrency 1 requires at least four rounds and is serial characterization. The report records configured and actual rounds. SQLSTATE `57014` alone does not distinguish explicit cancellation from statement timeout.

A hard driver-comparison failure stops the run in either mode. When `GYMTRACK_PERF_OUTPUT` is set, check `$GYMTRACK_PERF_OUTPUT.drivers.failure.json` for the failed phase, completed driver probes, timing samples and protocol captures collected before the failure; otherwise the same evidence is written to stderr. Interrupted measurements are listed separately under `partialMeasurements` with their measurement step, observed timings and counters, never as completed samples. A measured sample in this partial report is not a validated sample. No raw errors, queries, scenario results or connection addresses are included. An early abort does not write the main report; successful runs keep the normal baseline JSON format.

`plan-cost.perf.ts` runs in the same command and writes `$GYMTRACK_PERF_OUTPUT.plan-cost.json`. It captures the SQL each screen's services send, then runs `EXPLAIN (GENERIC_PLAN, MEMORY, SUMMARY)` as `gymtrack_runtime` on a warm connection for the dashboard statements, members, member details, memberships, membership plans and register-and-collect, and reports planner memory, planning time and plan line count per statement. It also reads the resident and private memory of one backend from `/proc` after connecting, after one dashboard and after ten. To run it alone, use `pnpm --filter api exec vitest run --config vitest.config.performance.ts test/performance/plan-cost.perf.ts`.

`rls-initplan-parity.integration.test.ts` is the acceptance test for a migration that rewrites RLS expressions without changing access. It seeds one disposable cluster at the previous version, records every readable row and every rolled-back insert, update and delete outcome for each actor, session setting and table, applies the candidate migration in place and requires identical results. Tables come from the catalog, so a new runtime grant joins the comparison; seed at least one row for it in `test/support/rls-parity.ts`. Add a version pair to the test when a migration changes a policy expression. Keep each pair in its own `describe.concurrent` block, so they run side by side. CI runs this file on its own runner with `pnpm test:database --part=policies`; the other files run with `--part=suites`.

The membership-period visibility matrix compares the immediately preceding and candidate migration boundaries in separate standalone disposable clusters using the same fixture and restricted runtime role. The identity cleanup assertion checks two actors and the following unbound read on the same PostgreSQL backend PID.

A separate untimed loopback pass counts PostgreSQL frontend frames on a fresh connection and its next transaction. Flights count groups of outbound query messages separated by server data. They approximate request/response exchanges and exclude authentication. The counter retains only frame headers. postgres.js with `prepare: false` sends Parse/Describe/Flush and Bind/Execute/Sync as separate flights for parameterized queries and performs cold type discovery, while pg sends parameterized statements in one extended flight and parameterless control statements as simple queries; compare flights with wall time and do not treat a flight as a TCP packet or endpoint guarantee. By default both clients connect directly to the disposable cluster. An optional `GYMTRACK_PERF_ISOLATED_POOLER_URL` must use the restricted role on 127.0.0.1 port 6543 and route to that same disposable cluster. Direct measurements alone cannot justify switching the production driver; runtime adoption also requires the plan's endpoint gate (≥15% lower endpoint p95 on two representative routes or ≥20% more successful throughput at equal resources), no material correctness/security/reliability regression, and revalidation after the ledger safety changes.

## API load testing

`pnpm perf:load` boots a disposable PostgreSQL 17 cluster with every migration, seeds synthetic primary and secondary organizations, runs `ANALYZE app.customers` after the bulk insert so k6 never starts on unanalyzed customer rows, starts the synthetic local JWKS auth server, launches the bundled `apps/api/dist/bundle/main.mjs` as `gymtrack_runtime`, and runs a k6 scenario (`tests/performance/{smoke,load,stress}.ts`) with a continuous cross-tenant denial canary. Build the API first with `pnpm build:api`, and install `k6` in a standard location or set `GYMTRACK_K6_BIN` to its absolute executable path. Use a regular file inside the checkout for `--env-file`. Symlinks are rejected. If you keep credentials outside the checkout, inject the load-test settings through the process environment and omit `--env-file`. Environment values override the local file. If overriding `GYMTRACK_TEST_PG_BIN`, use an absolute directory.

Options: `--profile=smoke|load|stress` (default `smoke`), `--members=<count>` (default `250`, clamped `10..100000`), `--env-file=<path>` (default `.env.loadtest`), and `--target=<url>` (optional isolated VM target). Target URLs are restricted to loopback and private IPv4 ranges unless explicitly matched by `GYMTRACK_LOAD_ALLOW_HOST`; hosted `.vercel.app` and `.supabase.co` hosts are always rejected.

## API startup and DEV pool comparison

`node scripts/perf/measure-api-startup.mjs --runs=15` starts the bundled API repeatedly and reports the time from process start to the first `/health` answer. It needs no database. Pass `--entry=apps/api/dist/main.js` to time the unbundled build. Telemetry stays off, so hosted cold starts are longer; read those from the cold-start panel.

`scripts/perf/compare-dev-pool.mjs` compares database pool settings on DEV. It starts three local API processes on the DEV database, signs in with two DEV test accounts and sends the same 21 read-only requests every 15 seconds, about nine working staff. `--round-seconds` spreads the same requests over a longer round when DEV cannot serve the default rate; use one value for every setup. Before each run it waits until swap-in is below 20 pages/s and connections are back to their starting level, and stops if that takes over 15 minutes. It then reports status codes, p50/p95 per route, statements, transactions, admission and acquisition per route, and the lowest memory, highest swap, swap-in rate and connections of the DEV host from Grafana. It refuses any other project. Use it when nobody else uses DEV; only the comparison is valid because network time differs from Vercel.

```sh
GYMTRACK_DEV_OWNER_EMAIL=<owner> GYMTRACK_DEV_STAFF_EMAIL=<staff> \
  pnpm env:run DATABASE_URL,SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,GRAFANA_TOKEN \
  node scripts/perf/compare-dev-pool.mjs \
  --setups=4:2,2:1 --runs=3 --password-file=<file> --output=<file>
```

Use a build directory under `apps/api` without symlinks (default `apps/api/dist`). The script stages each variant in a temporary directory beside the build and removes it on exit. Each setup is `max:MAX_HEAVY_READS` and the order alternates between runs. One run of one setup takes about 7 minutes.

Each run exports a self-contained HTML dashboard to `.cache/perf/<timestamp>-<profile>/report.html`. To stream both API OTLP traces/metrics and k6 Prometheus Remote Write metrics to Grafana Cloud, copy `.env.loadtest.example` to gitignored `.env.loadtest` and supply dedicated local `GRAFANA_LOCAL_OTLP_*` credentials plus `K6_PROMETHEUS_RW_*` credentials. Never reuse hosted DEV or PROD Grafana tokens or run load tests against hosted deployments.

## Browser performance captures

Use `GYMTRACK_PERF_JOURNEY=1 pnpm qa:journeys --project=chromium-member-permissions --project=chromium-journey-mobile` for the selected desktop and mobile journeys including filtering, pagination, registration and cash checkout. Add `perf-baseline.spec.ts` to limit the capture to login, repeated dashboard navigation, concurrent member lists in two gyms and intercepted member editing. Use `GYMTRACK_PERF_JOURNEY=1 pnpm qa:journeys --project=chromium-member-permissions screen-requests.spec.ts` to add per-request statement counts to the staged request budgets ([runtime monitoring](../observability/runtime-monitoring.md#screen-request-budgets-and-hosting-comparisons)). This opt-in Chromium profile applies synthetic 80 ms latency, 10 Mbps down and 2 Mbps up to instrumented tabs. It does not simulate server cold starts or establish real latency from Morocco.

The recorder timestamps visible dashboard headings, dialog shells and form controls at animation frames. All-widgets timing requires the three owner widgets. Submit feedback marks a pending form and completion marks its removal or return from pending. Check the journey assertions for business success. Request stream time spans response start to response end. Correlate the timestamps with navigation, filter, retry, refresh and form events without recording form values or URLs.

Compare matching revisions and fixtures using the Playwright performance attachments. The recorder allows five seconds for requests started during the journey and their timing data to finish. Unfinished captures count toward both `incomplete` and `dropped`. Check failed and dropped counts before comparing request totals and bytes. For each navigation use the last LCP candidate, and treat click events as samples above the 16 ms reporting threshold. Receipt timing runs from registration submission to the client effect. Match request IDs to the web server logs and trace IDs to the API where available. The harness generates an ephemeral signing key shared only by its local servers.

The dashboard baseline checks that three Members → Dashboard round trips keep the same browser document. A separate reload must create a new document. Compare the reload marker separately from link clicks. The isolated profile records local API, database and web events under `server-logs/*-timings.jsonl` without contacting Grafana. Join the browser request ID to the web event, then match the web span ID to the HTTP parent ID and follow the database child spans within the trace.

The driver report records `recoveryMs` separately for SQLSTATE `22012` and `57014`, with aggregate summaries across ABBA runs. The interval includes rollback and the first successful repeat of the workload after the query rejects. It excludes the deliberate delay before cancellation and subsequent pool cleanup checks. The report also flags direct-loopback transport as a limitation until representative isolated transaction-pooler evidence is captured; service-level timings are not an HTTP endpoint claim.

## Web bundle comparisons

Run `pnpm --filter web analyze --snapshot <name>` to save a Turbopack bundle
snapshot under `apps/web/.next/diagnostics/analyze` without starting a server.
Export it with `pnpm --filter web exec next analyze export --snapshot <name>`.
Compare the same routes and build settings across revisions. The analyzer
reports bundle composition. Measure RSC transfer and request counts separately
in the browser journey.

## Local Sonar review

[CI scans pull requests into `develop`](../ci-cd.md#sonarqube-cloud-scan) with SonarQube Cloud as an advisory
check. Read the result of one open pull request with:

```sh
pnpm sonar:pr <number>
```

It never starts a scan and needs no credential, because the project's results are public. It compares the scanned
commit and target branch with the open pull request on GitHub, then lists the quality gate, open issues and security
hotspots to review.

| `analysis` | Meaning | Next step |
| --- | --- | --- |
| `VERIFIED` | The scan is for the current head and target branch. Only this can give `PASS` (exit 0) or `FAIL` (exit 1) | Handle each finding |
| `STALE` | The scan is for an older commit | Wait for the Sonar run, or rerun it |
| `WRONG_TARGET` | The scan compared the current head with another branch, for example before the pull request was retargeted | Rerun the Sonar run |
| `MISSING` | No scan exists | Check the Sonar run |
| `INELIGIBLE` | CI does not scan this pull request: a fork, Dependabot, or a target other than `develop`. An older record does not count | Note it on the pull request and continue |
| `UNAVAILABLE` | SonarQube Cloud could not be read | Note it on the pull request and continue |
| `UNVERIFIED` | GitHub could not confirm the head, or the pull request is closed | Check the number and network access |

Everything except `PASS` and `FAIL` exits 2 and is not a result. The verdict covers the gate only: a `PASS` can
still list issues or hotspots, or say that one of the lists could not be read.

If anonymous reading is refused, the command retries with `SONARQUBE_CLI_TOKEN` or `SONARQUBE_TOKEN` from the
environment or the ignored `.config/sonar/sonarqube.env`. Use a token with Browse permission only, never an
administrator token ([key lookup](../../README.md#use-a-key-the-apps-do-not-load)). `GITHUB_TOKEN` or `GH_TOKEN`
is optional and raises the GitHub rate limit.

## Optional CodeRabbit review

CodeRabbit can review your committed changes before you push. It is optional, and nothing waits for it.

**Set up once per machine.** Install the [official CLI](https://docs.coderabbit.ai/cli/index.md), then a person
signs in. On a remote machine, the browser must reach the sign-in callback on that machine's localhost, for
example through SSH port forwarding.

```sh
curl -fsSL https://cli.coderabbit.ai/install.sh | CR_CLI_SKIP_LOGIN=1 sh
coderabbit auth login --no-browser
```

**Review the branch.** Fetch `origin/develop` and commit first.

```sh
pnpm --silent review:coderabbit --check
pnpm --silent review:coderabbit
```

The first command only reports whether a free review is available. The second sends the committed diff to
CodeRabbit and prints one JSON report with the base, the reviewed `head` and each finding's severity, file, lines
and detail. Allow up to 45 minutes and run it in the background.

- **It is an outside service.** Never send an undisclosed vulnerability, a secret or private data.
- **It must stay free.** The command starts no review when the organization can be charged, or when the free
  allowance is used up, or when CodeRabbit's usage answer fails or is unclear. It never passes `--use-credits` and drops `CODERABBIT_API_KEY`. The check
  relies on what CodeRabbit reports, so sign in with an organization on the Free or open-source plan. Do not start
  a trial, add a payment method or install the GitHub App without the owner's approval.
- **Exit 2 means no usable result, never a blocked change.** Read `status` and `reason`, note them on the pull
  request and continue. Do not retry in a loop when the allowance is used up.
- Only `COMPLETED` and `NOTHING_TO_REVIEW` exit 0. `INCOMPLETE` and `STALE` can still list findings, but they do not cover the whole change or the current head.

[REVIEW.md](../../REVIEW.md#automated-findings) says how to handle the findings.

## Debugging quick map

| Symptom | Inspect first |
| --- | --- |
| Empty rows | Live staff/site state, `gymtrack_runtime` role, transaction-local identity |
| `401` vs `403` | JWT verification/session expiry vs live authorization |
| Stale session/logout | Identity-keyed state, context selection, late requests, cache isolation |
| Wrong environment | [environments.json](../environments.json), exact app/config SHA, runtime env source |
| Pool exhaustion | `apps/api/src/database/database.service.ts` limits, transaction lifetime |
| Slow route / high p95 | Tracing spans and `EXPLAIN (ANALYZE, BUFFERS)`: separate pool-admission wait (`max: 4`), `organization_mutex` wait, RLS planning cost, and redundant `getContext()` or waterfall calls |
| Migration drift | Registered checksums, live history/catalog, last receipt |
| Cache/hydration issue | Server/client boundary, per-user caching, browser evidence |

Never print secrets when debugging. Report exact commands, SHAs, observed
outcomes, and remaining unverified surfaces in handoffs.
