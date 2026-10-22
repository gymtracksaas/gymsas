# Existing-behavior browser regression

This suite tests the existing application, not an implementation of Sprint 2
onboarding. GYM-72 is design-only. Approval, emailed initial credentials, forced
password change and Owner first-site creation remain downstream work.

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
service-role/migration key is needed or accepted. The suite does not create users,
organizations or sites and does not mutate shared business data.

`pnpm build:web` must run with `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `NEXT_PUBLIC_API_URL` set. Next.js
inlines `NEXT_PUBLIC_*` into the browser bundle **at build time**; exporting them
only to the later server process is not enough. With the URL or key missing at
build time the login form throws before any provider request, and the four
simulated provider-error cases fail with `intercepted === 0` even though the
generic "Sign-in failed" text still renders. The GitLab QA configuration sets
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
3100/3101 and refuses reuse of an unknown process. For existing controlled servers,
set it to `0` and provide both base URLs. On Windows, if managed child-process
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

## Local Member and Plan permission acceptance (GYM-90 / GYM-91)

`member-permissions/` is a self-contained browser suite for the custom-role
Member and Plan permissions. It needs no hosted credential, no shared DEV database and
no service-role key: it starts its own disposable PostgreSQL cluster, the
built API and the built web application on loopback, and drives the real
browser against the real sign-in form.

```sh
bash tests/e2e/member-permissions/run.sh
```

The runner builds the API and the web application against the local origins
the harness serves (`NEXT_PUBLIC_*` values are inlined into the browser
bundle at build time, so the build and the harness must agree), then runs the
`chromium-member-permissions` Playwright project. It is a developer-facing
acceptance tool, not a CI gate: CircleCI's application and database validation
remain the required gate, and hosted acceptance is still separate.

The same project runs `plan-permissions.spec.ts`: granted/denied reads, an
inactive `plans.read` grant, zero-site organization-wide reads, Owner-only
writes, direct navigation and a real API outage. The outage stops only the
API process owned by that fixture; teardown still releases the whole stack.

The auth server in `local-auth-server.ts` is a fixture, not a credential
store. It serves the project's JWKS and password grant so the application's own
verification code runs unchanged, and it signs tokens for the synthetic
fixture identities only.
