---
name: verify
description: Select and run Gymtrack verification from focused checks through isolated database and browser proof.
---

# Verify Gymtrack changes

1. Run `pnpm run doctor` for offline readiness and `node scripts/dev/checks-changed.mjs --plan` to review the selected checks.
2. Run `pnpm checks:changed --with-lint`. Pass `--test <path>` to override selection and `--name "<regex>"` to focus cases.
3. Run `pnpm test:database` when SQL, authorization or database-facing behavior needs isolated PostgreSQL evidence.
4. Run the relevant browser journey with `pnpm qa:journeys --ephemeral-ports --project=<project> <spec>`. Use `--parallel-builds` to build both apps concurrently when both receipts are stale. The REVIEW entries in the plan recommend selectors without running them.
5. For a regression, use [`pnpm qa:prove`](../../../tests/e2e/README.md#prove-an-application-regression) with one test, the expected assertion and the base and head revisions.
6. Record exact commands, outcomes, evidence paths, skipped checks and the final source SHA in [MR evidence](../../../REVIEW.md).

`chromium-journey-mobile` covers `owner-journey.spec.ts`, `authenticated-interactions.spec.ts`, `admin-directory.spec.ts` and `frontend-screens.spec.ts` through Chromium emulation. Cash checkout runs in desktop `chromium-member-permissions`.

On the shared Linux VM, follow the host instructions and wrap heavy commands with `/home/ubuntu/.local/bin/heavy`. See the [verification decision table](../../../docs/agents/testing.md#choose-your-verification-path) for when to escalate to broader checks.
