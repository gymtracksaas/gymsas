# Agent self-improvement retro log

Lessons from recent tasks. Add an entry only when a [retro trigger](workflow.md#retro-by-exception) applies. Most tasks add none.

## Rules

- **Facts first:** record the issue, pull request or SHA, what happened, the root cause and the proposal. Never invent counts, timings or coverage.
- **Approval:** a proposal changes no shared rule or check until the owner approves it.
- **Cap: 20 entries.** When you add one above the cap, delete the oldest entry that has no open proposal. Never delete an entry listed below.

## Open proposals

Keep these here, with their entries, until each one has its own GitHub issue or an owner decision.

| Entry | Proposal | State |
|---|---|---|
| [86820fb6](#2026-12-27-documentation-checks) | Run the documentation checker in CI | Proposed locally |
| [#649](#2026-12-24--issue-649-sign-in-access-équipe-rôles-and-sites-in-french) | On every pull request, check that each fixed text used as a journey selector exists in the web source | Waiting for owner approval |
| [#645](#2026-12-24--issue-645-who-has-read-an-announcement) | Check that every table a migration creates in `app` is in `inspectedBusinessTables` | Waiting for owner approval |
| [#735](#2026-12-25--issue-735-sonarqube-first-batch) | Keep loopback and production cases together in configuration tests | No decision recorded |

## Entries (newest first)

### 2026-12-27 - Issue #781 (personal profile dialog)
- **Lane & model(s):** Standard, Codex, solo.
- **Friction / mistake observed:** The earlier profile PR merged while this follow-up was being prepared; exact-SHA review found that the Admin popup lacked the session revision guard. The Windows smart runner also rejects its absolute reporter path.
- **Root cause:** The follow-up began from the older feature checkout, and the revision guard was copied only to non-Admin screens.
- **Guardrail proposal:** A focused Admin architecture test now checks the revision boundary; no shared rule edit.

### 2026-12-27 Documentation checks
- **Lane & models** Standard, Codex and six Claude Opus agents.
- **Friction** Consolidating monitoring left links to a deleted page in the architecture and Vercel guides.
- **Root cause** Each agent checked its own checkout before integration.
- **Guardrail proposal** Run `pnpm docs:check` on the combined change in CI (86820fb6). Review command behavior and external links separately.

### 2026-12-27 — Issue #779 (session expiry)
- **Lane & model(s):** Standard — Codex, then Claude Opus.
- **Friction / mistake observed:** The first version wrote to the session row on every protected request and counted automatic requests as activity. Its database fixtures had no `auth.sessions` table, so CI failed.
- **Root cause:** The limit was added beside the credential gate instead of inside it, and each disposable stack described the Supabase schema on its own.
- **Guardrail proposal:** Done here. One shared session fixture serves every disposable stack, and the database tests fail if the gate writes or waits for the session row. Test missing browser deadlines across remounts and Realtime access before hook activation. Count requests with failing storage, an unavailable server and a token already capped at the session end. Run the complete browser suite again after each fix round: focused tests missed two regressions in the first page load.

### 2026-12-26 — Issue #773 (daily work in popups)
- **Lane & models** Standard, Codex then Claude Opus, solo.
- **Friction** Repeating registration after a cash policy change hid the required code field.
- **Root cause** The form reset cleared the requirement learned from the server along with the entered code.
- **Guardrail proposal** None (one-off). The repeat journey now checks that the required field returns empty.

### 2026-12-26 — Issue #771 (app redesign for owners and staff)
- **Lane & models** Standard, Claude Opus, solo.
- **Friction** The first rounds were checked only as an Owner. Rendering the same pages as a coach showed a nearly empty home page. Several tests compared exact class names and failed on purely visual changes.
- **Root cause** The sample data had one role, and those tests check styling text instead of behavior.
- **Guardrail proposal** None (one-off). Check a redesign with at least one limited role.

### 2026-12-26 — Issue #769 (timestamp validation and audit cleanup)
- **Lane & models** Standard, Codex.
- **Friction** Seven regression checks accepted impossible dates across dashboard and admin responses.
- **Root cause** JavaScript normalizes some invalid dates before returning a finite timestamp.
- **Guardrail proposal** None (one-off). Exercise invalid calendar days alongside valid leap days at the response boundary.

### 2026-12-26 — Issue #758 (time agents wait on tools)
- **Lane & models** Standard, Claude Opus, solo.
- **Friction** Reading one pull request took about six GitHub calls, and agents wrote their own wait loops. The first version of the new command could not read real job logs, because GitHub CLI refuses color codes and the test used clean text.
- **Root cause** No shared command covered pull request status. The fake GitHub client did not copy that refusal.
- **Guardrail proposal** None (one-off). The test now covers logs with color codes.
- **Review (2026-12-26, Codex)** PR #759 accepted green CI from an old base. It now compares the merge commit CI tested with the current base and head.

### 2026-12-26 — Issue #760 (10WH runtime measurements)
- **Lane & models** Delusional Perf, Codex and independent investigators.
- **Friction** Uniform fixtures understated the cost of filtering members by a quiet site.
- **Root cause** The organization-wide order scanned 90,002 newer rows before reaching that site.
- **Guardrail proposal** None (one-off). Compare quiet and busy sites and verify identical pages under RLS.

### 2026-12-26 — Issue #752 (shared application and tooling code)
- **Lane & models** Standard, GPT-6.2 Sol low and Codex review.
- **Friction** Sonar counts historical migration text and independently runnable preview queries.
- **Root cause** Identical text can serve distinct versioned contracts.
- **Guardrail proposal** None (one-off). Preserve migration history, preview isolation and scan settings.

### 2026-12-25 — Issue #750 (explicit assertions)
- **Lane & models** Standard, GPT-6.2 Sol low and Codex review.
- **Friction** Sonar missed assertions chained through Supertest.
- **Root cause** The test runner and static analyzer recognize different assertion forms.
- **Guardrail proposal** None (one-off). Check HTTP results directly with Vitest and preserve the same requests.

### 2026-12-25 — Issue #748 (input handling)
- **Lane & models** Standard, GPT-6.2 Sol low and Codex review.
- **Friction** Two Casablanca tests differed between Node versions.
- **Root cause** The default runtime returned different local hours than the pinned runtime.
- **Guardrail proposal** None (one-off). Verified the full formatting file on Node 24.24.0.

### 2026-12-25 — Issue #746 (deterministic ordering)
- **Lane & models** Standard, GPT-6.2 Sol low and Codex review.
- **Friction** Migration history may include a null marker.
- **Root cause** Default sorting converts the marker to text before ordering.
- **Guardrail proposal** None (one-off). Checked parity with null, duplicate and Unicode inputs.

### 2026-12-25 — Issue #739 (tooling and reliability)
- **Lane & models** Standard, GPT-6.2 Sol low and Codex review.
- **Friction** A local test selector included the load runner. It stopped before starting a workload.
- **Root cause** The filename filter matched a hyphen before test.
- **Guardrail proposal** None (one-off). Select the literal .test.mjs suffix.

### 2026-12-25 — Issue #728 (private profile photos)
- **Lane & model(s):** Standard — Codex, then Claude Opus as delegated implementer.
- **Friction / mistake observed:** The first version let an Owner read no staff photo, because the read did not bind the staff scope that RLS needs, and its mocked tests did not cover that read. The customer-domain OpenAPI file is frozen to its paths, so photo routes need their own file. `pnpm test:delivery` skips the PostgreSQL suites unless `GYMTRACK_CUSTOMER_TEST_PG_BIN` is set; `pnpm test:database --part=release` runs them. Leaving a request stream early on an oversized upload stalled a client that writes its whole body first, and an HTTP client that reads while it writes did not show it.
- **Root cause:** Storage was mocked at the service boundary and only refusals were tested for staff.
- **Guardrail proposal:** None (one-off). The integration test now covers a successful Owner read against restricted PostgreSQL.

### 2026-12-25 — Issue #737 (Sonar accessibility findings)
- **Lane & model(s):** Standard — Codex, solo.
- **Friction / mistake observed:** The focused runner rejected an absolute reporter path on Windows; review found that the readings load-more button lost focus when it disappeared.
- **Root cause:** The reporter path was not a file URL, and the removed scroll container had previously received focus after a load-more click.
- **Guardrail:** None — one-off. Direct tests and Chromium, Firefox and WebKit rendering checked tables; a client browser check confirmed focus through the last readings page.

### 2026-12-25 — Issue #735 (SonarQube first batch)
- Standard, Codex with six Sol implementers.
- The local browser harness passed production mode to its disposable API.
- That conflicted with the stricter API startup contract.
- Set test mode on that child only and retained the production rejection case.
- Guardrail proposal: Keep loopback and production cases together in configuration tests.

### 2026-12-25 — Discord routing from ada75a26
- Standard, Codex.
- Discord metadata requests returned HTTP 403.
- The VM could not verify channel delivery.
- Routing tests use simulated events and no live posts.
- Guardrail proposal: None (one-off).

### 2026-12-25 — Issues #683 and #684 (automated review findings)
- **Lane & model(s):** Standard — Claude Opus, delegated implementer.
- **Friction / mistake observed:** `pnpm sonar:pr` asked for a token although the results are public, and it reported a Sonar outage as a missing scan.
- **Root cause:** The command was written for a private project, and a failed request left the same empty value as a pull request without a scan.
- **Second finding:** Review found that the first version accepted a failed usage answer as free, a partial review as complete, and an old green scan after the pull request changed target. Each check read one good field and ignored the evidence around it.
- **Guardrail:** None (one-off). The new tests drive a fake CLI and API through failed, conflicting and incomplete answers.

### 2026-12-24 — Issue #649 (sign-in, access, Équipe, Rôles and Sites in French)
- **Lane & model(s):** Standard — Claude Opus, solo.
- **Friction / mistake observed:** Finding English words in the journeys was not enough. One journey still waited for "No active members match", which #648 had already translated, and the optional Grafana browser check still looked for the English sign-in form.
- **Root cause:** Journeys and monitoring scripts repeat the words of the screens, and neither runs on a pull request.
- **Guardrail proposal:** Propose a check on every pull request that each fixed text used as a journey selector exists in the web source. Used by hand here, it found both leftovers of the browser journeys. Waiting for owner approval.
- **Second finding:** The Caisse collector search compares the typed text with the word "Owner" inside an API query, so an owner without a name could not be found by the new word on the screen. The release gate found it. Before translating a label, search the API for the same word.

### 2026-12-24 — Issue #648 (daily screens in French)
- **Lane & model(s):** Standard — Claude Opus, solo.
- **Friction / mistake observed:** Browser journeys find elements by their English name, and they do not run on a pull request. A bulk replacement also translated names typed by test gyms and texts of screens that stay English.
- **Root cause:** Screen words are repeated in many tests, and Playwright matches a name as a part of a longer one: "Nom" also finds "Prénom".
- **Guardrail proposal:** None (one-off). `screen-language.test.mjs` now refuses English in the translated folders on every pull request.

### 2026-12-24 — Issue #645 (who has read an announcement)
- **Lane & model(s):** Delusional Perf — Claude Opus, solo.
- **Friction / mistake observed:** The first catalog snapshot missed the new table, because the list of inspected tables is written by hand. A page restored from the browser history also brought back the old unread number.
- **Root cause:** `inspectedBusinessTables` does not follow the migrations. The bell trusted every page summary as new, although a restored page carries an old one.
- **Guardrail proposal:** Propose a check that every table created in `app` by a migration is in `inspectedBusinessTables`. Waiting for owner approval.
