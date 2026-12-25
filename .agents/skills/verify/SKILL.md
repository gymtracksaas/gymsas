---
name: verify
description: Select and run the right local Gymtrack checks before pushing so CI stays fast and green. Use before pushing, opening an MR, or claiming a change works.
---

# Verify Gymtrack changes

1. **Plan** against the verified [GitHub target](../../../AGENTS.md#start-here). When `origin/develop` is stale or points elsewhere, append `--base <fetched-target-sha>` to each smart check. Start with `pnpm verify:smart --plan`. Before setup use `node scripts/dev/checks-changed.mjs --smart --plan`. Run `pnpm run doctor` for a new environment or prerequisite failure. Install only for missing or stale dependencies.
2. **Edit** with `pnpm verify:smart --quick`, optionally targeting `--test <path> --name "<regex>"`. **Finish** with one `pnpm verify:smart --final` (the default). Here `--test` adds coverage. Inspect REVIEW items and complete required boundary checks. Verify Markdown links, anchors, commands and policy manually. If no behavior test runs, add a relevant test selection or report missing proof.
   - Reuse final evidence across review and ship only if source including untracked edits, base, toolchain, dependencies, configuration, outputs and environment still match. If uncertain, rerun. Record commands, test counts, timings and cache hits. Keep CI and live acceptance separate.
3. **Check test delta and dead exports:** Run `pnpm test:delta` (advisory check for the [Testing Keep Bar](../../../docs/TESTING.md)) when adding or editing tests, and `pnpm knip` when deleting or refactoring exports.
4. **Escalate only for touched boundaries:**
   - **SQL, RLS, grants, or business-table API changes:** Run `pnpm test:database` (disposable PostgreSQL 17).
   - **UI, session, or user-journey changes:** Run the relevant browser journey with `pnpm qa:journeys --ephemeral-ports --project=<project> <spec>`. Pass `--parallel-builds` when both API and web builds are stale. `REVIEW` entries in `--plan` recommend selectors without running them.
   - **Hot-path SQL, RLS, or write-path changes:** Run [`pnpm perf:database`](../../../docs/agents/testing.md#database-performance-baseline) on base and head with the same `GYMTRACK_PERF_ANCHOR`, and compare `EXPLAIN (ANALYZE, BUFFERS)` planning and buffer totals. Follow fast benchmark discipline: validate harness JSON/plan truncation on a quick 500-row smoke run first, run 1 paired check before queuing repeats, and coordinate heavy jobs once per host guidance.
   - **Regressions:** Run [`pnpm qa:prove`](../../../tests/e2e/README.md#prove-an-application-regression) with one test, the expected assertion, and base vs head revisions.
5. **Optional second look:** When the CLI is signed in, `pnpm --silent review:coderabbit` can [review the committed diff](../../../docs/agents/testing.md#optional-coderabbit-review) before a push. It proves no behavior and replaces no check above. Skip it when it is unavailable.
6. **Protect host resources, CI minutes & know local vs hosted scope:**
   - Never run full local suites (`pnpm check`, `pnpm check:api`, `pnpm check:web`) or the full 4-shard Playwright suite locally just because implementation finished—keep full suites in CI unless diagnosing a wider failure. On simple docs/copy changes, run applicable smart and link checks and recommend going straight to CI.
   - If a local prerequisite (PostgreSQL 17, Playwright, or a DEV key from [Infisical or `.env.dev`](../../../AGENTS.md#env-variables)) is missing on a teammate's machine, fall back to the checks that can run, report any skipped required check explicitly as `Not run locally — missing <prereq>`, and include a 1-line setup heads-up (never fake a pass).
   - Draft pull requests also trigger GitHub Actions. Complete focused checks before pushing.
   - GitHub Actions validates every pull request and push to `develop` and `main` on standard `ubuntu-24.04` runners. Browser tests run only for `main` and once a day on `develop`, so a UI or session change needs its local browser journey before merge.

## Boundary evidence checklist

- **Changed UI journeys:** Exercise the integrated flow on desktop and narrow mobile via 1 focused journey or local dev preview, checking direct entry/refresh, keyboard focus, and changed loading/empty/error/denied states, and attach **1–2 real screenshots** of the changed screen as visual proof ([UI-UX.md](../../../docs/UI-UX.md#verify-and-hand-off)).
- **Changed business data access (including API-only):** Prove allow and deny under the actual role and site (`gymtrack_runtime`), including persisted state after denied mutations where relevant.
- **High-traffic web screens (Dashboard, Register, Staff, Caisse) or new client packages:** Run `screen-requests.spec.ts` to confirm request and SQL budgets stay green (zero extra `getContext()` reads, idle polls, or prefetch waterfalls), and compare a [bundle snapshot](../../../docs/agents/testing.md#web-bundle-comparisons) (`pnpm --filter web analyze --snapshot <name>`) when adding a client dependency.
- **Changed HTTP contracts:** Run `pnpm check:contract` explicitly and verify the changed response shape against OpenAPI and the web consumer's `ResponseValidator`.

`chromium-journey-mobile` covers `owner-journey.spec.ts`, `authenticated-interactions.spec.ts`, `admin-directory.spec.ts`, `frontend-screens.spec.ts`, `screen-requests.spec.ts`, `cash-checkout.spec.ts`, `roles-staff.spec.ts` and `member-list.spec.ts` through Chromium emulation; every member-permissions journey also runs in desktop `chromium-member-permissions`.

On the shared Linux VM, follow the host instructions and wrap heavy commands with `/home/ubuntu/.local/bin/heavy`. See the [verification decision table](../../../docs/agents/testing.md#choose-your-verification-path) for escalation rules.

## Done when

- Every touched surface passed its minimum required local path and applicable boundary checklist items (or has a named blocker).
- Exact commands, outcomes, evidence paths, skipped checks with reason, and final `HEAD` SHA are recorded for [MR evidence](../../../REVIEW.md).
