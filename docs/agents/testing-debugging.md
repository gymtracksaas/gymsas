# Validation and debugging

## Choose your verification path

Use this table as the single source of truth for picking local checks, browser runs and acceptance boundaries. Always record the exact command, environment, role/path and outcome.

| Path | Command(s) | Prerequisites & target | What it proves | What it does **not** prove |
|---|---|---|---|---|
| **1. Focused unit, HTTP & standards** | `node scripts/dev/checks-changed.mjs --plan`, `pnpm checks:changed` (`--test`, `--name`, `--with-lint`), `pnpm lint:standards`, `pnpm lint:web` / `typecheck:web`, `pnpm lint:api` / `typecheck:api`, `pnpm check:contract` | Pinned Node/pnpm; no hosted server or DB | Fast proof of changed logic, validators, mappers, HTTP routing and diff standards | Real PostgreSQL RLS/constraints, rendered browser UX or hosted deployment |
| **2. Disposable PostgreSQL 17 acceptance** | `pnpm test:database` or `pnpm checks:changed --test apps/api/test/<file>.integration.test.ts` | Local PostgreSQL 17 binaries; loopback-only disposable cluster | Real SQL migrations, grants, constraints and RLS under restricted `gymtrack_runtime` | Hosted DEV/PROD state or browser integration |
| **3. Disposable authenticated browser journeys *(current default local acceptance)*** | `pnpm qa:journeys` (`--record` for video), or `pnpm checks:changed --test tests/e2e/<file>.spec.ts --project <proj>` | Local web + API + disposable PG 17 + synthetic auth (`tests/e2e/README.md`) | Real rendered controls, desktop/mobile UI, keyboard/focus, custom-role activation (`RBAC_CUSTOM_ROLE_ACTIONS`) and persistence | Hosted Supabase Auth, Vercel routing or provider configuration |
| **4. Shared Supabase DEV *(currently blocked)*** | `pnpm dev:api` + `pnpm dev:web` | Verified DEV identity/credentials in `.env` / `.env.local`; owned synthetic fixtures only | Real DEV Auth and shared DEV `gymtrack_runtime` behavior once DEV identity is unblocked | Hosted deployment or hosted acceptance |
| **5. Hosted acceptance *(owner-controlled by default)*** | Owner verifies deployed preview/DEV/PROD URLs and smoke flows (or an agent executing reviewed PROD smoke under [standing authorization](../../AGENTS.md#standing-authorization)) | Provider deployment owned by release operator | Live hosted routing, Auth callbacks and deployed environment health | Never inferred from local runs or CI |

For disposable authenticated browser work, follow the [native journey quickstart](../../tests/e2e/README.md#native-windows-and-agent-quickstart). Run Owner smoke, then the changed journey; shared harness changes require desktop acceptance and UI/input changes require mobile emulation. Inspect assertions, server logs, stored rows and cleanup before classifying a failure. Current shared DEV/PROD identities remain blocked; use Path 3 for local acceptance and do not work around the block against hosted projects.

Choose checks for the changed boundary. Run the repository's actual scripts, record command and outcome, and separate local proof from hosted acceptance. Follow [agent execution](agent-execution.md) for per-machine heavy-job coordination, dependency ownership, completion handling and Windows/Linux validation evidence; these rules apply to explicitly requested subagents too.

| Change | Minimum useful validation |
|---|---|
| Docs or low-impact config description | Link/command/reference review; relevant script checks if executable contracts changed |
| Pure domain logic | Unit tests for behavior and edge cases |
| Web session/routing | Focused web tests and relevant lint/types plus a disposable local web/API/PostgreSQL journey for the changed auth/access path |
| API HTTP contract | Focused API unit/HTTP tests and relevant lint/types, including positive/negative behavior; business-table access also requires isolated real PostgreSQL acceptance, even when no SQL migration changes |
| Database/auth/RLS/migration | Isolated PostgreSQL and negative tenant/site tests; migration/catalog verification |
| Delivery script or CI | Script tests, current-head pipeline and protected-mode evidence before claiming delivery |

`pnpm check` covers web/API/delivery checks; `pnpm test:database` is separate. Mocks can check routing and response mapping but cannot establish database policy safety. CI's PostgreSQL instance is isolated, not hosted DEV/PROD proof. Use synthetic fixtures; never weaken an assertion or security grant to make a gate green. Keep a pre-existing failure distinct from a regression introduced by your diff. Add tests for a concrete bug, not a prose change that mirrors its own wording.

## Choose tests that prove behavior

- Before adding a test, name the failure it detects and inspect existing coverage. Extend the nearest behavior test when it already owns the scenario. Pure deletion of unused code or a documentation correction does not require a new test that repeats the diff.
- For a defect, reproduce it through the real changed function, action, service or HTTP boundary. Run the regression before the fix when practical and report the observed failure; if that was not done, say so. A test of a duplicate implementation or a literal object built inside the test does not prove the production mapper/validator.
- Assert observable results and side effects: exact public response keys when exposure is the concern, no write after denied/read-back failure, no repeated dispatch for unresolved action state and no success redirect/revalidation after an uncertain write. Keep authorization fresh and retain tenant/site negative cases.
- Use the existing runner and fixtures. Stub only external/framework edges needed by the selected test; mocks cannot prove RLS, transaction safety or rendered recovery. Use real isolated PostgreSQL and browser acceptance where those boundaries changed. Browser assertions must target the current accessible control and actual user journey; an absence assertion against a removed control is insufficient.
- For new authenticated browser journeys, use the automatic worker fixture in `tests/e2e/member-permissions/journey-fixtures.ts`; [the E2E guide](../../tests/e2e/README.md#disposable-authenticated-browser-journeys) owns its setup and selection commands. Keep permission/date/error matrices in the existing API integration and web action suites. Give each test independent data, use accessible record-scoped locators, and report stages with `test.step()` and assertion messages. Observe database values before and after preservation checks; use a separate request context for token-only API proof. Test native and server form validation deliberately; browser routing cannot intercept outbound Next Server Action calls to the API.
- Source/configuration checks may enforce an explicit architectural or delivery contract, but do not substitute them for service behavior, compiler rejection or a running browser. Do not add sleeps, weaken assertions or broadly suppress failures to obtain a pass. Record meaningful skips and missing evidence.

## Changed-test runner

Inspect `node scripts/dev/checks-changed.mjs --plan` before installing dependencies or launching expensive validation. Routine agent testing runs the added or modified tests for the task. Full application/repository suites remain in CI. The runner selects files, not individual added assertions; use `--name` to run only the new case in an existing file. It never discovers callers or silently expands into another suite. Select an existing regression explicitly when fixing code without adding a test.

Run from the repository root on native Windows PowerShell 5.1/7 or Linux:

```text
node scripts/dev/checks-changed.mjs --plan
node scripts/dev/checks-changed.mjs --plan --json --base origin/develop
pnpm checks:changed
pnpm checks:changed --test scripts/dev/checks-changed.test.mjs
pnpm checks:changed --test apps/api/src/auth/supabase-jwt.spec.ts --name "new regression"
pnpm checks:changed --test tests/e2e/member-permissions/owner-journey.spec.ts --project chromium-member-permissions --name "new journey"
```

`--test` is repeatable and replaces automatic selection. Paths are literal repository-relative file paths; quote paths and names with spaces. `--name` is a runner regex, so use an anchored unique title when selecting one case. Node/Vitest/Playwright files use their existing runner/configuration. Vitest uses exact include patterns through a small adapter rather than its substring file filters; unrequested files in a result report fail validation. Missing or unsupported explicit files fail. Missing Git baselines fail with no fallback to a full suite; fetch the base or pass a valid `--base`. Git merge-base comparison includes branch commits, staged/unstaged edits and untracked files. Index and working-tree changes are collected separately, even when their edits cancel. Tests execute current working-tree contents; a pass does not prove a different staged snapshot. Renames select the current destination; deleted tests are reported without execution. A zero-file plan is informational. Execution reports when no checks ran.

The runner selects modified test files, plus coupled guard tests for `.circleci/config.yml`, `scripts/delivery/policy-installation.manifest.json`, `apps/web/src/app/globals.css`, root/workspace manifests (`package.json`, `apps/*/package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` → `scripts/delivery/policy-installation.test.mjs`), and affected script tests (colocated `scripts/**/<name>.test.mjs` and documented companion tests such as `scripts/qa/*`, `scripts/delivery/*`, `scripts/db/*`, `scripts/ci/*`, and `docs/*-api*.yaml` → `scripts/ci/openapi-validation.test.mjs`) instead of running the full `pnpm test:delivery` suite on a single-script edit.

The plan lists what an execution would do and executes no checks itself. Lint and typechecks appear as SEPARATE by default and become RUN with `--with-lint`. Changes to root or workspace `package.json`, `pnpm-lock.yaml` or `pnpm-workspace.yaml` make `pnpm install --frozen-lockfile --lockfile-only` an automatic preflight, including with explicit `--test`. Inspect the current plan again after edits.

| Plan outcome | Agent action |
|---|---|
| RUN | The runner schedules this check for execution. |
| SEPARATE | Run the listed command separately or add `--with-lint`. |
| CONDITIONAL | The runner builds only if it cannot verify reusable production outputs. |
| REQUIRED | The selected check has prerequisites to satisfy before execution. |
| SKIP | Avoid that command for the stated reason. Dependency SKIP means no routine install, not proof of installed state. |
| REVIEW | Inspect the affected caller/contract and select focused proof or report the concrete missing evidence. Never silently expand to full suites. |

The dependency-free Node planning command works before installation. `verifyDepsBeforeRun: error` prevents ordinary pnpm scripts from silently installing. Execution needing application dependencies uses pinned pnpm's dependency preflight; a missing/stale installation blocks with an explicit recovery command. Install with `pnpm install --frozen-lockfile` only when the diagnostic requires it, under the host's coordination rules. A new task or commit is not an installation trigger. No successful-test cache or install receipts are added.

Web tests retain the server-only preload. API units and in-process HTTP tests retain their separate Vitest configurations. Database integration tests go through `test-isolated.sh` with the selected file and case filter; that explicit selection excludes the separate customer database suite. The unchanged no-argument database command still runs its full acceptance set in CI. Do not run integration files directly against DEV or PROD. Native Windows requires the existing Git Bash/PostgreSQL capabilities for this Bash harness; report missing capabilities and obtain Linux CI evidence rather than substitute a hosted database.

Playwright selections use the disposable native journey harness, including its target checks, configuration, cleanup and result validation. Playwright lists the selected project, files and cases before any builds or PostgreSQL startup. Every explicitly selected file must appear in that list. Select a project that includes the file in `playwright.config.ts`; a new spec must be registered there when needed. The default is `chromium-member-permissions`. Use a mobile project explicitly when required. Compatible browser files share one journey invocation, so build preparation happens once for the selection. Different worker fixtures can still require separate sequential harness startups. The harness automatically reuses outputs only when build inputs, build environment, toolchain, checkout and compiled-output/dependency fingerprints match. Missing or stale receipts trigger serial API and web builds, starting with the API. `--reuse-build` is strict and fails instead of rebuilding; `--rebuild` forces a build. These flags are mutually exclusive. Unrelated documentation commits, API files excluded by the production build config (including unit specs), and Next development output under `.next/dev` do not invalidate reuse. Other application inputs are conservatively included. Ignored root/app environment files are hashed locally without recording their values. A failed build or inputs changing during a build cannot produce a reusable receipt. Ordinary unit, HTTP and script tests use source. The server-boundary test builds its own Next fixtures and appears as a fixture build in the plan, independent of journey reuse. Never reuse installed dependencies or builds across Windows and Linux.

Files with the same runner/configuration share one invocation. Node and Vitest file concurrency is disabled; Playwright retains its existing single worker. Each selected file must contain a passing case, including when a case filter is supplied. Narrow both `--test` and `--name` when a new case exists in only one file. Runner invocations execute sequentially and stop after the first failed invocation. A runner may finish its remaining selected files before returning failure. Each invocation prints its selected command, duration and exit status. `--timeout-ms` bounds each command, including dependency preflight, and defaults to ten minutes. Timeout returns 124; interruption returns 130/143. The runner force-stops its owned process group on Linux or process tree on Windows. Forced termination can interrupt harness cleanup; inspect its lifecycle artifacts and owned disposable resources after cancellation. The runner does not coordinate other worktrees. On the shared Linux VM wrap the outer runner once with the established `heavy` command; do not nest wrappers. Windows uses native Node/pnpm entrypoints without constructing shell command strings. Complete private stdout/stderr logs are under `.cache/focused-checks/run-*`; retain them locally and inspect for sensitive output before sharing.

No tests passed, all-skipped Node selections and unmatched Node/Vitest case filters fail. A successful selection is focused evidence only. Source-only, contract, auth/RLS, browser and dependency changes can require separate lint/types, compilation or security acceptance under the matrix above. Record that evidence or the concrete gap. The runner never claims those requirements were satisfied by a small test selection, and it never weakens full required CI or exact-revision review.

## Focused checks

1. Use the pinned Node and pnpm versions and run `node scripts/dev/checks-changed.mjs --plan`. Check any manifest preflight and review the selected files.
2. Run the needed focused checks. Run `pnpm lint:standards` with a resolvable Git base. It checks working-tree changes and untracked files, and scans the full web CSS/overflow guard on web changes, in CI, or with `--full`.
3. For the isolated database shell runner, make PostgreSQL 17's `initdb` and `pg_ctl` available together. Use `GYMTRACK_TEST_PG_BIN` for an explicit directory, or use PATH or a standard PostgreSQL 17 install location. On Windows, use native Git Bash from a system install, a per-user install or a Git installation on PATH.
4. For a browser journey, check the project and case filters in the plan and have Chromium, PostgreSQL 17 and the documented local ports available. Set `GYMTRACK_TEST_PG_BIN` when PostgreSQL is outside the journey harness's default directory.

Run these from the repository root while iterating; replace the example file with an existing file in the changed feature. Use the declared toolchain. These commands select existing runners/configs; they do not install a new test framework.

Focused local testing is the default both during editing and before handoff. Do not run full app/repository test suites or the `check:web`, `check:api` and `check` aggregate pipelines locally by default. Broaden checks when diagnosing a failure, when a shared dependency/configuration/infrastructure change affects more boundaries, or when explicitly requested; record the reason and run only as broadly as needed. Relevant app-level typechecks or a build needed to verify compilation/browser behavior are still valid local checks; they do not require also running the full test suite.

| Boundary | Example |
|---|---|
| Web transport unit behavior | `node --experimental-strip-types --import ./apps/web/test-support/server-only-hook.mjs --test apps/web/src/lib/api/server-api.test.mjs` |
| API JWT unit behavior | `pnpm --filter api exec vitest run src/auth/supabase-jwt.spec.ts` |
| API in-process HTTP | `pnpm --filter api exec vitest run --config vitest.config.e2e.ts test/app.e2e-spec.ts` |

Check the actual filename before running a targeted command; an empty test selection is not a pass. The web runner is Node `--test`, API units/HTTP use Vitest, and isolated database tests use a third Vitest config behind the guarded `pnpm test:database` harness. Do not run an integration-test file against shared DEV or use mocks as its replacement.

Focused web tests that reach the server transport need the same `server-only-hook.mjs` preload as the web package's test command. Keep this exact-specifier test hook out of production resolution. When changing the server/client boundary, run `node --experimental-strip-types --test apps/web/test-support/server-boundary.test.mjs` under the applicable heavy-command policy. It drives the installed Next compiler and is explicit-only: the normal `src/**/*.test.mjs` selection does not include it. Do not report it as executed by ordinary web CI.

Focused commands select the files you name; they do not discover every caller of a shared helper. Include relevant caller tests when shared behavior changes. Run affected typechecking/linting additionally when needed. New and untracked files are included by the filesystem globs; a rename requires updating the command path as well as imports. Configuration changes can invalidate cached results. A missing Git baseline does not block focused tests, but it does block migration-history and delivery checks. Do not assume Vitest `--changed` or related-file selection covers filesystem, external-service, generated-output or other dependencies outside its import graph; select those files explicitly.

The full Node suite scripts (`test:web` and `test:delivery`) run a preflight that rejects a combined selection containing zero matching regular files. It also fails if a matched path cannot be inspected or disappears during preflight. It does not guarantee that every individual glob matches, does not count assertions or prove coverage, and a matching file with no test definitions can still pass Node. Intentional skips remain allowed. Focused selections may legitimately be empty, so confirm the selection instead of treating zero executed tests as a pass. For reference, Node `--test` exits 0 with no files while Vitest exits 1; the preflight guards only the Node suite scripts, not arbitrary focused selections.

Before handoff, review the final diff and select tests for the changed behavior, callers and shared helpers; rerun affected checks when integration changes their inputs. Record the selection and any untested surface. If subagents were explicitly requested, the parent owns this final local verification and reconciles worker evidence without automatically repeating full suites. Add regression coverage for observable behavior; avoid tests that merely search source text for your own implementation unless an existing architectural contract specifically requires that proof. For async behavior await the observable event/result rather than adding arbitrary sleeps. Full required CI must succeed on the exact final candidate before merge.

Run changed critical browser journeys through the active path in [Choose your verification path](#choose-your-verification-path) (disposable `pnpm qa:journeys` by default while shared DEV auth is blocked). The active CircleCI configuration declares one bounded Member browser job, `member-browser-validation`, on feature branches and `main`: it installs the pinned Chromium and PostgreSQL 17 prerequisites, runs `lint:e2e` and `typecheck:e2e`, then runs `tests/e2e/member-permissions/run.sh`. On `develop`, Blacksmith runs the default Member project on four isolated machines. The Actions gate compares their receipts with the discovered inventory. Desktop/mobile authentication and API authorization have a [focused smoke invocation and coordinated CI rollout](../ci/e2e-verification-handoff.md#proposed-workflow-and-verification). A green validation workflow does not replace local journey acceptance or certify all browser behavior. Missing required local acceptance remains an explicit gap, not a pass.

Run `pnpm lint:web` for the diff standards check and Oxlint. The lint parity fixtures run under `pnpm test:delivery`.

## Command ownership and interpretation

Root scripts in `package.json` are the command source of truth. There is no root `test`, `build` or `lint` script: choose the web/API script or workspace filter, not a guessed command. `pnpm lint:standards` runs `scripts/dev/check-diff-standards.mjs` to enforce diff comment/TODO and web CSS/overflow guards. `pnpm test:delivery` tests scripts and safety contracts; it does not deploy anything. `pnpm check:contract` applies base OpenAPI structural/conformance checks to all three tracked specs (customer domain, payment periods and demo requests) and keeps the frozen customer-domain assertions; it is not a full OpenAPI conformance scanner. `pnpm db:plan:dev` previews pending DEV SQL under the migration procedure without executing it; `pnpm db:apply:dev` is a guarded hosted DEV write requiring interactive `APPLY DEV` confirmation, never a test or setup shortcut.

When changing a script, update its owning command reference and CI callers together, use the existing pinned toolchain, and document prerequisites/target. Follow the [OS/shell rules](agent-execution.md#match-the-os-and-shell) on native Windows or Linux; report a platform-specific capability gap without weakening required acceptance. Do not add a convenience alias unless it removes a repeated real workflow problem; avoid a second orchestration layer around existing scripts.

## Command matrix

| Command | Needs a server/database? | Data target and use |
|---|---|---|
| `pnpm lint:standards` | No | Checks changed diff lines for explanatory comments/TODOs and checks web CSS/overflow guards. |
| `pnpm test:web:browser` | Local Chromium (no server/DB/Next build) | Opt-in isolated React client-component browser tests (`apps/web/test-support/*.browser.test.mjs`) using a disposable `await using` mount helper; not part of required CI. |
| `pnpm qa:journeys` | Disposable local PostgreSQL 17 + Chromium | Default local authenticated browser acceptance (local web + API + disposable PG + synthetic auth); `--record` captures video. |
| `pnpm qa:prove` | Disposable local PostgreSQL 17 + Chromium | Base-vs-head regression proof. Supply the [required arguments](../../tests/e2e/README.md#prove-an-application-regression), including `--base`, `--assertion-step`, `--expected-error` and a test spec with an exact grep. |
| `pnpm check:web`, `pnpm check:api`, `pnpm check` | No hosted server; unit/HTTP tests use mocks or in-process app setup. `pnpm check` also includes delivery/script tests. | Full pipelines used by CI; available for justified local diagnosis, not routine local handoff prerequisites. |
| `pnpm test:e2e:api` | No database server; the `*.e2e-spec.ts` Vitest config runs the API HTTP test harness. | Local process only; not deployed or hosted acceptance. |
| `pnpm test:database` | Disposable local PostgreSQL 17 binaries; starts loopback-only clusters. Optional developer capability, required in CI. | Isolated schema/security acceptance only. Never point its socket/credentials at DEV or PROD. |
| `pnpm test:delivery` | No server required; some optional database tests self-skip unless the isolated harness explicitly enables them. | Script, workflow, safety and doctor regressions; skipped DB tests are not database acceptance. |
| `pnpm dev:api` + `pnpm dev:web` | Network access to shared Supabase DEV Auth/PostgreSQL (**currently blocked**; see path table above). | Only when shared DEV identity is unblocked; uses restricted `gymtrack_runtime` and owned synthetic fixtures. |
| `node scripts/ci/collect-timings.mjs` | CircleCI API access via `CIRCLE_TOKEN` (env or primary-checkout `.env.dev`) and `--project-slug` / `CIRCLE_PROJECT_SLUG`. | Collects CircleCI workflow/job duration, queue wait, cache, step (`--include-steps`) and Insights metrics with strict SHA attribution and secret redaction. See `scripts/ci/collect-timings.mjs` and [CI/shipping](git-ci-shipping.md). |

Shared DEV tests must use fixtures owned by the tester, record their IDs, assert the fixture exists before a transition, and clean up only those owned rows. Include positive and foreign-tenant/site denial cases; for preservation assertions capture actual pre-change values and compare them after the operation. Never run shared reset, truncate or fixture-repurposing paths against DEV.

See [CI and shipping](git-ci-shipping.md) for the CircleCI workflow, resource classes, cache, and evidence rules.
For Sonar review, run `pnpm sonar:pr <iid>` locally, inspect MR issues and address relevant findings. After fixes, verify fresh analysis when available; report unavailable, stale or unverified scope honestly. Sonar is not a CI gate. Application/database CI and independent current-head approval remain required. See [local Sonar review](sonar-review.md).

Reproduce with the exact branch/commit, selected environment, request ID, relevant role and minimal safe inputs. Form one hypothesis, inspect the nearest boundary, change the root cause, rerun the smallest relevant check, then broaden only if evidence requires it. Report what remains unverified.

## Manual branch testing on shared DEV (currently blocked)

The following procedure is inactive while Gymtrack DEV identity and credentials remain unverified. Use the disposable journey runner for current local acceptance; do not infer permission to use a hosted project from this historical procedure.

- Run the branch API and web with the approved DEV runtime env files. Agents may use the approved DEV env file without repeating credential requests; load it as data and never print or commit secrets.
- Use `gymtrack_runtime` through `DATABASE_URL`; never `MIGRATION_DATABASE_URL`.
- Use owned synthetic fixtures; coordinate cleanup.
- Verify `GET /health/database` readiness and the changed HTTP behavior.
- Check roles, selected organization, site scope, revocation and lifecycle.
- Report local HTTP/browser evidence as local acceptance. Do not test hosted endpoints or infer hosted acceptance from CI, a deployment request or local results.

## Isolated acceptance

- Reuse `apps/api/test/support/customer-postgres-harness.ts` and `customer-test-fixtures.ts`.
- Prove both allowed and denied access under the restricted runtime role.
- Preservation tests create independent fixtures, assert rows exist, capture concrete values, perform an actual transition and recheck values.
- Missing local PostgreSQL tools means that capability is unavailable. It does not authorize test-isolated/reset scripts against shared DEV.
- CI isolated proof and local DEV acceptance are separate from hosted acceptance. The owner controls hosted acceptance by default. Agents may execute reviewed PROD checks only under [standing authorization](../../AGENTS.md#standing-authorization) for an explicitly authorized production release.

## Evidence

- Command or endpoint, candidate SHA, environment, role or scenario.
- Expected result and actual result.
- Remaining limitation or unverified claim.
- Why the selected local tests cover the changed boundary, any deliberately omitted full local suites, and the final-SHA CI status/links. A full local suite omitted by this policy is not a failed test; missing required CI or journey/security acceptance still blocks readiness.

| Symptom | Inspect first |
|---|---|
| Empty rows | Live staff/site state, runtime role and transaction-local identity; compare direct policy tests |
| `401` versus `403` | JWT verification/session expiry versus live authorization |
| Stale session/logout | identity-keyed state, context selection, late requests and cache isolation |
| Wrong environment | target registry, exact app/config SHA, credential owner and runtime env source |
| Pool exhaustion | connection limits, transaction lifetime and hosting mode |
| Migration drift | registered checksum, live history, catalog and last successful delivery step |
| Provider or hosted failure | The owner investigates provider settings, runtime logs and hosted readiness by default. For reviewed PROD steps in an explicitly authorized production release, follow [standing authorization](../../AGENTS.md#standing-authorization). |
| Cache/hydration issue | server/client data boundary, per-user caching and browser evidence |
| Platform-specific script failure | supported shell/Node path and CI image; avoid assuming Windows/Linux parity |

Never print secrets to debug. Provider deployments and hosted acceptance are owner-controlled by default. Follow the [production release authority](../../AGENTS.md#standing-authorization) for any reviewed PROD step. See [CI/shipping](git-ci-shipping.md).
