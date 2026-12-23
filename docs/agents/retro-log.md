# Agent self-improvement retro log

Rolling ledger of recent non-trivial Gymtrack tasks used by the [workflow skill](../../.agents/skills/workflow/SKILL.md#stage-7-self-recognition-and-self-improvement-mini-retro) to spot recurring mistakes and turn them into small, permanent guardrails without bloating `AGENTS.md`.

## Rules

- **Strict cap: 20 newest entries.** When adding entry #21, delete the oldest entry so this file stays compact and fast to scan.
- **Facts before conclusions:** Record exact MR/issue/SHA, observed friction (or `None`), honest root cause, and a concrete guardrail proposal. Never fabricate counts, timings, or coverage.
- **Anti-bloat threshold:**
  - **One-off friction:** record `Guardrail proposal: None (one-off)` and change no shared rule.
  - **Recurring pattern (2+ entries with the same root cause) or a high-impact security/DB/CI bug:** propose **one smallest reversible fix** (automated diff guard or test first; 1-line doc/skill rule only when automation cannot express it) and **wait for owner approval** before applying.

## Entries (newest first)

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

### 2026-12-21 — Dependabot and GitHub security hardening
- Simple lane, Composer. No application or database calls.
- Added Dependabot, CODEOWNERS, SECURITY.md, dependency review, and CodeQL; documented main vs develop update targets.
- Gitleaks history scan: 38 heuristic hits, all classified benign test/fixture/checksum content.
- Guardrail proposal: None (one-off).

### 2026-12-21 — Retire legacy CI
- Standard lane, Codex. No additional app calls or queries.
- Removed external automation and moved the release guard to GitHub.
- Verified both release ref checks and isolated browser deadlines locally.
- Keep deployment evidence separate from passing validation.

### 2026-12-21 — GitHub Actions migration (base 41c710d8)
- Standard lane, Codex. No application request changes.
- ARM64 publication failed after image verification.
- GHCR reported unknown blob. Retrying the failed job published the manifest.
- Guardrail proposal: None (one-off).

### 2026-12-19 — MR !335 / #214 → #227 (`e980762c`, `20261219090000_dashboard_cash_projection.sql`)
- **Lane & model(s):** `Delusional Perf` — multi-model
- **Friction / mistake observed:** 3 bare `current_setting('gymtrack.auth_user_id', true)` calls slipped into the new `dashboard_cash_*` `FOR SELECT` RLS policies even after `20261217140000` fixed InitPlan across older tables.
- **Root cause:** The RLS InitPlan rule existed only as prose in docs/skills with no automated diff check on new SQL migrations.
- **Guardrail status:** **Approved & shipped in MR !340 (`#226`)** — added `sqlMigrationGuardViolations` in [check-diff-standards.mjs](../../scripts/dev/check-diff-standards.mjs); opened forward-only follow-up `#227`.

### 2026-12-19 — Branch `perf/214` (`4855686a`, `#214` / `#215`)
- **Lane & model(s):** `Delusional Perf` — OpenCode multi-subagent (`I1`–`I4`, `R1`–`R4`)
- **Friction / mistake observed:** Unbounded 8-subagent fan-out grew to 1,402 items / 58 runs, contended on the shared host heavy slot, and required manual interruption (`"ONCE THE IMPLIMENTATIO NAD VERIFICATION FINISH TELL ME / AND STOP"`).
- **Root cause:** Subagents and heavy browser/DB captures ran without a hard solo default, explicit user quota approval, or a fast 500-row smoke check before full benchmarks.
- **Guardrail status:** **Approved & shipped in MR !340 (`#226`)** — enforced solo-by-default with user confirmation before spawning threads, no blind local heavy runs, and 500-row benchmark smoke checks.

### 2026-12-18 — MR !333 (`323bc5e8`, `#206` / `#207`–`#222`)
- **Lane & model(s):** `Standard` / `Delusional Perf` — Claude Opus + Antigravity Gemini + Codex review
- **Friction / mistake observed:** Required 4 rounds of independent review HOLDs (`F-01`–`F-18`); an internal self-review reported `APPROVED` by reading code without running tests; the owner had to manually copy-paste findings and merge prompts between threads on mobile.
- **Root cause:** Same-model self-review lacked two distinct checklists and real execution proof, and the workflow had no T3-native cross-model review handoff.
- **Guardrail status:** **Approved & shipped in MR !340 (`#226`)** — added 2-pass self-review, banned read-only verification claims, and added auto-suggested T3 cross-model review threads with `t3_thread_read` verdict pickup.

### 2026-12-17 — MR !331 & MR !332 (`d0a6229c` → `392517e4`, `#190`)
- **Lane & model(s):** `Delusional Perf` — Antigravity Gemini + Claude Opus
- **Friction / mistake observed:** Right after MR `!331` merged with green CI, live DEV hit tab-switch page reloads and Supabase Nano (`432 MB` RAM) swap thrashing (`715 MB` swap, 33 s stalls); MR `!332` first CI run also bounced on 3 stale tests not run locally.
- **Root cause:** Green isolated CI masked live DEV connection/pooling pressure and real browser tab-return behavior, and affected tests were not re-checked before pushing.
- **Guardrail status:** **Approved & shipped in MR !340 (`#226`)** — codified 4-slot Supavisor pool + no `setInterval` + no `prepare: true` in docs and `check-diff-standards.mjs`, and added mandatory Stage 6 live DEV reality checks.
