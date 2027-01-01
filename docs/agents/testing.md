# Testing commands and debugging

Use this guide to pick a command. [Test policy](../TESTING.md) decides which tests stay in CI. [Browser tests](../../tests/e2e/README.md) covers journey authoring, evidence and regression proof.

## Choose your verification path

**Default: code checks only.** The [local verification rule](../../AGENTS.md#local-verification) limits local work to path 1. Paths 2 to 5 are opt-in: run one only when the owner explicitly asks for that activity. The [DEV migration steps](../database-migrations.md#author-and-apply) of your own pull request need no request.

- A UI edit, a bug fix, or a general request to test, verify or finish does not ask for a runtime activity. A request for one activity does not cover another.
- Do not ask for permission as a routine step. Finish the code checks and [report what was not run](#report-unrun-proof).
- Required CI, review and approval gates stay the same.

| Path | Command(s) | Prerequisites & target | What it proves | What it does **not** prove |
| --- | --- | --- | --- | --- |
| **1. Code checks *(default)*** | Diff review, [static checks](#static-checks) and [focused pure unit tests](#focused-unit-tests) | Installed dependencies. No server, build, browser or database | Types, lint, standards, contracts and isolated logic | Anything at runtime: HTTP, RLS, rendered UI, measured speed |
| **2. Disposable PostgreSQL 17** *(on request)* | `pnpm test:database` or `pnpm checks:changed --test apps/api/test/<file>.integration.test.ts` | Local PostgreSQL 17 binaries (loopback only) | Real SQL migrations, grants, constraints, and RLS under `gymtrack_runtime` | Hosted DEV/PROD state or browser integration |
| **3. Disposable browser journeys** *(on request)* | `pnpm qa:journeys` or `pnpm checks:changed --test tests/e2e/<file>.spec.ts --project <project>` | Local web + API + disposable PostgreSQL 17 + synthetic auth | Rendered controls, desktop/mobile UI, focus, custom-role activation (`RBAC_CUSTOM_ROLE_ACTIONS`), persistence | Hosted Supabase Auth and its token hook, Vercel routing, provider config |
| **4. Shared Supabase DEV** *(on request)* | `pnpm dev:api` + `pnpm dev:web` | [Infisical or local env files](../../AGENTS.md#env-variables), `pnpm env:check`, owned synthetic fixtures | Real DEV Auth & `gymtrack_runtime` | Hosted deployment or hosted acceptance |
| **5. Hosted acceptance** *(owner-controlled)* | Owner verifies deployed URLs (or an agent asked to, under [standing authorization](../../AGENTS.md#standing-authorization)) | Live deployment | Live hosted routing, Auth callbacks, environment health | Never inferred from local runs or CI |

### Checks by change

The last column is not a local to-do list. Report it as unrun unless CI or a requested run covers it.

| Change | Default code checks | Runtime proof, on request |
| --- | --- | --- |
| Docs only | `pnpm docs:check`. Review consistency manually | None |
| Pure domain logic | Focused unit tests for behavior and edge cases, lint and types | None |
| Web session, routing or UI | Focused pure unit tests, lint and types. Read the changed states, focus handling and responsive classes in the code | A browser journey, with mobile emulation for UI or input changes |
| API HTTP contract | Focused pure unit tests, lint and types, `pnpm check:contract` | HTTP tests, and isolated PostgreSQL when business-table access changes |
| Database, auth, RLS or migration | `pnpm lint:standards`. Read the SQL for grants, policies, tenant scope and locks | Isolated PostgreSQL with negative tenant/site/role tests, plus migration and catalog checks |
| Hot-path SQL, RLS or performance | Read the code against the [performance rules](../../CODE-STANDARDS.md#3-performance-by-default): transactions, round trips, repeated RLS reads, waterfalls, caching | `pnpm test:database` and base-vs-head [`pnpm perf:database`](#database-performance-baseline) with `EXPLAIN (ANALYZE, BUFFERS)` |
| Web request count on a staff screen | Trace the reads in the code and compare them with the budgets | [`screen-requests.spec.ts`](../../tests/e2e/README.md#screen-request-budgets) |
| Delivery script or CI | Focused tests of pure functions, and a read of the diff | `pnpm test:delivery`, plus exact-head CI evidence |

### Report unrun proof

Name each runtime proof the change would need, and say it was not run and whether CI covers it. Do not call the change verified at runtime, and do not present a code reading as a measurement. Browser tests do not run in CI for pull requests into `develop`, so an unrun journey stays an open gap there.

## Changed-test runner and focused checks

Plan first, then run only the safe checks yourself. Full suites (`check:web`, `check:api`, `check`) stay in CI unless the owner asks for them.

```sh
# Preview without installing or running anything.
node scripts/dev/checks-changed.mjs --smart --plan --base "${BASE_SHA:?Set BASE_SHA to the verified target commit}"
```

**Never run `verify:smart --quick` or `--final` automatically.** Final can start PostgreSQL, builds and browsers, and quick can run HTTP tests and script tests that launch subprocesses. Treat the plan's `RUN` and `REVIEW` lines as suggestions: pick the static checks and pure unit tests, and report the rest.

### Static checks

Choose the ones that match the changed files:

- API: `pnpm lint:api`, `pnpm typecheck:api`.
- Web: `GYMTRACK_DIFF_BASE="$BASE_SHA" pnpm lint:web:changed`, `pnpm typecheck:web`.
- Browser test sources: `pnpm lint:e2e`, `pnpm typecheck:e2e`. They launch no browser.
- Any source: `pnpm lint:standards`, `pnpm lint:tests`, `pnpm test:delta`, `pnpm knip`.
- Contracts and docs: `pnpm check:contract`, `pnpm docs:check`.
- Always: `git diff --check` and a read of the full diff.

### Focused unit tests

```sh
pnpm checks:changed --base "$BASE_SHA" --test apps/api/src/payments/calendar.spec.ts
```

Read the test file first. Run it only when it exercises isolated logic in memory. Skip a file that starts a Nest application, HTTP server, build, browser, database or child process, or that needs environment files or network access. `*.e2e-spec.ts`, `*.integration.test.ts`, `*.browser.test.mjs`, `server-boundary.test.mjs` and Playwright specs always need a request. If no safe test exists, say so.

### Runner modes

Use the smart modes only when the owner asks for that run, and read its plan first.

```sh
pnpm verify:smart --quick --base "$BASE_SHA"
pnpm verify:smart --final --base "$BASE_SHA"
pnpm checks:changed --test tests/e2e/member-permissions/owner-journey.spec.ts --project chromium-member-permissions
```

| Mode | Behavior |
| --- | --- |
| `--final` (smart default) | Runs focused tests, then static checks and the selected database, Playwright and server-boundary jobs. `--test` adds to discovery. It refuses `--name` and `--project` |
| `--quick` | Defers static checks, manifest verification and those expensive jobs. Script tests can still launch subprocesses, so read `--quick --plan` first. Exits nonzero for an empty selection |
| `checks:changed` | For diagnosis. `--test` is repeatable and replaces automatic selection in this mode and in quick mode. `--name` filters cases by regex. `--with-lint` adds recommended lint, types, standards, test hygiene and contract checks |

**Read the result:**

- Final needs a test from each changed API or web source scope (TS, TSX or MJS), or a Playwright journey. A tooling test does not count.
- Missing files or zero executed tests fail. A nonzero count alone does not establish coverage: check affected callers, docs and the [boundary evidence](../../.agents/skills/verify/SKILL.md#boundary-evidence-checklist), and resolve every REVIEW item.
- Automatic selection covers colocated API, web and script tests, `globals.css`, `package.json`/`pnpm-lock.yaml` and `docs/*-api*.yaml`. Feature changes can recommend a browser selector without scheduling Playwright.
- Complete logs are under `.cache/focused-checks/run-*`.

**Individual checks:**

- `pnpm lint:standards` checks the diff for comments/TODO, API database and pool use (`.prepare()`, `prepare: true`, direct `database.db`), web calls and caching (`revalidatePath(..., "layout")`, `"use cache"`, `unstable_cache`, dashboard `setInterval`), new SQL RLS (`InitPlan` `current_setting()`, no row-parameterized `private.*` helpers in `FOR SELECT`), and web CSS, overflow and raw amounts.
- `pnpm lint:web:changed` lints only changed web files. It lints everything when lint configuration, dependencies or TypeScript settings change, when a possible route file is added, or above 200 changed files. CI always lints everything.
- `pnpm test:web:browser` (on request) runs isolated React component tests in a browser. It is not part of required CI.
- `pnpm test:database --part=policies` (on request) runs the RLS comparison. `--part=release` runs the database security file and the release rehearsal. `--part=suites` runs the other files. CI runs the three parts on separate runners.
- `pnpm typecheck:api`, `pnpm typecheck:e2e` and local hygiene lint reuse state under `.cache`. A fresh checkout starts cold.

To find an order-dependent API test, when asked to diagnose the suite:

```sh
pnpm --filter api exec vitest run --maxWorkers=1 --sequence.shuffle.files --sequence.seed=<n>
```

Run `pnpm run doctor` before requested journeys. The [verify skill](../../.agents/skills/verify/SKILL.md) lists the full ladder.

### Focused authentication and authorization smoke

On request only: this starts the app and a browser.

```sh
pnpm qa:journeys --project=chromium-desktop --project=chromium-mobile --project=api authentication.spec.ts authorization.spec.ts
```

This covers anonymous navigation, sign-in redirects, recoverable provider errors and API denials. It does not select authenticated journeys. Hosted CI evidence is in [CI/CD](../ci-cd.md#full-github-validation).

### RLS migration comparison

`rls-initplan-parity.integration.test.ts` is the acceptance test for a migration that rewrites RLS expressions without changing access. It records every readable row and every rolled-back insert, update and delete outcome per actor, session setting and table, applies the candidate migration, and requires identical results. CI runs it. It needs PostgreSQL, so a local run is on request only.

- Add a version pair when a migration changes a policy expression. Keep each pair in its own `describe.concurrent` block.
- Tables come from the catalog, so a new runtime grant joins the comparison. Seed at least one row for it in `apps/api/test/support/rls-parity.ts`.
- `membership-periods-rls-parity.integration.test.ts` compares membership-period visibility across its migration boundary in separate clusters.

## Database performance baseline

On request only. Use `pnpm perf:database` to compare SQL, RLS or transaction changes between two revisions. It starts disposable PostgreSQL 17 clusters with every migration, seeds synthetic data and times the real services as `gymtrack_runtime`. It never connects to hosted DEV or PROD, and it is not part of CI or `pnpm test:database`.

It measures services, not HTTP, token verification, streaming to a browser or hosted latency. Run it alone: concurrent load makes the timings noisy.

```sh
GYMTRACK_PERF_ANCHOR=<UTC timestamp near now> \
GYMTRACK_PERF_WARM_RUNS=20 \
GYMTRACK_PERF_REVISION=<label> \
GYMTRACK_PERF_OUTPUT=<file>.json \
pnpm perf:database
```

| Report | Content |
| --- | --- |
| `$GYMTRACK_PERF_OUTPUT` | Financial reads, dashboard and ledger scenarios, driver comparison, plans and provenance. With a profile set, this file holds the dashboard profile |
| `.financial.json` | The financial ledger branch, when a profile is set |
| `.write.json` | Payment and reversal write latency at concurrency 1/2/4/8, lock waits and deadlocks |
| `.plan-cost.json` | Planner memory, planning time and connection memory for the main screens |
| `.session-gate.json` | The credential and session gate alone, one Members page and the dashboard. Fails if any opens a second transaction or writes |
| `.member-search.json` | Median, 95th percentile, results and statements of each kind of member search |
| `.drivers.failure.json` | Evidence from a driver comparison that stopped early |

| Variable | Default | Use |
| --- | --- | --- |
| `GYMTRACK_PERF_ANCHOR` | now | Use the same UTC value for both captures, close to the test date |
| `GYMTRACK_PERF_WARM_RUNS` | 15 | Use at least 20. Below that, p95 equals the maximum |
| `GYMTRACK_PERF_WARMUP_RUNS`, `GYMTRACK_PERF_CONCURRENCY` | 3, 8 | Unmeasured runs, and workers under contention |
| `GYMTRACK_PERF_MEMBERS`, `GYMTRACK_PERF_PAYMENTS` | 10000, 100000 | Dataset size |
| `GYMTRACK_PERF_PROFILE` | unset | Dashboard dataset: `tiny`, `standard`, `large`, `history_heavy` or `recent_heavy` |
| `GYMTRACK_PERF_MODE` | `acceptance` | `acceptance` exits nonzero on any failure, degraded section, count mismatch or dataset drift. `stress` keeps failures and reports `dashboard_acceptance.passed=false` |
| `GYMTRACK_PERF_LADDER_LEVELS`, `_ROUNDS`, `_WORKLOADS` | `1,2,4,8`, 5, all | Dashboard concurrency |
| `GYMTRACK_PERF_EXTRA_SQL` | unset | Experimental SQL file applied before `ANALYZE`. Its hash is recorded |
| `GYMTRACK_PERF_PLANS=0`, `GYMTRACK_PERF_DRIVERS=0` | on | Skip plans, or the driver comparison |
| `GYMTRACK_PERF_DEADLINE_READS` | `sequential` | Leave unset. `pipelined` and `paired` fail because those readers were removed |
| `GYMTRACK_PERF_ISOLATED_POOLER_URL` | unset | Optional pooler on `127.0.0.1:6543`, with the restricted role, in front of the same disposable cluster |

One part alone:

```sh
pnpm --filter api exec vitest run --config vitest.config.performance.ts test/performance/plan-cost.perf.ts
```

The member search alone, with 1,000 members and then with 10,000. It measures 30 runs by default and prints the report when `GYMTRACK_PERF_OUTPUT` is unset:

```sh
GYMTRACK_PERF_MEMBERS=1000 GYMTRACK_PERF_WARMUP_RUNS=3 GYMTRACK_PERF_WARM_RUNS=30 pnpm perf:database member-search.perf.ts
```

The automatic member archive harness defaults to 5,000 members over 40 gyms (`GYMTRACK_PERF_MEMBERS` accepts 2,000 to 100,000), reports seven archive and owner scenarios, captures query plans and fails on budget, integrity or full-table sequential scan violations:

```sh
GYMTRACK_PERF_MEMBERS=5000 pnpm perf:database member-auto-archive.perf.ts
```

`monthly-report.perf.ts` measures `GET /monthly-report` for the last complete month, in the service and the database:

```sh
GYMTRACK_PERF_ANCHOR=<UTC time> GYMTRACK_PERF_MEMBERS=10000 GYMTRACK_PERF_PAYMENTS=100000 GYMTRACK_PERF_WARMUP_RUNS=3 GYMTRACK_PERF_WARM_RUNS=30 GYMTRACK_PERF_REVISION=<commit> GYMTRACK_PERF_OUTPUT=<file>.json pnpm perf:database monthly-report.perf.ts
```

### Compare two captures

```sh
node scripts/perf/compare-dashboard-reports.mjs --base=a.json,b.json --candidate=c.json,d.json
```

- Take three distinct captures per side, with the same dataset, scale and host. With fewer, the script reports `insufficient_evidence` for noise. Duplicates count once, and a capture given on both sides makes the comparison incompatible.
- Check failures and degraded sections before latency. Every result is checked against an independent oracle, so a fast wrong answer is a failure.
- Untouched sections (`first`) show host or tree bias. The noise heuristic is not a significance test.
- Do not run across site-local midnight. The harness refuses to start in the 15 minutes before it and fails if the date changes mid-run.
- Statement counts exclude transaction control and savepoints, and are not round trips.
- SQLSTATE `57014` alone does not separate an explicit cancel from a statement timeout.
- An early abort writes no main report. Partial measurements are not validated samples.

For a revision that predates the harness, use a disposable worktree of it. Copy in `apps/api/test/performance`, `apps/api/vitest.config.performance.ts` and the `trackPlanning` change to `apps/api/test/support/customer-postgres-harness.ts`, add `pg`, and use the same settings. Such revisions report zero statement counts and no `admission` samples, so compare `pg_stat_statements` counts instead.

### Driver comparison limits

The harness compares postgres.js with pg on the same disposable cluster. Any sample error, identity leak or precision mismatch fails it. Its TLS-off setting is for loopback only: never copy it into runtime TLS verification, which `database.service.spec.ts` owns.

Direct measurements alone cannot justify a new production driver. That also needs isolated transaction-pooler evidence, at least 15% lower endpoint p95 on two representative routes or at least 20% more successful throughput at equal resources, and no material correctness, security or reliability regression.

**Postgres.js and Supavisor compatibility evidence (2026-12-29):** the runtime still uses Postgres.js with `prepare: false`, `fetch_types: false`, `max: 4`, `idle_timeout: 25`, `max_lifetime: 1800`, `connect_timeout: 10` and verified pooler TLS. The disposable driver harness already checks both drivers for value parity (numeric, bigint, date, timestamptz, JSONB, null), transaction modes, read-only refusal, cross-tenant identity cleanup, savepoints, interrupted writes, constraint/error mapping, credential-gate recovery, SQLSTATE `22012`/`57014` recovery, connection cleanup and protocol round trips. It runs on direct PostgreSQL or an optional loopback pooler, not hosted Supavisor; a hosted transaction-pooler comparison of Postgres.js pipelining and round trips has not been run. Keep the current driver and `prepare: false` until a requested isolated pooler capture passes the parity checks and the p95/throughput threshold above.

## API load testing

On request only. `pnpm perf:load` starts a disposable PostgreSQL 17 cluster, a synthetic auth server and the bundled API as `gymtrack_runtime`. It then runs a k6 scenario with a continuous cross-tenant denial check. Build first with `pnpm build:api`, and install `k6` or set `GYMTRACK_K6_BIN` to its absolute path. An overriding `GYMTRACK_TEST_PG_BIN` must also be absolute.

| Option | Default | Notes |
| --- | --- | --- |
| `--profile=smoke\|load\|stress` | `smoke` | Selects `tests/performance/<profile>.ts` |
| `--members=<count>` | 250 | Limited to 10–100000 |
| `--env-file=<path>` | `.env.loadtest` | A regular file inside the checkout. Symlinks are rejected. Process values override it. If you keep credentials elsewhere, inject them through the process environment and omit this option |
| `--target=<url>` | local | Loopback and private IPv4 only, unless `GYMTRACK_LOAD_ALLOW_HOST` matches exactly. Hosted `.vercel.app` and `.supabase.co` hosts are always rejected |

Each run writes `.cache/perf/<timestamp>-<profile>/report.html`. To also stream to Grafana Cloud, copy `.env.loadtest.example` to the ignored `.env.loadtest` and use dedicated local `GRAFANA_LOCAL_OTLP_*` and `K6_PROMETHEUS_RW_*` credentials. Never reuse hosted DEV or PROD Grafana tokens, and never run load tests against hosted deployments.

## API startup and DEV pool comparison

On request only, and each command needs its own request. `node scripts/perf/measure-api-startup.mjs --runs=15` reports the time from process start to the first `/health` answer. It needs no database. Pass `--entry=apps/api/dist/main.js` for the unbundled build. Telemetry stays off, so hosted cold starts are longer; read those from the cold-start panel.

`scripts/perf/compare-dev-pool.mjs` compares database pool settings on DEV with read-only requests from three local API processes. Use it only when nobody else uses DEV. It refuses any other project, waits for the DEV host to recover before each run, and stops if that takes over 15 minutes. Only the comparison is valid, because network time differs from Vercel.

```sh
GYMTRACK_DEV_OWNER_EMAIL=<owner> GYMTRACK_DEV_STAFF_EMAIL=<staff> \
  pnpm env:run DATABASE_URL,SUPABASE_URL,SUPABASE_PUBLISHABLE_KEY,GRAFANA_TOKEN \
  node scripts/perf/compare-dev-pool.mjs \
  --setups=4:2,2:1 --runs=3 --password-file=<file> --output=<file>
```

Each setup is `max:MAX_HEAVY_READS`, and one run of one setup takes about 7 minutes. Keep one `--round-seconds` value for every setup. Use a build directory under `apps/api` without symlinks (default `apps/api/dist`).

## Browser performance captures

On request only.

```sh
GYMTRACK_PERF_JOURNEY=1 pnpm qa:journeys --project=chromium-member-permissions perf-baseline.spec.ts
GYMTRACK_PERF_JOURNEY=1 pnpm qa:journeys --project=chromium-member-permissions screen-requests.spec.ts
```

The first captures login, dashboard navigation, two concurrent gyms and member editing. The second adds statement counts to the [request budgets](../../tests/e2e/README.md#screen-request-budgets). Omit the file and add `--project=chromium-journey-mobile` for the full profiled selection.

- The profile applies synthetic 80 ms latency, 10 Mbps down and 2 Mbps up. It does not simulate server cold starts or real latency from Morocco. It is refused in CI and outside the disposable stack.
- Compare matching revisions and fixtures. Check failed, dropped and incomplete counts before request totals, and check the journey assertions for business success.
- Use the last LCP candidate per navigation. Click events are samples above 16 ms.
- Local API, database and web events are in `server-logs/*-timings.jsonl`. Join the browser request ID to the web event, then its span ID to the API parent ID. Form values and URLs are never recorded.

## Web bundle comparisons

On request only, because it compiles the app. By default, review new client
imports and `use client` boundaries in the diff instead.

Run `pnpm --filter web analyze --snapshot <name>` to save a Turbopack bundle
snapshot under `apps/web/.next/diagnostics/analyze` without starting a server.
Export it with `pnpm --filter web exec next analyze export --snapshot <name>`.
Compare the same routes and build settings across revisions. The analyzer
reports bundle composition. Measure RSC transfer and request counts separately
in the browser journey.

## Local Sonar review

[CI scans pull requests into `develop`](../ci-cd.md#sonarqube-cloud-scan) with SonarQube Cloud as an advisory
check. When asked, read the result of one open pull request with:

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

CodeRabbit can review your committed changes before you push. Run it only when the owner asks for it. Nothing waits for it.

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

This map says where to look in the code first. Running the app, a query or a
trace still needs a [request](#choose-your-verification-path).

Never print secrets when debugging. Report exact commands, SHAs, observed
outcomes, and remaining unverified surfaces in handoffs.
