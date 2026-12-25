# Agent self-improvement retro log

Rolling ledger of recent non-trivial Gymtrack tasks used by the [workflow skill](../../.agents/skills/workflow/SKILL.md#stage-7-self-recognition-and-self-improvement-mini-retro) to spot recurring mistakes and turn them into small, permanent guardrails without bloating `AGENTS.md`.

## Rules

- **Strict cap: 20 newest entries.** When adding entry #21, delete the oldest entry so this file stays compact and fast to scan.
- **Facts before conclusions:** Record exact MR/issue/SHA, observed friction (or `None`), honest root cause, and a concrete guardrail proposal. Never fabricate counts, timings, or coverage.
- **Anti-bloat threshold:**
  - **One-off friction:** record `Guardrail proposal: None (one-off)` and change no shared rule.
  - **Recurring pattern (2+ entries with the same root cause) or a high-impact security/DB/CI bug:** propose **one smallest reversible fix** (automated diff guard or test first; 1-line doc/skill rule only when automation cannot express it) and **wait for owner approval** before applying.

## Entries (newest first)

### 2026-12-25 — Issue #728 (private profile photos)
- **Lane & model(s):** Standard — Codex, then Claude Opus as delegated implementer.
- **Friction / mistake observed:** The first version let an Owner read no staff photo, because the read did not bind the staff scope that RLS needs, and its mocked tests did not cover that read. The customer-domain OpenAPI file is frozen to its paths, so photo routes need their own file. `pnpm test:delivery` skips the PostgreSQL suites unless `GYMTRACK_CUSTOMER_TEST_PG_BIN` is set; `pnpm test:database --part=policies` runs them.
- **Root cause:** Storage was mocked at the service boundary and only refusals were tested for staff.
- **Guardrail proposal:** None (one-off). The integration test now covers a successful Owner read against restricted PostgreSQL.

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

### 2026-12-24 — Issue #650 (owner and staff sign-in emails)
- **Lane & model(s):** Standard — Claude Opus, solo.
- **Friction / mistake observed:** The browser test mail server finds the password by its English label, so a change of text alone would have stopped every sign-in journey. Those journeys do not run on a pull request.
- **Root cause:** The text and HTML versions, and the test mail server, each repeated the words. Nothing compared them.
- **Guardrail proposal:** None (one-off). A unit test now checks that every line of the text version is also in the HTML version.

### 2026-12-24 — Issue #652, PR #692 (API warning levels)
- **Lane & source:** Standard. Started by Amine8M (Codex), finished by Claude Opus.
- **Friction / mistake observed:** The first version kept a revoked session in INFO. Its category ends in `_denied` like the role refusals, but its status is 401.
- **Root cause:** Completion logs always used INFO, and the mail adapter returned failures without a log event. The category name alone does not separate a rejected sign-in from a refused action.
- **Guardrail proposal:** None (one-off). The level follows the status, and the telemetry test covers both statuses of `credential_gate_denied`.

### 2026-12-24 — Issue #653 (screen for the access check)
- **Lane & model(s):** Standard — Claude Opus, solo.
- **Friction / mistake observed:** The page was said to come back "as it was", but hiding it moved the focus to the body and the scroll to the top. No test looked at either.
- **Root cause:** `display: none` drops focus and page height. The return tests only checked that the heading was visible and that the requests were counted.
- **Guardrail:** The return journeys now assert the open dialog, the typed value, the focus and the scroll position.

### 2026-12-24 — Issue #646 (one amount format)
- **Lane & model(s):** Standard — Claude Opus, solo.
- **Friction / mistake observed:** The shared format and the rule to use it already existed, but seven places printed the raw price beside it.
- **Root cause:** Payments arrive in minor units and plan prices as decimal text. The shared helper only accepted the first, so the second was printed as received.
- **Guardrail:** `formatPrice` accepts the plan price, and `pnpm lint:standards` refuses a raw price in a workspace screen (requested by the issue).

### 2026-12-24 — Issue #643 (announcements for roles and people)
- **Lane & model(s):** Standard — Claude Opus, solo.
- **Friction / mistake observed:** The feed, the count and the workspace summary each had their own copy of the "who receives it" SQL. A third and fourth audience kind would have made six copies, plus the recipient count.
- **Second friction:** The migration committed on DEV, then the catalog check refused it. An earlier column was dropped from `app.announcements` on DEV, so the new column has raw number 14 there and 13 everywhere else.
- **Root cause:** The site rule was small enough to repeat, so no shared rule existed. The catalog check compared PostgreSQL's raw column number, which a dropped column never gives back.
- **Guardrail:** `receivesAnnouncement` owns the rule, and the integration test compares the feed, the count, the summary and a direct database read for every reader. The catalog check now compares column order, and `workflow.test.mjs` still refuses missing, extra and reordered columns.

### 2026-12-23 — Issue #684 (Sonar scan on every PR into develop)
- **Lane & model(s):** `Simple` — Claude Opus, solo.
- **Friction / mistake observed:** The first answer said a paid plan was needed to scan PRs into `develop`; the vendor docs allow renaming the project's main branch on the Free plan.
- **Root cause:** The plan table was read without checking how Sonar defines its main branch.
- **Guardrail proposal:** None (one-off).

### 2026-12-23 — Issue #193 (Infisical first, local env otherwise)
- **Lane & model(s):** Standard — Claude Opus, solo.
- **Friction / mistake observed:** After the first Infisical change, `pnpm dev:api` and `pnpm dev:web` refused machines that still used local env files, and several guides still named `.env.dev` as the only source.
- **Root cause:** The launcher treated Infisical as mandatory, and the first docs pass updated setup pages without searching every env mention.
- **Review (2026-12-25, Codex):** Old checkout remotes, shared env links and a retired migration workflow could mislead agents. Verify the GitHub base and use named DEV keys.
- **Guardrail status:** Cover local and mixed sources, target and credential isolation, linked worktrees, Observe and real Git operations including non-current refs and CI skips.

### 2026-12-23 — Issue #637 (the team first on Staff)
- **Lane & model(s):** Standard — Claude Opus, solo.
- **Friction / mistake observed:** The first design put one **Add staff** dialog in the header and one in the empty list. The first creation fills the list, so the dialog of the empty list would disappear before it could confirm the result.
- **Root cause:** The state of a dialog lived beside a button that its own success removes.
- **Guardrail:** None (one-off). One provider around the page owns the dialog, and the cashier journey creates from the empty list and checks the confirmation and the focus.

### 2026-12-23 — Issue #644 (Échéances and Caisse on a phone)
- **Lane & model(s):** Standard — Claude Opus, solo.
- **Friction / mistake observed:** The checkout remembered the focused element to return to, but Safari on iPhone does not focus a button that is touched, so closing the dialog could not return to the row.
- **Root cause:** The opener was read from `document.activeElement` instead of the event.
- **Guardrail:** None (one-off). `CheckoutWorkspace.open` now requires the button, and the journey checks the focus after closing.

### 2026-12-23 — Issue #640 (Clear filters only when a filter is active)
- **Lane & model(s):** Simple — Claude Opus, solo.
- **Friction / mistake observed:** The Caisse reset rebuilt its fields inside the click, before the link could navigate, so the browser could reload the whole page. The issue also expects filters to work without JavaScript, but the fields stay disabled until the page is ready.
- **Root cause:** React applies a state change from a document listener before the event reaches the link.
- **Guardrail:** None (one-off). The Caisse journey now checks the address, the focus and the removed action after a reset.
- **Found by the v1.10.0 release gate:** A filtered list refused because of its site has its own page, `WorkspaceRefusal`, which did not get the clear action. `clear-filters.test.mjs` now covers that refusal on the four lists, so the pull request checks catch it before the browser run.

### 2026-12-23 — Issue #639 (member number, phone and site)
- **Lane & model(s):** Standard — Claude Opus, solo.
- **Friction / mistake observed:** The `GT-` form was written three times in SQL and once in TypeScript, although the receipt query already read the complete member row.
- **Root cause:** Each reader built the displayed number locally because no shared helper existed.
- **Guardrail:** None (one-off). `contracts/member-number.ts` owns the form, and `contracts.spec.ts` checks that search accepts every published number.

### 2026-12-23 — Issue #642 (announcement button and confirmation)
- **Lane & model(s):** Simple — Claude Opus, solo.
- **Friction / mistake observed:** Cancelling the review or a withdrawal also lost the keyboard focus, although the issue described this only after publishing.
- **Root cause:** A Radix dialog opened without `DialogTrigger` cancels its own focus return and has no trigger to focus.
- **Guardrail:** None (one-off). The publication journey checks the focus after each way of closing. Give a dialog without a trigger its own `onCloseAutoFocus`.

### 2026-12-23 — Issue #638 (plain words on staff and role pages)
- **Lane & model(s):** Simple — Claude Opus, solo.
- **Friction / mistake observed:** The issue named the detail pages, but the role edit preview on the same page also listed staff and site identifiers, permission keys and a machine date.
- **Root cause:** The requirement label had an optional name map, so a caller that forgot it printed raw keys.
- **Guardrail:** Shipped: the name map is required, and `access-pages.test.mjs` searches the rendered text of four pages for identifiers and keys.

### 2026-12-23 — Issue #627, PR #688 (overdue payments on the Dashboard)
- **Lane & model(s):** Delusional Perf — Grok Bot executor; integration and review by Claude Opus.
- **Friction / mistake observed:** The draft added a seventh Owner statement and left 40 tests red. Its query looked fast on sample data with old debts, and took 0.4 s with 100,000 payments when nobody owed anything.
- **Root cause:** The query stopped at the seventh unpaid row, so the healthy gym was the slow case, and only the easy case had been measured.
- **Guardrail:** None (one-off). Measure a limited list with no match, recent matches and old matches before choosing its query.

### 2026-12-23 — Issue #634, PR #687 (Dashboard starts with the daily actions)
- **Lane & model(s):** Standard — Grok Bot executor; integration and review by Claude Opus.
- **Friction / mistake observed:** A browser journey moved the focus to **Your access** and then expected it still in the search. It could only fail, but nobody had run it, and required CI does not run journeys.
- **Root cause:** The order of the page was checked by reading the source text, not by rendering it.
- **Guardrail:** Shipped: `dashboard-page.test.mjs` renders the Dashboard for five roles and states and checks the order, the shortcuts and the single request.
