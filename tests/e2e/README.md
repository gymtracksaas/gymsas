# Existing-behavior browser regression

This suite exercises existing application behavior. Preparation for
[GYM-95](https://linear.app/egawilldoit/issue/GYM-95) does not run browser or
provider acceptance; future acceptance remains GYM-88 / its operational issues.

## Service-free preparation

Run from the repository root with Node **24.18.x** and pnpm **11.15.0**
(`package.json` is authoritative), in this order:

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
6. Run `pnpm typecheck:e2e` and `pnpm lint:e2e`. Stop here for GYM-95.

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
Follow [agent execution](../../docs/agents/agent-execution.md) for opt-in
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
CircleCI remains the active application/database gate. CI-owner approval of the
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
Do not enable this template by replacing CircleCI or dropping its required jobs.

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

```sh
bash tests/e2e/member-permissions/run.sh
```

The runner builds the API and the web application against the local origins
the harness serves (`NEXT_PUBLIC_*` values are inlined into the browser
bundle at build time, so the build and the harness must agree), then runs the
`chromium-member-permissions` Playwright project. CircleCI runs this project in
`member-browser-validation`, which is required by `validation-gate` in both
application-validation workflows. Hosted acceptance is separate.

### Running the disposable suite on a Windows machine

Use a Linux checkout inside WSL for this harness: its PostgreSQL startup uses a
Unix socket directory. Native Windows execution of this harness is unverified;
Git Bash alone does not provide that PostgreSQL behavior. Keep the WSL checkout
and its `node_modules` separate from native Windows installations.

In WSL, use Node 24.18.x, pnpm 11.15.0 and PostgreSQL 17 tools (`initdb`,
`pg_ctl` and `psql`). The harness defaults to `/usr/lib/postgresql/17/bin`;
set `GYMTRACK_TEST_PG_BIN` if those tools are installed elsewhere. Run as a
regular user because PostgreSQL refuses `initdb` as root. Ports 5599, 5600 and
5601 must be free; do not stop an unknown listener to make room.

From the repository root in WSL, install dependencies/browser prerequisites
only when missing, then start with the Owner smoke before the full project:

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install --with-deps chromium
pnpm typecheck:e2e
pnpm lint:e2e
export E2E_ENVIRONMENT=isolated
export E2E_START_SERVERS=0
export E2E_WEB_BASE_URL=http://127.0.0.1:5600
export E2E_API_BASE_URL=http://127.0.0.1:5601
bash tests/e2e/member-permissions/run.sh owner-journey.spec.ts
bash tests/e2e/member-permissions/run.sh
```

Stop on a nonzero result and inspect it before continuing to the next command.
The runner builds both apps with synthetic local public configuration; no
shared DEV credentials or separately started servers are needed. Keep
`E2E_START_SERVERS=0` even if `.env.qa` selects managed servers for other projects.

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
non-author review of the final SHA, all required CircleCI jobs, normal develop
merge and protected postmerge validation remain parent-owned delivery gates.
