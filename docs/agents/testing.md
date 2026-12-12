# Testing, validation and debugging

For what belongs in permanent CI tests (Keep Bar, Sacred Keep List, and review rules), see [docs/TESTING.md](../TESTING.md).

## Choose your verification path

Always record the exact command, environment, role/path, and outcome.

| Path | Command(s) | Prerequisites & target | What it proves | What it does **not** prove |
| --- | --- | --- | --- | --- |
| **1. Focused unit, HTTP & standards** | `node scripts/dev/checks-changed.mjs --plan`, `pnpm checks:changed` (`--test`, `--name`, `--with-lint`), `pnpm lint:standards`, `pnpm lint:web` / `typecheck:web`, `pnpm lint:api` / `typecheck:api`, `pnpm check:contract` | Pinned Node/pnpm; no hosted server/DB | Fast proof of changed logic, validators, mappers, HTTP routing, diff standards | Real PostgreSQL RLS/constraints, rendered browser UX, hosted deployment |
| **2. Disposable PostgreSQL 17 acceptance** | `pnpm test:database` or `pnpm checks:changed --test apps/api/test/<file>.integration.test.ts` | Local PostgreSQL 17 binaries (loopback-only) | Real SQL migrations, grants, constraints, and RLS under `gymtrack_runtime` | Hosted DEV/PROD state or browser integration |
| **3. Disposable browser journeys *(default local acceptance)*** | `pnpm qa:journeys` (`--record` for video), or `pnpm checks:changed --test tests/e2e/<file>.spec.ts --project <proj>` | Local web + API + disposable PG 17 + synthetic auth ([tests/e2e/README.md](../../tests/e2e/README.md)) | Rendered controls, desktop/mobile UI, focus, custom-role activation (`RBAC_CUSTOM_ROLE_ACTIONS`), persistence | Hosted Supabase Auth, Vercel routing, provider config |
| **4. Shared Supabase DEV *(currently blocked)*** | `pnpm dev:api` + `pnpm dev:web` | Verified DEV credentials in `.env`/`.env.local`; owned synthetic fixtures | Real DEV Auth & `gymtrack_runtime` once unblocked | Hosted deployment or hosted acceptance |
| **5. Hosted acceptance *(owner-controlled by default)*** | Owner verifies deployed URLs & smoke (or authorized agent under [standing authorization](../../AGENTS.md#standing-authorization)) | Live deployment | Live hosted routing, Auth callbacks, environment health | Never inferred from local runs or CI |

### Minimum useful validation by change

- **Docs-only:** link, anchor, command, and consistency checks (no full app build).
- **Pure domain logic:** focused unit tests for behavior and edge cases.
- **Web session/routing/UI:** focused web tests + lint/typecheck + disposable browser journey (`pnpm qa:journeys`, including mobile emulation for UI/input changes).
- **API HTTP contract:** focused API unit/HTTP tests + lint/typecheck + isolated PostgreSQL acceptance whenever business-table access changes.
- **Database/auth/RLS/migration:** isolated PostgreSQL acceptance with negative tenant/site/role tests + migration/catalog checks.
- **Delivery script / CI:** `pnpm test:delivery` (or targeted script tests) + exact-head CI evidence.

## Changed-test runner and focused checks

Preview with `node scripts/dev/checks-changed.mjs --plan` before installing
dependencies or running expensive checks. Routine local testing runs changed or
targeted tests; full app/repo suites (`check:web`, `check:api`, `check`) stay
in CI unless diagnosing a broader failure or explicitly requested.

```sh
node scripts/dev/checks-changed.mjs --plan
pnpm checks:changed
pnpm checks:changed --test apps/api/src/auth/supabase-jwt.spec.ts --name "case"
pnpm checks:changed --test tests/e2e/member-permissions/owner-journey.spec.ts --project chromium-member-permissions
```

- `--test` is repeatable and replaces automatic selection; `--name` filters
  cases by regex. Missing files or zero executed tests fail validation.
- The runner automatically selects coupled guard tests (`.circleci/config.yml`,
  `globals.css`, `package.json`/`pnpm-lock.yaml`, `docs/*-api*.yaml`, and
  colocated script tests). It also selects existing API `<name>.spec.ts` and
  web `<name>.test.mjs` siblings of changed source files.
- `--with-lint` runs recommended lint/typecheck, standards for code, hygiene for
  test changes, and contract checks for changed API YAML. Otherwise those
  commands are listed separately.
  `pnpm lint:standards` enforces diff comment/TODO and web CSS/overflow guards.
- Web unit tests use Node `--test` with `--import ./apps/web/test-support/server-only-hook.mjs`;
  opt-in isolated React client-component browser tests run via
  `pnpm test:web:browser` (`apps/web/test-support/*.browser.test.mjs`, not part
  of required CI); API unit/HTTP/DB tests use Vitest; browser journeys use
  Playwright via `pnpm qa:journeys` (`--reuse-build` / `--rebuild` control build
  reuse independently for API and web). For browser selections, pass
  `--ephemeral-ports` for dynamic ports and `--parallel-builds` to build both
  targets concurrently when both are stale. Feature changes can recommend
  browser selectors for review without scheduling Playwright.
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
- For isolated PostgreSQL acceptance, reuse
  `apps/api/test/support/customer-postgres-harness.ts` and
  `customer-test-fixtures.ts`. Prove both allowed and denied paths under
  `gymtrack_runtime`. Never run integration/reset commands against shared DEV
  or PROD.
- For new authenticated browser journeys, use the worker fixture in
  `tests/e2e/member-permissions/journey-fixtures.ts`.

## Database performance baseline

`pnpm perf:database` starts a disposable PostgreSQL 17 cluster with every migration, seeds a synthetic organization through superuser SQL and times the real financial read services as restricted `gymtrack_runtime`. It reports a first invocation on a fresh pool and warm p50/p95, transactions and application statements per call, then a second pass with `auto_explain` (`ANALYZE`, `BUFFERS`, parameters omitted) that separates wall time from executor time and keeps the slowest restricted-role plan. The disposable cluster uses `pg_stat_statements` with planning tracking to measure planning, execution and buffer totals directly. It never connects to hosted DEV or PROD and is not part of CI or `pnpm test:database`.

Use the same UTC `GYMTRACK_PERF_ANCHOR` for both captures, close to the test date because business windows use the database clock. Set `GYMTRACK_PERF_WARMUP_RUNS` (default 3), `GYMTRACK_PERF_CONCURRENCY` (default 8), `GYMTRACK_PERF_MEMBERS` (default 10000), `GYMTRACK_PERF_PAYMENTS` (default 100000), `GYMTRACK_PERF_WARM_RUNS` (default 15), `GYMTRACK_PERF_OUTPUT` for the JSON report, `GYMTRACK_PERF_REVISION` to label it, `GYMTRACK_PERF_PLANS=0` to skip plans and `GYMTRACK_PERF_EXTRA_SQL` to apply an experimental SQL file before `ANALYZE`. For a before/after comparison, copy `apps/api/test/performance/` and `apps/api/vitest.config.performance.ts` into a disposable worktree at the base revision and run both with identical settings. Run it alone on a shared machine; the timings are noisy under concurrent load.

## Web bundle comparisons

Run `pnpm --filter web analyze --snapshot <name>` to save a Turbopack bundle
snapshot under `apps/web/.next/diagnostics/analyze` without starting a server.
Export it with `pnpm --filter web exec next analyze export --snapshot <name>`.
Compare the same routes and build settings across revisions. The analyzer
reports bundle composition. Measure RSC transfer and request counts separately
in the browser journey.

## Local Sonar review

SonarQube Cloud is an optional local diagnostic (not a CI gate):

```sh
pnpm sonar:pr <iid>
```

Reads `SONARQUBE_CLI_TOKEN` / `SONARQUBE_CLI_ORG` (or `SONARQUBE_TOKEN` /
`SONARQUBE_ORG`, env or ignored `.config/sonar/sonarqube.env`) and fetches
MR-filtered issues for `trackgym101/trackgym101_gymsas`. Reports `UNVERIFIED`
if the MR scope or exact GitLab head SHA cannot be matched.

## Debugging quick map

| Symptom | Inspect first |
| --- | --- |
| Empty rows | Live staff/site state, `gymtrack_runtime` role, transaction-local identity |
| `401` vs `403` | JWT verification/session expiry vs live authorization |
| Stale session/logout | Identity-keyed state, context selection, late requests, cache isolation |
| Wrong environment | [environments.json](../environments.json), exact app/config SHA, runtime env source |
| Pool exhaustion | `apps/api/src/database/database.service.ts` limits, transaction lifetime |
| Migration drift | Registered checksums, live history/catalog, last receipt |
| Cache/hydration issue | Server/client boundary, per-user caching, browser evidence |

Never print secrets when debugging. Report exact commands, SHAs, observed
outcomes, and remaining unverified surfaces in handoffs.
