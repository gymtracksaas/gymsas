# Agent self-improvement retro log

Rolling ledger of recent non-trivial Gymtrack tasks used by the [workflow skill](../../.agents/skills/workflow/SKILL.md#stage-7-self-recognition-and-self-improvement-mini-retro) to spot recurring mistakes and turn them into small, permanent guardrails without bloating `AGENTS.md`.

## Rules

- **Strict cap: 20 newest entries.** When adding entry #21, delete the oldest entry so this file stays compact and fast to scan.
- **Facts before conclusions:** Record exact MR/issue/SHA, observed friction (or `None`), honest root cause, and a concrete guardrail proposal. Never fabricate counts, timings, or coverage.
- **Anti-bloat threshold:**
  - **One-off friction:** record `Guardrail proposal: None (one-off)` and change no shared rule.
  - **Recurring pattern (2+ entries with the same root cause) or a high-impact security/DB/CI bug:** propose **one smallest reversible fix** (automated diff guard or test first; 1-line doc/skill rule only when automation cannot express it) and **wait for owner approval** before applying.

## Entries (newest first)

### 2026-12-24 — Issue #643 (announcements for roles and people)
- **Lane & model(s):** Standard — Claude Opus, solo.
- **Friction / mistake observed:** The feed, the count and the workspace summary each had their own copy of the "who receives it" SQL. A third and fourth audience kind would have made six copies, plus the recipient count.
- **Second friction:** The migration committed on DEV, then the catalog check refused it. An earlier column was dropped from `app.announcements` on DEV, so the new column has raw number 14 there and 13 everywhere else.
- **Root cause:** The site rule was small enough to repeat, so no shared rule existed. The catalog check compared PostgreSQL's raw column number, which a dropped column never gives back.
- **Guardrail:** `receivesAnnouncement` owns the rule, and the integration test compares the feed, the count, the summary and a direct database read for every reader. The catalog check now compares column order, and `workflow.test.mjs` still refuses missing, extra and reordered columns.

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

### 2026-12-23 — Issue #635, PR #669 (role-filtered navigation and refusal screens)
- **Lane & model(s):** Standard — Grok Bot executor; integration and review by Claude Opus.
- **Friction / mistake observed:** The list pages kept the menu on a refusal, but six detail and form pages still emptied it. A new optional field also broke a client contract test, because a synthetic error code was added to a refusal that was never sent.
- **Root cause:** Every page builds its own refusal, and the first version covered only the pages named in the issue.
- **Guardrail:** Shipped: `workspace-refusal.test.mjs` renders 18 workspace pages as a refused role, after lost access and during an outage. Add a new page to its list.

### 2026-12-23 — Issue #636, PR #671 (names beside the collapsed sidebar icons)
- **Lane & model(s):** Standard — Grok Bot executor; integration and review by Claude Opus.
- **Friction / mistake observed:** Radix Tooltip describes the trigger with the same text as its name, so each page would be announced twice. Wrapping the button only when the sidebar is collapsed also remounted it, so a keyboard user lost the focus on every toggle.
- **Root cause:** Radix follows the APG description pattern, and React remounts a child whose parent element changes.
- **Guardrail proposal:** None (one-off). `workspace-frame.browser.test.mjs` checks the description, Escape and the kept focus.

### 2026-12-23 — Issue #632, PR #668 (one workspace header)
- **Lane & model(s):** Standard — Grok Bot executor; integration and review by Claude Opus.
- **Friction / mistake observed:** Both branches passed CI alone, but together the new breadcrumb and **Switch organization** links skipped the unsaved-changes warning that #628 had added to the links they replaced. One browser journey still looked for Log out in the sidebar, and required CI does not run it.
- **Root cause:** Controls moved to new files while another change was protecting the old ones, so Git showed the conflict only on the deleted side.
- **Guardrail proposal:** None (one-off). `workspace-header.test.mjs` now checks that both links use `WorkspaceLink`.

### 2026-12-23 — Issue #663 (complete the release pipeline)
- **Lane & model(s):** Standard — Claude Opus, solo; PRs #693 to #700.
- **Friction / mistake observed:** The strict schema check refused both hosted databases after their PostgreSQL upgrade, and nothing noticed for hours. A rebuilt schema prints some rules in another form. The release would have stopped at its first migration step.
- **Root cause:** The upgrade was verified with app checks and row counts, not with the check that migrations depend on.
- **Guardrail:** Shipped: the readiness check runs the strict schema check first, and CI restores a dump and checks it. After any database upgrade, run the readiness check.
- **Second finding:** CI selected 5 of 25 migration runner tests by name, so 20 failure tests never ran while the job stayed green. The filter is gone, and a test rejects a new one. Read the skipped counts before trusting a green job.
- **Third finding:** The first pipeline needed 17 secrets, a private repository and a test gym before one release had ever run. The owner cut it to 6 steps and 7 secrets. Ship the shortest safe path first and add protection when real customer data needs it.
- **Fourth finding:** After v1.8.0 the guides still described two release procedures with opposite tag timing, and one said production automation was off. The rollout runbook now has one entry point. When a procedure changes, search every guide for the old one in the same pull request. A review then found recovery states that the new text missed. Check a recovery guide against the order of operations in the script, including a stop between two of them.

### 2026-12-23 — Issue #641, PR #686 (Caisse date shortcuts)
- **Lane & source:** Standard, solo implementation from `develop` `af62d630`, implementation commit `754e50ae`.
- **Observed friction:** The Windows smart runner rejected its absolute test-reporter path; the disposable browser journey lacked PostgreSQL 17 and a running Docker engine.
- **Root cause:** Local toolchain and host prerequisites, independent of the Caisse code.
- **Resolution:** Ran 2 date tests and 49 Caisse data tests directly with Node 24.24.0, plus focused lint and type checks; kept browser proof explicitly pending in the draft PR.
- **Guardrail proposal:** None (one-off).
### 2026-12-23 — Issue #628 (warn before leaving full-page forms with unsaved entries)
- **Lane & model(s):** Standard — Grok Bot executor.
- **Friction / mistake observed:** `announcements/editor.tsx` inputs had no `name` attributes and its radio buttons had no distinct `value` attributes, which would have made `enteredValues()` ignore every field. Also, `loading-boundaries.test.mjs` matches `<Link...prefetch={false}>` statically up to the first `>`, so placing arrow-function props before `prefetch={false}` tripped the static check.
- **Root cause:** Controlled React forms do not require `name`/`value` for their own state, whereas the shared DOM-level `enteredValues()` comparison relies on named controls.
- **Guardrail proposal:** None (one-off). Documented named-control and distinct radio/checkbox `value` requirements in `docs/UI-UX.md` and covered Annonces, Register & collect cash, and Create staff account in desktop + mobile E2E journeys.

### 2026-12-23 — Issue #623 (Clear staff creation and access-change feedback)
- **Lane & model(s):** Standard — Grok Bot
- **Friction / mistake observed:** A refused creation kept the typed name and email but reset the controlled role and site choices to the first option, which the old neutral message hid. A browser fixture rendered nothing until `process` was defined by a side-effect module imported before React.
- **Root cause:** React 19 resets the form after an action, and controlled fields whose state does not change are not re-synced. Imports run before inline statements in the same module.
- **Guardrail proposal:** None (one-off). The refused-creation browser test now asserts the role and sites stay selected.

### 2026-12-23 — Issue #622 (Fixed plan currency & return to plans list after creation)
- **Lane & model(s):** Fast — Grok Bot
- **Observed friction:** None
- **Root cause:** N/A (read-only currency input looked editable and remained in Tab order; default Next.js `redirect` pushed history in a Server Action so Browser Back reopened the finished form).
- **Guardrail proposal:** None (one-off)
### 2026-12-23 — Issue #619 (searchable time zone selection)
- **Lane & model(s):** `Standard` — Grok Bot, solo.
- **Friction / mistake observed:** Passing `defaultQuery=""` to `@ui-sdk/react` `Combobox` suppressed `itemToLabel(value)` on initial mount, and `event.stopPropagation()` on `Escape` inside Radix `Dialog` blocked `@ui-sdk/core` from closing the popup.
- **Root cause:** Controlled `AsyncCombobox` defaulted `defaultQuery` to `""` instead of `undefined`, and Radix `Dialog` prevented the native Escape event before `@ui-sdk/core` handled it.
- **Guardrail proposal:** None (one-off). Covered by `apps/web/test-support/time-zone-combobox.browser.test.mjs` across desktop/mobile and light/dark themes.
### 2026-12-23 — Issue #618 (confirmed registration receipt popup)
- **Lane & model(s):** Standard — Grok Bot executor.
- **Friction / mistake observed:** None.
- **Root cause:** Free-plan receipts previously shared the paid `Cash receipt` / `Cash` / `Collected on` labels in `ReceiptSummaryCard` and `receiptText`, and `Cancel` lived in `register/page.tsx` outside `RegisterCollectForm`.
- **Guardrail proposal:** None (one-off). Covered by `receipt.test.mjs`, `register-contract.test.mjs`, and Playwright desktop/mobile verification.
### 2026-12-23 — Issue #616, PR #674 (password reset by email with Resend)
- **Lane & model(s):** `Standard` — takeover and verification on `feat/616-password_reset_by_email`.
- **Friction / mistake observed:** Draft PR #674 was pushed without local execution and failed `app-validation` on `tsc --noEmit` (`Property 'cache-control' does not exist` in `password-recovery.integration.test.ts`) plus an `unbound-method` lint warning on `vi.mocked(service.deliver)`.
- **Root cause:** Spreading untyped supertest `response.headers` alongside `date: undefined` narrowed the inferred object literal type to `{ date: undefined }` under strict TypeScript.
- **Guardrail status:** Fixed in `password-recovery.integration.test.ts` with explicit `Record<string, string | undefined>` typing and stored `vi.spyOn` handles; verified locally with `pnpm run check`, isolated PostgreSQL 17 integration suite, and Playwright across desktop/mobile and light/dark themes.
