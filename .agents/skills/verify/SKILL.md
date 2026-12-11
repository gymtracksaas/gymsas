---
name: verify
description: Select and run the right local Gymtrack checks before pushing so CI stays fast and green. Use before pushing, opening an MR, or claiming a change works.
---

# Verify Gymtrack changes

1. **Preview first (free):** Run `pnpm run doctor` for offline readiness and `node scripts/dev/checks-changed.mjs --plan` to inspect selected tests, lint/typecheck commands, browser recommendations, and docs impact.
2. **Run focused checks + lint before every push:** Run `pnpm checks:changed --with-lint`. Pass `--test <path>` to override selection and `--name "<regex>"` to focus cases. This catches lint, typecheck, `pnpm lint:standards`, `pnpm lint:tests`, `pnpm check:contract`, and changed unit tests locally before spending CI minutes.
3. **Check test delta and dead exports:** Run `pnpm test:delta` when adding or editing tests (enforce the [Testing Keep Bar](../../../docs/TESTING.md)) and `pnpm knip` when deleting or refactoring exports.
4. **Escalate only for touched boundaries:**
   - **SQL, RLS, grants, or business-table API changes:** Run `pnpm test:database` (disposable PostgreSQL 17).
   - **UI, session, or user-journey changes:** Run the relevant browser journey with `pnpm qa:journeys --ephemeral-ports --project=<project> <spec>`. Pass `--parallel-builds` when both API and web builds are stale. `REVIEW` entries in `--plan` recommend selectors without running them.
   - **Regressions:** Run [`pnpm qa:prove`](../../../tests/e2e/README.md#prove-an-application-regression) with one test, the expected assertion, and base vs head revisions.
5. **Protect CI runner minutes:** Keep full suites (`pnpm check`, `pnpm check:api`, `pnpm check:web`) in CI unless diagnosing a wider failure. Keep work-in-progress MRs as **Draft** until local `pnpm checks:changed --with-lint` is green (draft pushes consume 0 CI minutes).

`chromium-journey-mobile` covers `owner-journey.spec.ts`, `authenticated-interactions.spec.ts`, `admin-directory.spec.ts` and `frontend-screens.spec.ts` through Chromium emulation. Cash checkout runs in desktop `chromium-member-permissions`.

On the shared Linux VM, follow the host instructions and wrap heavy commands with `/home/ubuntu/.local/bin/heavy`. See the [verification decision table](../../../docs/agents/testing.md#choose-your-verification-path) for escalation rules.

## Done when

- Every touched surface passed the minimum required local path (or has a named blocker).
- Exact commands, outcomes, evidence paths, skipped checks with reason, and final `HEAD` SHA are recorded for [MR evidence](../../../REVIEW.md).
