# Agent self-improvement retro log

Rolling ledger of recent non-trivial Gymtrack tasks used by the [workflow skill](../../.agents/skills/workflow/SKILL.md#stage-7-self-recognition-and-self-improvement-mini-retro) to spot recurring mistakes and turn them into small, permanent guardrails without bloating `AGENTS.md`.

## Rules

- **Strict cap: 20 newest entries.** When adding entry #21, delete the oldest entry so this file stays compact and fast to scan.
- **Facts before conclusions:** Record exact MR/issue/SHA, observed friction (or `None`), honest root cause, and a concrete guardrail proposal. Never fabricate counts, timings, or coverage.
- **Anti-bloat threshold:**
  - **One-off friction:** record `Guardrail proposal: None (one-off)` and change no shared rule.
  - **Recurring pattern (2+ entries with the same root cause) or a high-impact security/DB/CI bug:** propose **one smallest reversible fix** (automated diff guard or test first; 1-line doc/skill rule only when automation cannot express it) and **wait for owner approval** before applying.

## Entries (newest first)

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
### 2026-12-23 — Issue #617 (Open workspace automatically after first-time password change)
- **Lane & model(s):** Standard — Grok Bot.
- **Observed friction:** Initial `read` with a 1000-line limit truncated two >1000-line API integration tests during bulk edits, caught immediately by `oxlint`; structural tests (`staff-surfaces.test.mjs` and `gym-31-architecture.test.mjs`) also pinned raw `login-form.tsx` post-sign-in expressions before extraction to `post-sign-in.ts`.
- **Root cause:** Large integration test files exceeded single-window read limits; existing source-scan tests asserted inline implementation rather than the shared post-sign-in helper.
- **Guardrail proposal:** None (one-off).
### 2026-12-23 — Issue #615 (owner & collector attribution, safe repair preview)
- **Lane & model(s):** `Standard` — executor solo. No additional Dashboard requests or SQL statements (same statement count; non-owner staff summary skips `app.staff_memberships` entirely).
- **Friction / mistake observed:** Initial `read` with a line limit truncated two long API files (`admin-approval.service.ts`, `customer-scope.ts`) before writing them back; caught immediately by `tsc --noEmit`.
- **Root cause:** Reading a file for full-content replacement without passing a limit exceeding `totalLines`.
- **Guardrail proposal:** None (one-off). Always check `totalLines` before writing back a read buffer.
### 2026-12-23 — Issue #620 (distinguish payment due dates from membership end dates)
- **Lane & model(s):** `Standard` — solo implementation.
- **Friction / mistake observed:** None. Grepping all `getByText(*Date)` assertions across E2E specs before finishing caught three additional ISO-date assertions on Membership details in `membership-journey.spec.ts` beyond the four specs named in the issue.
- **Root cause:** Membership details switched from ISO `YYYY-MM-DD` to `DD/MM/YYYY` to unify date formatting with its payment periods list.
- **Guardrail proposal:** None (one-off).

### 2026-12-22 — Issue #193 (Infisical DEV settings and agent setup)
- **Lane & model(s):** Standard — Codex, then Claude Opus.
- **Friction / mistake observed:** API startup rejected hosted Observe credentials. A new Infisical variable would have stopped every branch that did not list it. The work started from the retired GitLab `develop`, 120 commits behind GitHub.
- **Root cause:** The local API expects a separate Observe application. The launcher treated the shared store as if it matched one branch. The checkout's `origin` still points to GitLab.
- **Guardrail status:** Tests require hosted Observe keys to be dropped and local telemetry to have its own pair, and unlisted variables to be skipped by name.

### 2026-12-22 — Issue #633, PR #659 (announcements for all staff)
- **Lane & model(s):** `Standard` — Claude Opus review and integration, two Claude Sonnet implementation agents at the owner's request.
- **Friction / mistake observed:** Four unmerged migrations were applied to shared DEV, the first older than the latest `develop` migration. The branch could no longer pass the history guard, and targeted announcements stopped sending live hints to owners.
- **Root cause:** SQL was applied to DEV before the branch was rebased and before database CI passed.
- **Guardrail proposal:** None (one-off). `check-history.mjs` and the realtime channel test caught both problems.

### 2026-12-22 — Issues #654 and #655 (fast develop CI)
- **Lane & model(s):** `Delusional Perf` — Claude Opus, solo.
- **Friction / mistake observed:** The database step hid failed tests in 3 of 119 runs, and #607 was merged with two of them.
- **Root cause:** The move from containers to native runners changed the default shell, and `bash -e` without `pipefail` reports only the last command of a pipeline.
- **Guardrail status:** Shipped with the fix: `ci-config.test.mjs` runs the real step text against a failing command and requires `bash` for every workflow step.

### 2026-12-22 — Local verification (base `8280b61b`)
- **Lane & model(s)** Standard, Codex solo.
- **Friction** Web lint and the focused runner both scheduled diff standards.
- **Root cause** Agent instructions and package scripts described overlapping checks.
- **Guardrail** Smart final plans include standards through web lint once. A regression fixture checks discovery and deferred work.

### 2026-12-22 — Issue #613 (T12–T22)
- **Lane & model(s):** `Delusional Perf` — Claude Opus, solo.
- **Friction / mistake observed:** Cheaper read policies made the first ledger page slower at 100,000 members (37 → 425 ms) while every 10,000-member result improved. The VM rebooted during `db:register`; checksums were written, catalogs were not, and the measurement databases in `/tmp` were gone.
- **Root cause:** A reusable plan guessed the size of a variable `LIMIT`, and the cheaper policies changed its choice of join. Work stayed uncommitted for hours.
- **Guardrail proposal:** None (one-off). The scale comparison is now written into the [helper rules](architecture.md#design-principles-yagni-kiss-dry). Commit a registered migration as soon as its catalog exists.

### 2026-12-22 — Issue #613 (T0–T10)
- **Lane & model(s):** `Delusional Perf` — Claude Opus, solo, with a separate reviewer thread.
- **Friction / mistake observed:** A performance capture never started because `package.json` changed without the lockfile, and the wait loop hid it: `pgrep -f` matched its own command line. The first DEV pool workload sent bursts that overloaded DEV before its rate was reduced.
- **Root cause:** The exit code of a background job was not read before waiting for its result, and the workload was not tried at a low rate first.
- **Guardrail proposal:** None (one-off). Wait on a saved PID or a background task and read its exit code; try a DEV workload with one round first.

### 2026-12-21 — PRs #230, #232, #234, #233, #231 (`#227`, `#228`, `#229`)
- **Lane & model(s):** Standard — Claude Opus lead; one Claude Sonnet 5.6 thread per PR; sequential merges.
- **Friction / mistake observed:** Branch claims predated postgres.js 4 and Vitest 5; moving Admin checks into the transaction dropped the `platform_admin_denied` telemetry; new `lower()` search indexes cannot serve member search under RLS; #233's CI failed once on a `/proc` read race in `checks-changed.test.mjs`; the lead reported a staff-role regression that `develop`'s error filter disproved.
- **Root cause:** Old green results were reused after dependency upgrades; behavior carried by guards was not listed before removing them; index use was not checked as the runtime role; the lead read one layer of the error path instead of the whole path.
- **Guardrail status:** Shipped: Admin route inventory test (#234), auth failure category test (#230), race fix (#233). **Proposed, awaiting owner approval:** make CI fail when regenerated SQL catalogs differ from the committed ones, instead of only printing the diff.
