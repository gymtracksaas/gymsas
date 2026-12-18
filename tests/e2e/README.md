# Existing-behavior browser regression

Run the anonymous routing/authentication and API guard specs on the owned
disposable stack with the existing runner:

```sh
pnpm qa:journeys --project=chromium-desktop --project=chromium-mobile --project=api authentication.spec.ts authorization.spec.ts
```

In isolated mode these two specs reuse the journey worker fixture for startup
and cleanup. Other modes keep their existing managed-server setup. This command
selects both complete spec files: 16 desktop cases, 16 mobile-emulation cases and
31 API cases, including the 12 added routes on each browser project and 17 added
API checks. It does not select the other general-smoke or authenticated journey
specs. The required GitHub Actions Member project remains a separate selection and
does not execute these anonymous cases. Recording stays off for this command;
raw diagnostics remain local. Only external provider error responses are
simulated in the two recovery tests; the application routes and API are real.

This suite exercises existing application behavior. For disposable full-stack
execution and recordings, start with the [native journey quickstart](#native-windows-and-agent-quickstart).
The full GitHub validation profile runs focused anonymous-access smoke on Member shard 3 (shard 2 in two-shard mode), and `scripts/qa/run-journeys.mjs` partitions Member spec files across shards by duration weight (offsetting the smoke/lint shard) while keeping exact `expected-ids.json` union parity. Protected `main` uses the CircleCI workflow described in [CI/CD](../../docs/ci-cd.md).

## Service-free preparation

Run from the repository root with the Node and pnpm versions declared in
`package.json`, in this order:

1. Inspect the candidate SHA and clean/owned checkout; preserve unrelated edits.
2. Run `pnpm install --frozen-lockfile` only when dependencies are missing/stale.
3. Prepare ignored `.env.qa` from `.env.qa.example`; never source `.env.dev` or
   pass it to a runtime. `.env.qa` is parsed as data by the existing environment
   helper; process variables take precedence. It configures tests, not app builds.
4. Supply the three build-time public variables below, then run `pnpm build:api`
   followed by `pnpm build:web`. Finish both before any server startup. Anonymous
   preparation can use a synthetic HTTPS Supabase origin and public placeholder
   key, with `NEXT_PUBLIC_API_URL=http://127.0.0.1:3101`; these are not Auth proof.
   Dedicated-account builds must use the approved dedicated public provider/key.
5. Run `pnpm qa:preflight` (anonymous/local) or `pnpm qa:preflight --accounts`
   (dedicated fixture configuration). Both are read-only, service-free checks:
   no browser launch, network probe, database, install or fixture creation.
   They report pinned toolchain, installed runner/browser executable, build-file
   presence and configuration by safe names. The pnpm probe resolves absolute
   `PATH` entries only, so a relative entry cannot substitute a
   working-directory executable. Exit 1 means missing/invalid
   prerequisites; exit 2 means invalid arguments. Exit 0 means preparation only.
6. Run `pnpm typecheck:e2e` and `pnpm lint:e2e`.

On the Linux `openclaw` VM use `/home/ubuntu/.local/bin/heavy` for each finite
install/build/type/lint check, serialized; never put servers in that slot.
Preflight reads current exported build variables but cannot prove what was
inlined in an existing bundle. Build files may be stale: record the built SHA
and configuration source and rebuild after candidate/public-config changes.
A browser executable's presence does not prove OS-library/runtime usability.
No preparation result establishes fixture state, Auth reachability or acceptance.

## Prerequisites and commands

Use the root Node/pnpm versions. On first setup or when dependency state requires
it, run `pnpm install --frozen-lockfile`; install the matching browser when absent
with `pnpm exec playwright install chromium` (Linux CI: `--with-deps chromium`).
Follow [agent execution](../../docs/agents/workflow.md) for opt-in
delegation, per-machine heavy-job coordination and Windows/Linux shell handling.
Do not reinstall dependencies or browsers before every run.
Build the actual candidate with `pnpm build:web` and `pnpm build:api` **before**
starting servers; building Nest deletes its output and must not overlap startup.

Copy [the empty example](../../.env.qa.example) to ignored `.env.qa` or supply
process variables. Existing app env files supply runtime configuration; no QA
service-role/migration key is needed or accepted. The public and dedicated-account
projects do not create users, organizations or sites or mutate shared business
data. The disposable authenticated projects below arrange their own local data.

`pnpm build:web` must run with `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `NEXT_PUBLIC_API_URL` set. Next.js
inlines `NEXT_PUBLIC_*` into the browser bundle **at build time**; exporting them
only to the later server process is not enough. With the URL or key missing at
build time the login form throws before any provider request, and the four
simulated provider-error cases fail with `intercepted === 0` even though the
generic "Sign-in failed" text still renders. The inactive GitLab QA configuration sets
placeholder values before `pnpm build:web`; local runs must do the same.

- `pnpm typecheck:e2e` checks the QA TypeScript configuration.
- `pnpm lint:e2e` reuses the API's installed Oxlint for QA source.
- `pnpm test:e2e:smoke` runs public desktop/mobile Chromium and anonymous API tests.
- `pnpm test:e2e` also inventories account cases, marking them skipped/BLOCKED when
  dedicated fixture configuration is absent. A green exit with skipped account
  tests **does not** certify account-based behavior.
- `pnpm test:e2e:accounts` is the account acceptance gate: missing prerequisites
  fail preflight with variable names only; no green skipped acceptance.
- API real-PostgreSQL tests, including `qa72-lifecycle.integration.test.ts`, run
  through the existing `pnpm test:database` isolated harness. Do not direct them at
  DEV/PROD. Windows `pg_ctl` requires execution outside the restricted sandbox;
  the full Unix-socket launcher may still be unavailable. See the QA report for
  the exact subset actually executed.

`E2E_START_SERVERS=1` asks Playwright to start local servers on default ports
3100/3101 and refuses reuse of an unknown process. The preparation command requires this owned managed mode and IPv4 loopback
origins. Never attach to an unknown listener or kill it to free a port. Existing
controlled servers (`E2E_START_SERVERS=0`) are an explicit operational alternative,
not certified by this preparation check: record their candidate SHA, configuration
source and owned PIDs before a separately authorized run. On Windows, if managed child-process
shutdown is blocked, launch the two candidate servers separately, record their
PIDs and run against them; stop only those recorded processes afterward.

Example commands for independently managed local servers (two terminals):

```sh
# API: supply approved runtime env separately and PORT=3101.
node --env-file-if-exists=apps/api/.env apps/api/dist/main.js
# Web:
node apps/web/node_modules/next/dist/bin/next start apps/web --hostname 127.0.0.1 --port 3100
```

`E2E_ENVIRONMENT` accepts local/isolated (loopback origins only) or explicitly
designated dedicated qa. Account tests require `E2E_ENVIRONMENT=qa`,
`E2E_ALLOW_FIXTURE_AUTH=1`, a public Supabase project/key, five isolated personas
(active Owner, Manager, Admin, provisioning Owner, suspended Owner), their
active Owner/Manager site scope,
organization IDs and a different foreign organization the active Owner cannot
access. No real-user accounts, production target, password reset, approval,
invitation consumption or account creation is automated by this suite. Read-only
role scenarios require deterministic pre-provisioned fixtures. Logout affects
only the dedicated QA account session. Do not run another suite using those same
accounts concurrently.

The API tests use actual Nest routes and check unauthenticated guards independently
of UI controls. The two provider-error cases intercept only failed token requests
(400 and 429); they never simulate successful login and never exhaust provider
quotas. Real Auth acceptance requires the account gate. Authentication tokens
normally exist in Supabase session cookies; their presence is not itself a leak
or proof of business authorization.

## Evidence and privacy

Default reports: `playwright-report/index.html`, `test-results/junit.xml` and
`test-results/results.json`, all ignored. Set `E2E_ARTIFACT_ROOT` to a unique ignored
directory when another run may be active. Retries are zero. No arbitrary sleeps,
saved storage state, traces, screenshots, video or HAR captures are enabled.

Playwright may still produce a DOM error context on failure, including password
input values. Do not publish raw reports merely because screenshots are disabled.
`node --experimental-strip-types tests/e2e/check-artifacts.ts` checks a successful
report for configured secrets/fixture emails, JWTs, secret keys and unreviewed media.
It refuses failed-run artifacts because compressed HTML contexts cannot be
certified by plaintext scanning. Successful HTML metadata archives are additionally
checked in memory using Python 3's standard ZIP library. Account action metadata
can itself contain filled values: publication is blocked if they are detected,
even when the tests pass. Keep those artifacts local for separate privacy
review/redaction. This is a bounded publication check, not a general PII detector.
`--publish` copies only verified report directories to a fresh ignored `qa-publish/`
directory; an existing publication directory is rejected to prevent stale evidence.

The [GitLab QA configuration](../../.gitlab/ci/playwright-qa.yml) is deliberately
standalone and **inactive**. Root `.gitlab-ci.yml` disables native runners;
GitHub Actions + managed runners remains the active application/database gate. CI-owner approval of the
dedicated configuration invocation/runner is required before using this job.
No project settings or pipeline activation are changed here. The template:

- uses pinned Node/pnpm and Chromium dependencies;
- runs anonymous smoke against local real app processes without hosted DB/Auth;
- restricts account mode to a protected ref and dedicated fixture variables;
- returns nonzero on test or fixture-preflight failure;
- publishes only privacy-checked reports, with JUnit and HTML, for seven days;
- never uploads raw traces/screenshots or weakens existing gates.

Hosted execution/publication remains BLOCKED until CI invocation, protected variables,
approved QA origins/personas, network access and exact deployed revisions exist.
Do not enable this template by replacing GitHub Actions + managed runners or dropping its required jobs.

Configuration/reporting choices follow the official
[Playwright configuration](https://playwright.dev/docs/test-configuration),
[web server](https://playwright.dev/docs/test-webserver),
[reporter](https://playwright.dev/docs/test-reporters) and
[CI](https://playwright.dev/docs/ci) references. The installed Playwright version,
not an online example, owns available options.

## Disposable authenticated browser journeys

Browser tests cover user journeys, rendered controls, session changes, navigation
and recovery. Keep permission combinations, date boundaries and transport fault
matrices in the existing API integration and web action suites.

Use worker-scoped Playwright fixtures for owned stacks and independent browser
contexts for identities. Give each test unique mutable data and restore fixture
changes in `finally` blocks. Fixed loopback ports require serial workers. Keep an
API outage in a separately owned stack so later tests do not depend on ordering.

Use `test.step()` and custom assertion messages so failures are readable with
media disabled. Prefer accessible names and record-scoped locators. Wait for
observable readiness; do not add sleeps, forced clicks, skipped cases or
conditional assertions. Exercise native form validation separately from server
validation. Browser routes cannot intercept outbound Next.js-to-API requests.
Use `request.newContext()` for independent token-only API checks, and assert the
response error code when a status has multiple meanings. Database preservation
claims need an observed before/after value from the disposable database.

`member-permissions/` is the canonical harness for new authenticated journeys:
Owner plan/member/membership creation, membership edits, live session and scope
changes, validation, application approval/onboarding, and role/staff lifecycle.
It also covers logout/history/re-entry, narrow-dialog keyboard interaction,
member search/filter pagination, Owner plan edits and deactivation, computed
upcoming/expired membership presentation, and recovery from a stale plan choice.
It also retains the Member and Plan permission regressions. It needs no hosted
credential, shared DEV database or service-role key: it starts its own disposable PostgreSQL cluster, the
built API and the built web application on loopback, and drives the real
browser against the real sign-in form.

`frontend-screens.spec.ts` is the route-level rendering smoke for this frontend
refactor. It seeds one synthetic member, plan and membership, walks every staff
page (list, create, detail and edit), signs in as the Platform Admin for the
administration pages, checks the public screens, and repeats the narrow-viewport
navigation dialog, Escape/focus return and theme persistence. It asserts one
`h1`, a `main` landmark and no application-error surface per route; it does not
replace the journey specs that prove mutations, permissions or recovery. The
project match in `playwright.config.ts` includes it in both
`chromium-member-permissions` and `chromium-journey-mobile`.

`screen-requests.spec.ts` enforces per-screen API request budgets, covering
selected-workspace reads, filter paging, a single-`PATCH` member edit and
direct login without `/start` (one overview, no context or count read, the
verified organization in the address and every final section rendered). It also runs the staged login, idle, tab-return,
sidebar, registration and logout budgets from `request-budget.ts`. See
[runtime monitoring](../../docs/observability/runtime-monitoring.md#screen-request-budgets-and-hosting-comparisons).
`chromium-journey-mobile` also runs `screen-requests`, `cash-checkout`,
`roles-staff` and `member-list` at the Pixel 7 viewport. Specs that click the
desktop sidebar stay desktop-only.

```sh
bash tests/e2e/member-permissions/run.sh
```

The runner builds the API and the web application against the local origins
the harness serves (`NEXT_PUBLIC_*` values are inlined into the browser
bundle at build time, so the build and the harness must agree), then runs the
`chromium-member-permissions` Playwright project. GitHub Actions + managed runners run this project in
four shards (`member-browser-validation`), which is required by `validation-gate` in the
full validation workflow. Hosted acceptance is separate.

### Native Windows and agent quickstart

Use native PowerShell with Node **24.18.0**, pnpm **11.15.0** and PostgreSQL 17
(`initdb.exe`, `pg_ctl.exe`, `psql.exe`). Set `GYMTRACK_TEST_PG_BIN` for a portable
installation; the Windows default is `C:\Program Files\PostgreSQL\17\bin`.
WSL is not a supported execution route and must not be invoked. Docker, hosted
credentials and a shared DEV workaround are not needed. Ports
5599/5600/5601 must be free; never stop an unknown listener. Install dependencies
with `pnpm install --frozen-lockfile` and Chromium with
`pnpm exec playwright install chromium` before running.

Next.js page-data collection and static generation use two build workers on
every platform. This bounds process fan-out on small CI containers whose host
CPU count can exceed their allocated resources. A build termination is setup
failure, never evidence that a browser journey passed.

Login controls remain disabled until client hydration completes so credentials
entered during JavaScript loading cannot be cleared by React initialization.
The authenticated interaction regression holds real application scripts,
asserts disabled controls, then releases them and signs into the real application
using the local Auth fixture.

The canonical cross-platform entrypoint builds both production apps with the
synthetic origins, sets isolated mode, checks tool versions and writes evidence:

```powershell
pnpm qa:journeys --record owner-journey.spec.ts
pnpm qa:journeys --record authenticated-interactions.spec.ts
pnpm qa:journeys --record
pnpm qa:journeys --record --project=chromium-journey-mobile
```

Check `$LASTEXITCODE` after each PowerShell command; stop and diagnose failures.
Run Owner first, then the changed journey. Shared harness/config changes require
the full desktop selection. UI/input changes also require the existing mobile
selection (Chromium emulation, not native mobile or Safari). Each invocation gets
a unique `.cache/journeys/<timestamp>` directory; `--output <new-directory>`
selects another. Compatible explicitly selected files can share one invocation.
Build preparation verifies API and web receipts independently. App source changes
rebuild the affected target. Shared build inputs can invalidate both, while ordinary
doc and standalone test edits preserve reuse. Both receipts include build environment,
checkout, Node/pnpm version, platform and architecture. Only web also includes its
app-root Next.js dotenv inputs. A dotenv symlink must resolve to a regular file inside
the checkout. `--reuse-build` requires both receipts to match and `--rebuild` forces
both app builds.
These flags are mutually exclusive. Compiled API/web output and pnpm installation
metadata must match the receipt, and inputs must stay unchanged during preparation.
Runtime web caches (`cache` and `server/route-cache`), trace and diagnostic files
are excluded from output fingerprints.
Dependencies must come from the frozen install. After manually modifying installed
package files, reinstall with the frozen lockfile and run with `--rebuild`;
the guard fingerprints pnpm's installation records rather than every package file.
Application/schema additions must be
tracked so the provenance digest includes them. The Bash CI entrypoint delegates
to this same Node runner. Keep one suite at a time while fixed ports are used.

Run `pnpm run doctor` and `node scripts/dev/checks-changed.mjs --plan` to check
readiness and selection. `pnpm qa:preflight` serves the legacy
`E2E_START_SERVERS=1` flow. When selecting a spec via `pnpm checks:changed
--test <spec> --project <project>`, add `--ephemeral-ports` or `--parallel-builds`
to forward either option to the journey runner. See the
[verify skill](../../.agents/skills/verify/SKILL.md).

The native journey command does not invoke Bash or WSL. The wider `pnpm check`
also runs legacy delivery/database shell-fixture tests and GNU `timeout` checks.
Those are not a verified native Windows path: do not let the Windows Bash alias
launch WSL. Report that delivery-check gap separately from
the web/API checks and native browser results; do not count it as a pass.

### Recordings and diagnosis

`--record` is opt-in for disposable synthetic journeys. Default pages and separate
identity contexts record **per-page WebM videos**, including passing tests. Failed
managed contexts retain trace and screenshot evidence. Separate identity contexts
record video; their manual contexts do not automatically collect Playwright traces.
No uninterrupted suite movie is produced. Open `recordings.md` in the run directory
for video paths, or the Playwright HTML report for managed-context attachments.
Retain raw local evidence for seven days after triage. For an unresolved failure,
retain the exact run until resolution, then apply the seven-day window. Removal
is manual and limited to that owned run directory after confirming its processes
have stopped. Never remove another task's runs. This is a retention rule, not an
automatic purge or a promise of durable storage. Keep durable sanitized numeric
receipts and acceptance gaps in the MR. Raw video sharing requires explicit review
of every shared recording for synthetic credentials, mail content and session data;
media remains excluded from CI publication even after local review.
Use `pnpm exec playwright show-trace <trace.zip>` to inspect an action/network trace.
Raw recordings/traces/logs stay local and must not bypass `check-artifacts.ts`,
which intentionally rejects media for publication. Default shared-account projects
keep automatic media off. These recordings exercise real Next/Nest/SQL behavior;
Auth and mail remain external-provider doubles.

Inspect `manifest.json` for source SHA plus dirty-patch digest, build identity,
command, toolchain and counts. `steps.json` records assertions; `server-logs/`
retains a bounded tail per owned process; `lifecycle.jsonl` records cleanup attempts;
`startup.json` (and per-worker `startup-<pid>.json`) records versioned loopback origins
and readiness metadata without secrets. Pass `--ephemeral-ports` (or
`GYMTRACK_E2E_EPHEMERAL_PORTS=1`) to `pnpm qa:journeys` to allocate free loopback ports
dynamically while preserving `--reuse-build` and fixed-port `qa:prove` compatibility.
Failures start as **unclassified**: inspect the assertion, server output and stored
rows before calling it an app bug, test bug or environment failure. Cleanup is a
separate outcome; a passing assertion never establishes cleanup success. Logs and
traces can contain synthetic credentials; do not publish them without review.

### Prove an application regression

Use the same current corrected scenario/harness on both application revisions:

```powershell
pnpm qa:prove --base <buggy-sha> --head working-tree --assertion-step "exact test.step title" --expected-error "specific expected assertion text" --repeat 2 member-list.spec.ts --grep "one exact test title"
```

Base must be an immutable commit; head can be a commit or the current dirty tree.
The runner checks the head prerequisites and lists the exact test selection before
preparing the base checkout. Each side builds its own application using frozen
dependencies. Application and test fingerprints must stay stable across repeats,
and both sides must use identical test sources. Current
fixtures run migrations from the selected application revision. Choose a compatible
schema/fixture revision; incompatibility is a setup failure. Exactly one test and
one attempt must execute. Only an expectation error inside the named step that
matches the test's sole error can count as reproduction. Missing controls, timeouts,
skips, cleanup errors and startup failures do not prove the regression. Exit codes:
0 proven (base assertion fails/head passes), 1 not proven, 2 setup failed, 3 scenario
stopped outside the target assertion. Inspect `proof.json`/`proof.md` and both side
manifests; do not equate the classifier's unit tests with a real base/head proof.

For visual UI regressions, call `captureProofScreenshot(page, testInfo, 'checkpoint-label')`
from `tests/e2e/proof-screenshot.ts` immediately before the failing assertion. It only
captures when `GYMTRACK_E2E_EVIDENCE=record` (set by `qa:prove` / `--record`), leaving
ordinary CI capture settings unchanged. `journey-reporter.ts` indexes PNG attachments in
`attachments.json`, and `qa:prove` pairs `proof:*` checkpoints by attempt, project, test
and label in `proof.json` and `proof.md` (flagging any missing base or head counterpart).
Failed polling attempts are accepted only beneath a completed successful expectation,
using recorded step identities. Earlier terminal failures still reject the proof.
Proof worktrees are retained under `.cache/journey-proof/` for inspection; remove
only those exact owned worktrees with Git when finished. Never reset the active
checkout or reuse another developer's worktree.

New specs import `test` and `expect` from `journey-fixtures.ts`. Its automatic
worker fixture owns startup and teardown, including page-only tests. The
`activatedActions` worker option selects rollout keys; its default is derived
from the API's grantable catalog and implemented actions. Use `[]` to exercise
legacy Owner behavior independently of custom-role rollout. Use
`acceptance.harness.queryRows()` for database observations and the in-memory
`acceptance.mail` sink for delivered temporary credentials. Keep credentials out
of assertion messages and published reports.

After execution is authorized, a focused repeat run uses the same desktop
project; the optional mobile project runs the Owner journey and authenticated
logout/keyboard interactions:

```sh
bash tests/e2e/member-permissions/run.sh owner-journey.spec.ts --repeat-each=3
bash tests/e2e/member-permissions/run.sh --project=chromium-journey-mobile
```

Workers remain serial because the stack uses fixed loopback ports. Benchmark
the selected desktop and repeat runs before claiming the expanded suite fits
the existing CI time budget. The mobile project is opt-in and is not selected
by the default CI runner.

The same project runs `plan-permissions.spec.ts`: granted/denied reads, an
inactive `plans.read` grant, zero-site organization-wide reads, Owner-only
writes, direct navigation and a real API outage. The outage stops only the
API process owned by that fixture; teardown still releases the whole stack.

The auth server in `local-auth-server.ts` is a local provider double. It serves
per-run signing keys, password/refresh grants and the application's AuthAdmin
operations. Seeded identities use the fixture password; provider-created users
must use their assigned and then changed password. Provider creation also
inserts the synthetic user into the disposable `auth.users` table. The mail
double captures application credential delivery in memory. These doubles do
not establish hosted provider or inbox behavior.

The existing `scripts/qa/acceptance-stack.mjs` remains the resource owner for
`qa:admin-journey`: it records children/provider/cluster before subsequent startup,
attempts every cleanup, awaits child exit with TERM/KILL escalation and preserves
a cluster directory if shutdown is unconfirmed. Its focused service-free regressions
are `node --test scripts/qa/acceptance-stack.test.mjs`. Do not run that journey or
`member-permissions/run.sh` during preparation: both start disposable PostgreSQL.
For any later authorized acceptance, keep cleanup in the existing teardown path,
record only owned resources, and report cleanup failures as unresolved evidence.

Before sharing evidence, record exact SHA, command, mode, OS/toolchain, result,
assertion/skip counts and cleanup outcome. Keep raw logs/reports in ignored local
storage and inspect them for credentials/fixture data before attaching anything.
Use the existing `check-artifacts.ts` publication gate described above after an
actual successful acceptance run; do not create synthetic passing reports during
preparation. Missing accounts, skipped scenarios, a preflight pass and a successful
build must each remain explicitly distinct from QA acceptance. Independent
non-author review of the final SHA, all required GitHub Actions + managed-runner jobs, normal main
merge and protected postmerge validation remain parent-owned delivery gates.

CI publishes only `receipt.json`: the exact source SHA, a fixed outcome and numeric counts. Raw HTML, XML, JSON test bodies, logs and media are excluded on both success and failure. The receipt does not replace local diagnostic evidence. Proof requires a literal assertion matcher and at least two attempts per side; the successful head must reach the named step. Journey children inherit only native tool and temporary-directory prerequisites, not ambient service credentials or Node injection options.

GitHub Actions managed-runner shards run inside the digest-pinned GHCR base image (`ghcr.io/ega-builds/gymtrack-ci-base`) with pre-baked Playwright Chromium (`/opt/playwright-browsers`) and reuse the validated `.next` and `apps/api/dist` builds from the same run (`--reuse-build`). A real Chromium launch remains mandatory on every run; cached test outcomes are never used. Evidence-processing errors fail the journey command even after a successful Playwright exit.

Browser dependency installation uses `DEBIAN_FRONTEND=noninteractive` and closed
standard input so package configuration cannot wait for an operator. The existing
25-minute installation deadline remains in force. A prerequisite timeout is an
environment failure with no browser assertions executed, not a failed journey.

The disposable authentication interactions cover refresh of an expired signed
access token, rejection after refresh revocation across two tabs, no member write
from an already-open form, and fresh sign-in recovery. The fixture controls token
expiry and refresh revocation; the real application handles cookies and requests.
An existing unexpired access token is not promised to be immediately revoked.
The pending-submit case holds a real Server Action request, checks disabled input,
then releases it to the real API/database and verifies exactly one stored member.
This proves the mounted form's pending guard, not durable idempotency across tabs.
These interactions also run in the optional Chromium mobile-emulation project.

The optional `firefox-journey-smoke` and `webkit-journey-smoke` projects run the
Owner and authenticated interaction journeys through the same disposable stack.
Install their pinned binaries with `pnpm exec playwright install firefox webkit`,
then select each with `pnpm qa:journeys --project=<project>`. They do not expand
the required GitHub Actions Chromium selection. WebKit on Windows is browser-engine
coverage, not validation on macOS Safari or a real iPhone.


### Member contact correction

The existing `owner-journey.spec.ts` covers invalid phone/email rejection, draft retention, keyboard focus on the error summary, corrected contact normalization after reload, and member/membership persistence. It uses synthetic data on the disposable stack and exports no Observe telemetry. Run the same case on desktop and mobile:

```bash
pnpm qa:journeys --record owner-journey.spec.ts
pnpm qa:journeys --record --project=chromium-journey-mobile owner-journey.spec.ts
```

Hosted telemetry privacy, revision attribution, serverless delivery and event usage require the separate [Observe hosted trial checklist](../../docs/observability/monitoring-preproduction.md#api-observe-hosted-trial-evidence).

`expectContainedViewport` requires a populated row before asserting overflow, preventing empty-table false greens.
