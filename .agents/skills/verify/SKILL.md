---
name: verify
description: Select and run the right local Gymtrack checks before pushing so CI stays fast and green. Use before pushing, opening a PR, or claiming a change works.
---

# Verify Gymtrack changes

1. **Plan.** Run `pnpm verify:smart --plan` against the verified [GitHub target](../../../AGENTS.md#start-here). Append `--base <fetched-target-sha>` to every smart check when `origin/develop` is stale or points elsewhere. Before setup, use `node scripts/dev/checks-changed.mjs --smart --plan`. For a new environment or a failed prerequisite, run `pnpm run doctor`. Install only when dependencies are missing or stale.
2. **Edit** with `pnpm verify:smart --quick`, and target a case with `--test <path> --name "<regex>"` when useful.
3. **Finish** with one `pnpm verify:smart --final`. Here `--test` adds coverage. Resolve every `REVIEW` item. If no behavior test runs, add a relevant one or report the missing proof.
4. **Add the proof that the touched boundary needs:**

   | Change | Minimum local proof |
   |---|---|
   | Docs, copy or config | Applicable smart checks, `git diff --check`, and a manual check of links, anchors, commands and policy. One screenshot if visible copy changed |
   | Logic, API or web unit | `--final` with a non-zero test count |
   | SQL, RLS, grants, auth or business-table access | Also `pnpm test:database` on disposable PostgreSQL 17 |
   | UI, session or user journey | Also one focused `pnpm qa:journeys --ephemeral-ports --project=<project> <spec>`, and 1–2 real screenshots when the UI changed. Add `--parallel-builds` when both builds are stale |
   | Hot-path SQL, RLS or writes | Also [`pnpm perf:database`](../../../docs/agents/testing.md#database-performance-baseline) on base and head with the same `GYMTRACK_PERF_ANCHOR`. Compare `EXPLAIN (ANALYZE, BUFFERS)`. Start with a 500-row smoke run and one pair |
   | Regression fix | [`pnpm qa:prove`](../../../tests/e2e/README.md#prove-an-application-regression), or the focused test failing before and passing after |
   | Tests added or edited | Also `pnpm test:delta` ([Testing Keep Bar](../../../docs/TESTING.md)) |
   | Exports deleted or refactored | Also `pnpm knip` |

5. **Optional second look.** When the CLI is signed in, `pnpm --silent review:coderabbit` can [review the committed diff](../../../docs/agents/testing.md#optional-coderabbit-review). It replaces no check above.

## Limits

- **Full suites stay in CI.** Do not run `pnpm check`, `check:api`, `check:web` or all Playwright shards locally unless you diagnose a wider failure.
- **Browser tests do not run on pull requests into `develop`.** They run for `main` and once a day, so a UI or session change needs its local journey before merge.
- **Draft pull requests also start CI.** Finish focused checks before you push.
- **One heavy command at a time.** Follow the host's instructions and use its `heavy` wrapper when it has one.
- **Missing prerequisite:** run what you can and [report the gap](../workflow/SKILL.md#2-official-docs-first-and-teammate-fallback). Never fake a pass.
- **Reuse a final run** for review and shipping only while source (untracked edits included), base, toolchain, dependencies, configuration, outputs and environment are the same. If unsure, run it again.

## Boundary evidence checklist

- **Changed UI journeys:** on desktop and narrow mobile, check direct entry, refresh, keyboard focus and the changed loading, empty, error and denied states ([UI-UX.md](../../../docs/UI-UX.md#verify-and-hand-off)). `playwright.config.ts` lists which specs each project runs.
- **Changed business data access, API-only included:** prove allow and deny under the real role and site as `gymtrack_runtime`, and the stored state after a denied write.
- **High-traffic screens (Dashboard, Register, Staff, Caisse) or a new client package:** run `screen-requests.spec.ts` to keep the request and SQL budgets. For a new client dependency, compare a [bundle snapshot](../../../docs/agents/testing.md#web-bundle-comparisons).
- **Changed HTTP contracts:** run `pnpm check:contract` and compare the response with OpenAPI and the web `ResponseValidator`.

The [verification paths](../../../docs/agents/testing.md#choose-your-verification-path) say what each kind of proof does and does not show.

## Done when

- Every touched boundary has its minimum proof and checklist items, or a named blocker.
- Commands, results, test counts, evidence paths, skipped checks with reasons and the final `HEAD` SHA are recorded for the PR. Local, CI and live evidence stay separate.
