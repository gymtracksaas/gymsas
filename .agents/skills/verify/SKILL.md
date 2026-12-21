---
name: verify
description: Select and run the right local Gymtrack checks before pushing so CI stays fast and green. Use before pushing, opening an MR, or claiming a change works.
---

# Verify Gymtrack changes

1. **Preview first (free):** Run `pnpm run doctor` for offline readiness and `node scripts/dev/checks-changed.mjs --plan` to inspect selected tests, lint/typecheck commands, browser recommendations, and docs impact.
2. **Run selected checks + lint before every push:** Run `pnpm checks:changed --with-lint`. Pass `--test <path>` to override selection and `--name "<regex>"` to focus cases. Note that `--with-lint` runs **only selected checks** — on docs-only diffs it selects 0 tests and skips lint/types/builds, so explicitly verify Markdown links, anchors, commands, and policy consistency.
3. **Check test delta and dead exports:** Run `pnpm test:delta` (advisory check for the [Testing Keep Bar](../../../docs/TESTING.md)) when adding or editing tests, and `pnpm knip` when deleting or refactoring exports.
4. **Escalate only for touched boundaries:**
   - **SQL, RLS, grants, or business-table API changes:** Run `pnpm test:database` (disposable PostgreSQL 17).
   - **UI, session, or user-journey changes:** Run the relevant browser journey with `pnpm qa:journeys --ephemeral-ports --project=<project> <spec>`. Pass `--parallel-builds` when both API and web builds are stale. `REVIEW` entries in `--plan` recommend selectors without running them.
   - **Hot-path SQL, RLS, or write-path changes:** Run [`pnpm perf:database`](../../../docs/agents/testing.md#database-performance-baseline) on base and head with the same `GYMTRACK_PERF_ANCHOR`, and compare `EXPLAIN (ANALYZE, BUFFERS)` planning and buffer totals. Follow fast benchmark discipline: validate harness JSON/plan truncation on a quick 500-row smoke run first, run 1 paired check before queuing repeats, and reserve `/home/ubuntu/.local/bin/heavy` for Postgres/Playwright (never wrap fast lint/typecheck/unit specs in `heavy`).
   - **Regressions:** Run [`pnpm qa:prove`](../../../tests/e2e/README.md#prove-an-application-regression) with one test, the expected assertion, and base vs head revisions.
5. **Protect host resources, CI minutes & know local vs hosted scope:**
   - Never run full local suites (`pnpm check`, `pnpm check:api`, `pnpm check:web`) or the full 4-shard Playwright suite locally just because implementation finished—keep full suites in CI unless diagnosing a wider failure. On simple docs/copy changes, run lint/standards/link checks and recommend going straight to CI.
   - If a local prerequisite (Docker/PG17, Playwright, `.env.dev`) is missing on a teammate's machine, fall back to the checks that can run, report any skipped required check explicitly as `Not run locally — missing <prereq>`, and include a 1-line setup heads-up (never fake a pass).
   - Keep work-in-progress MRs as **Draft** — draft pushes do not automatically dispatch CI. **Do not run iterative `--no-report` full CI loops on Draft MRs:** validate locally first, rebase on `develop`, finish self-review, and mark the MR **Ready** before running `pnpm ci:run --mr <iid> --watch` once (pass `--with-browser` when changing browser journeys, since feature-MR `run_browser` defaults to `false`; use `--no-report` only for an explicit standalone draft evidence need).
   - Default to Avrea; do not pass `--provider blacksmith` while Avrea is below 80% of its monthly free allowance (switch only at/above 80% or for failover).
   - The hosted CI planner independently classifies the full diff: Markdown under `docs/`, `.agents/`, `.agent/`, `.claude/`, and `.cursor/` skips managed runners; recognised app/test paths run their selected stages; unknown paths fail closed to the full profile.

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
