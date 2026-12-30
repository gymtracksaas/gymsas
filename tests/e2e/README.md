# Browser tests

How to run, write and prove browser journeys. [Test policy](../../docs/TESTING.md) decides which tests stay. [Testing commands](../../docs/agents/testing.md) helps you choose between browser and other checks. [CI/CD](../../docs/ci-cd.md#browser-tests) says when CI runs them.

**Opt-in only.** Run a command here that starts the app, a build, a browser, PostgreSQL or a recording only when the owner explicitly asks for that activity ([local verification](../../AGENTS.md#local-verification)). A UI edit or a general request to verify is not enough. By default, edit the specs, run `pnpm typecheck:e2e` and `pnpm lint:e2e`, and [report the journey as unrun](../../docs/agents/testing.md#report-unrun-proof). The rest of this guide applies once a run is requested.

## Quickstart

You need the Node and pnpm versions declared in `package.json`, PostgreSQL 17 (`initdb`, `pg_ctl`, `psql`) and Chromium. You need no hosted credential, shared DEV database or Docker.

```sh
pnpm install --frozen-lockfile              # only when dependencies are missing or stale
pnpm exec playwright install chromium       # only when the browser is missing
pnpm run doctor
pnpm qa:journeys owner-journey.spec.ts      # Owner first, then the changed journey
pnpm qa:journeys --project=chromium-journey-mobile owner-journey.spec.ts
```

`pnpm qa:journeys` builds both production apps with synthetic origins, starts a disposable PostgreSQL cluster, the built API and web app on loopback, and local auth, storage and mail doubles. It drives the real sign-in form, then cleans up.

- **Choose the selection** within the request. Start with the changed journey on desktop. The mobile project suits UI or input changes, and the full desktop selection suits shared harness or config changes.
- **Ports 5599, 5600 and 5601 must be free.** Never stop an unknown listener. Use `--ephemeral-ports` instead.
- **Run one suite at a time** and follow your host's instructions for heavy commands.
- **A failed build or a missing prerequisite is a setup failure.** It is not evidence about the journey.

| Option | Effect |
| --- | --- |
| `--record` | Keep videos, and traces and screenshots of failures ([rules](#recordings-and-diagnosis)) |
| `--reuse-build` / `--rebuild` | Require matching build receipts / force both builds. Mutually exclusive. The default rebuilds only what changed |
| `--parallel-builds` | Build API and web together when both are stale |
| `--ephemeral-ports` | Allocate free loopback ports |
| `--output <new-directory>` | Replace the default `.cache/journeys/<timestamp>` |

Build receipts cover sources, build environment, tool versions, platform and installed dependencies. After you edit an installed package by hand, reinstall with the frozen lockfile and use `--rebuild`. Track new application or schema files in Git first, or the runner refuses to start.

### Windows

Use native PowerShell. Do not invoke WSL, and do not let a Windows Bash alias start it. The default PostgreSQL directory is `C:\Program Files\PostgreSQL\17\bin`; set `GYMTRACK_TEST_PG_BIN` to an absolute path for another one. Check `$LASTEXITCODE` after each command and stop on a failure.

The wider `pnpm check` also runs shell-fixture and GNU `timeout` tests that are not verified on native Windows. Report that gap separately; it is not a pass.

## Projects

[playwright.config.ts](../../playwright.config.ts) owns the exact file lists.

| Project | Use |
| --- | --- |
| `chromium-member-permissions` | Default. Authenticated desktop journeys |
| `chromium-journey-mobile` | The journeys that also run at the Pixel 7 viewport. Chromium emulation, not a native phone or Safari. Specs that click the desktop sidebar stay desktop only |
| `firefox-journey-smoke`, `webkit-journey-smoke` | Optional smoke in other engines. Install them with `pnpm exec playwright install firefox webkit`. WebKit on Windows does not validate macOS Safari or an iPhone |
| `chromium-desktop`, `chromium-mobile`, `api` | Anonymous routing, sign-in errors and API denials ([command](../../docs/agents/testing.md#focused-authentication-and-authorization-smoke)) |
| `chromium-accounts` | [Dedicated QA accounts](#dedicated-account-tests) |

CI runs the default project in four shards plus the anonymous smoke, every day and for `main`, not for pull requests to `develop`. Each selected test must pass exactly once. CI publishes only `receipt.json` and test ids: the source SHA, a fixed outcome and counts. A real Chromium launch is mandatory on every run, and cached test outcomes are never used.

## Write a journey

Browser tests cover user journeys, rendered controls, session changes, navigation and recovery. Keep permission combinations, date boundaries and transport fault matrices in API integration and web action tests. Extend the nearest spec in `member-permissions/`.

- **Import `test` and `expect` from `journey-fixtures.ts`.** Its automatic worker fixture owns startup and teardown, including for page-only tests.
- **Choose the role state.** The `activatedActions` worker option selects the rollout keys. Use `[]` for legacy Owner behavior without custom roles.
- **Own your data.** Use unique mutable data per test and restore fixture changes in `finally`. Use a separate browser context per identity. Keep an API outage in its own stack, so later tests do not depend on order.
- **Find controls as a user does.** Prefer accessible names and locators scoped to one record.
- **Wait for observable readiness.** No sleeps, forced clicks, skipped cases or conditional assertions. `pnpm lint:e2e` enforces most of this.
- **Make failures readable** with `test.step()` and assertion messages, because media is off by default. Keep credentials out of messages.
- **Prove stored results.** Read before and after values with `acceptance.harness.queryRows()`. Read delivered temporary credentials from `acceptance.mail`.
- **Test each layer.** Exercise native form validation separately from server validation. Browser routes cannot intercept Next.js-to-API requests, so use `request.newContext()` for token-only API checks, and assert the error code when a status has several meanings.
- **Populate a list before you check overflow.** `expectContainedViewport` needs a real row.

Then run `pnpm typecheck:e2e` and `pnpm lint:e2e`. Both are static. Running the journey itself needs a request.

### What the doubles do not prove

- **Auth and mail are local doubles.** They serve per-run signing keys, password and refresh grants, and the AuthAdmin operations the app uses. They do not establish hosted provider or inbox behavior.
- **Sessions.** The double keeps one `auth.sessions` row per signed-in session and deletes it on logout, password change and revocation, so the API refuses the old access token at once. Session expiry journeys move the browser clock or the database times instead of waiting. They do not exercise the hosted token hook or the closing of an open hosted Realtime channel ([session rules](../../docs/agents/architecture.md#session-expiry)).
- **Pending submit.** That journey proves the mounted form's guard and one stored member. It does not prove durable idempotency across tabs.
- **Route smoke.** `frontend-screens.spec.ts` proves that each staff, admin and public page renders one `h1`, a `main` landmark and no error surface. It does not replace journeys that prove changes, permissions or recovery.

## Screen request budgets

`screen-requests.spec.ts` counts web-to-API calls per staff screen on desktop and mobile, and fails when a screen exceeds its budget. [request-budget.ts](member-permissions/request-budget.ts) owns the staged budgets for login, idle time, tab returns, sidebar navigation, registration and logout.

- Each budget has a `baseline` (current shipped ceiling) and a `target`. Tests enforce `baseline` unless a budget sets `enforce: "target"`. Set `GYMTRACK_REQUEST_BUDGETS=target` to enforce every target.
- When a requested or CI run shows an improvement below a baseline, switch that budget to `enforce: "target"`, so the old cost cannot return.
- `null` only records a value. Timing budgets are advisory. `minimum` always applies, so a broken recorder cannot pass by counting nothing.
- Statement counts need `GYMTRACK_PERF_JOURNEY=1`. Without it they are not measured, which fails a statement budget under `target`.
- Attachments hold redacted labels only: method and path, with identifiers replaced.

**Deliberate follow-up reads.** Do not remove these without checking the reason:

- **Dashboard:** login and an explicit `organization` open only the overview stream, whose first line supplies the verified workspace. Login falls back to the context read only after a refusal or an unusable frame. A provisioning Owner still reads context for onboarding and credential state.
- **Staff:** role options are read once, when the add-person form opens. A visit to the list reads none.
- **Promotions:** one `/offers` read. The active plans are read when the offer form opens, not by the page.
- **Registration:** the screen reads plans once more after a successful collection. The revalidation that causes it keeps browser Back and Forward from restoring stale totals.
- **Historique:** one `/history` read, also with a selected person. The person list is read only when the picker opens.
- **WhatsApp popup:** one `/message-texts` read when it opens, for the texts of the gym. The popup for several reminders reads them once for all members.
- **Revenue ledger:** one `/payments?view=ledger` read. The API refuses it to every non-Owner before it reads a payment row.

Summarize repeated runs with `node scripts/qa/screen-budget-report.mjs <journey-or-test-results-dir>`. Pass 0 is the first visit in the browser session, not a server cold start. Repeat targets need two repeat samples per screen. Local timings are not hosted measurements.

## Evidence and privacy

Use synthetic data only, and keep raw evidence local. Logs, traces, videos and DOM error contexts can contain synthetic credentials, password input values, mail content and session data.

Each run directory holds `manifest.json` (source SHA, dirty-patch digest, build identity, command, counts and cleanup), `steps.json` (assertions), `server-logs/`, `lifecycle.jsonl` (cleanup) and the Playwright report. Record the exact SHA, command, OS and tool versions, result, skip counts and cleanup outcome in the pull request.

- **Never publish raw reports, logs or media.** Disabled screenshots do not make a report safe.
- **Before you share a report, run** `node --experimental-strip-types tests/e2e/check-artifacts.ts`. It checks a successful report for configured secrets, fixture emails, JWTs, keys and unreviewed media, and refuses failed runs. `--publish` copies only verified reports to a new ignored `qa-publish/`. It is a bounded check, not a general personal-data detector.
- **Blocked output needs a separate privacy review.** Keep it local. Never create a synthetic passing report.
- **Keep different results apart.** A skipped scenario, missing accounts, a passed preflight and a successful build are not acceptance.

### Recordings and diagnosis

`--record` works only on the disposable stack. Pages record WebM video, also for passing tests. Failed managed contexts keep a trace and a screenshot; manually created contexts record video but no trace. Open `recordings.md` for the paths and `pnpm exec playwright show-trace <trace.zip>` for a trace.

- **Sharing a recording** needs an explicit review of every file for synthetic credentials, mail content and session data. Media stays out of CI publication even after that review.
- **Failures start unclassified.** Check the assertion, server output and stored rows before you call it an app bug, a test bug or an environment failure.
- **Cleanup is a separate outcome.** A passing assertion does not prove it. Report a cleanup failure as unresolved.
- **Keep raw evidence for seven days after triage,** or until an open failure is resolved plus seven days. Removal is manual: confirm the processes have stopped, and remove only your own run directory.

## Prove an application regression

When the owner asks for this proof, run the same corrected test against the broken and the fixed application:

```sh
pnpm qa:prove --base <buggy-sha> --head working-tree --assertion-step "exact test.step title" --expected-error "specific expected assertion text" --repeat 2 member-list.spec.ts --grep "one exact test title"
```

- **Base** must be a commit. **Head** can be a commit or the current working tree. Choose a base whose schema works with the current fixtures.
- **Exactly one test** must match. It needs a literal assertion matcher, and at least two attempts per side (`--repeat`, 2 to 10).
- **Only the named assertion counts.** The base must fail with an expectation error inside that step as the test's sole error, and the head must reach the step and pass. Timeouts, missing controls, skips, cleanup errors and startup failures prove nothing.
- **Sources must stay unchanged** during the run, and both sides use identical tests.

| Exit | Meaning |
| --- | --- |
| 0 | Proven: base fails, head passes |
| 1 | Not proven |
| 2 | Setup failed |
| 3 | The scenario stopped outside the target assertion |

Read `proof.json`, `proof.md` and both manifests. For a visual regression, call `captureProofScreenshot(page, testInfo, 'checkpoint-label')` from `proof-screenshot.ts` just before the failing assertion. It captures only while recording, and the proof reports any missing base or head image.

Proof worktrees stay under `.cache/journey-proof/`. Remove only your own, with Git. Never reset the active checkout or reuse another developer's worktree.

## Dedicated-account tests

This path uses real accounts of a dedicated QA project. It is separate from the disposable stack and needs approved fixtures, so use it only when the owner asks for it by name.

1. Copy [the empty example](../../.env.qa.example) to the ignored `.env.qa`, or use process variables, which take precedence. Never source `.env.dev` or pass it to a runtime. No service-role or migration key is needed or accepted.
2. Set `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `NEXT_PUBLIC_API_URL`, then run `pnpm build:api` and `pnpm build:web` before any server starts. Next.js inlines these values at build time, so setting them later has no effect. Placeholders are enough for anonymous tests, but prove nothing about Auth.
3. Run `pnpm qa:preflight --accounts`, or `pnpm qa:preflight` for anonymous tests. It is read-only. Exit 0 means the preparation is ready, not that anything passed. It cannot tell which values an existing build contains.
4. Run `pnpm test:e2e:accounts`. Missing prerequisites fail with variable names only. `pnpm test:e2e` can exit green with these tests skipped, which certifies nothing about accounts.

- **Target:** `E2E_ENVIRONMENT=qa` and `E2E_ALLOW_FIXTURE_AUTH=1`. Never use production or real-user accounts.
- **Fixtures:** five isolated personas (active Owner, Manager, Admin, provisioning Owner, suspended Owner), their organizations and sites, and a foreign organization the active Owner cannot access.
- **Scope:** read-only role scenarios. The suite creates no users, organizations or sites, and automates no password reset, approval or invitation. Logout affects only the QA session. Do not run another suite with the same accounts at the same time.
- **Servers:** `E2E_START_SERVERS=1` starts local servers on ports 3100 and 3101 and refuses an unknown process. If you start them yourself, record their SHA, configuration source and process ids, and stop only those.
- **Simulated errors:** the 400 and 429 sign-in cases intercept failed token requests only. They never simulate a successful login or exhaust provider quotas.

Reports go to `playwright-report/` and `test-results/`. Set `E2E_ARTIFACT_ROOT` to a new ignored directory when another run may be active.

`pnpm qa:admin-journey` is a separate disposable journey owned by `scripts/qa/acceptance-stack.mjs`. It also starts PostgreSQL and keeps its cluster directory if shutdown is unconfirmed.
