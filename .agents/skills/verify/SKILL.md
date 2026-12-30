---
name: verify
description: Select and run safe local Gymtrack code quality and performance checks, and report the proof that did not run. Use before pushing, opening a PR, or claiming a change works.
---

# Verify Gymtrack changes

The [local verification rule](../../../AGENTS.md#local-verification) decides what may run. By default, check code quality and performance only: static checks, the diff and isolated pure unit tests. Apps, servers, builds, browsers, screenshots, HTTP or database tests, external services and benchmarks need the owner's explicit request for that activity. A UI edit, or a request to "verify" or "test", is not that request. The [DEV migration steps](../safe-migration/SKILL.md) of your own pull request need none.

1. **Plan.** Run `pnpm verify:smart --plan` against the verified [GitHub target](../../../AGENTS.md#start-here). Pass `--base <fetched-target-sha>`. Without installed dependencies, use `node scripts/dev/checks-changed.mjs --smart --plan`. The plan only lists checks.
2. **Select safe checks by hand.** Do not run `verify:smart --quick` or `--final` automatically: they can start builds, databases, browsers or subprocesses. Read a test and its imports before running it; skip it when it starts any of these.
3. **Run what the change needs:**

   | Change | Default local checks |
   |---|---|
   | Any | `git diff --check`, a review of the diff and `pnpm lint:standards` |
   | Docs, copy or config | `pnpm docs:check` for docs, and a manual check of links, commands and policy |
   | API or web code | `pnpm lint:api` and `pnpm typecheck:api`, or `pnpm lint:web:changed` and `pnpm typecheck:web`, plus the focused isolated unit files: `pnpm checks:changed --test <path> --name "<regex>"` |
   | HTTP contract | Also `pnpm check:contract`, and compare the response with OpenAPI and the web `ResponseValidator` |
   | SQL, RLS, grants, queries or screen requests | Review against the [performance rules](../../../CODE-STANDARDS.md#3-performance-by-default): calls, transactions, indexes, row bounds and policy shape |
   | Tests added or edited | Also `pnpm lint:tests` and `pnpm test:delta` ([Testing Keep Bar](../../../docs/TESTING.md)) |
   | Exports deleted or refactored | Also `pnpm knip` |

4. **Report the rest and continue.** Resolve each plan `REVIEW` item by inspection, or list it as `Not run: <check>, <what stays unproven>`. Do not ask for routine permission to run it. A missing proof still blocks where a [CI](../../../docs/ci-cd.md#checks-and-merge-gate), [SQL](../safe-migration/SKILL.md) or [release](../../../docs/production/rollout.md#automated-release) gate requires it.

## Only on explicit request

Run only the activity the owner named:

| Activity | Command |
|---|---|
| Smart verification | `pnpm verify:smart --quick` or `--final`, only when the owner also requested every build, database or browser job in its plan |
| Database acceptance | `pnpm test:database` on disposable PostgreSQL 17 |
| Browser journey or screenshots | One focused `pnpm qa:journeys --ephemeral-ports --project=<project> <spec>`. Add `--parallel-builds` when both builds are stale |
| Regression proof in a browser | [`pnpm qa:prove`](../../../tests/e2e/README.md#prove-an-application-regression) |
| Benchmark | [`pnpm perf:database`](../../../docs/agents/testing.md#database-performance-baseline) on base and head with the same `GYMTRACK_PERF_ANCHOR`. Start with a 500-row smoke run and one pair |
| Bundle size | A [bundle snapshot](../../../docs/agents/testing.md#web-bundle-comparisons) |
| CodeRabbit | `pnpm --silent review:coderabbit` [sends the committed diff](../../../docs/agents/testing.md#optional-coderabbit-review) to an outside service |

## Limits

- **Full suites stay in CI.** Do not run `pnpm check`, `check:api`, `check:web` or all Playwright shards locally.
- **Browser tests do not run on pull requests into `develop`.** They run for `main` and once a day. State this gap for a UI or session change.
- **Draft pull requests also start CI.** Finish the safe checks before you push.
- **One heavy command at a time.** Follow the host's instructions and use its `heavy` wrapper when it has one.
- **Missing prerequisite:** run what you can and [report the gap](../workflow/SKILL.md#2-official-docs-first-and-teammate-fallback). Never fake a pass.
- **Reuse a result** only while source (untracked edits included), base, toolchain, dependencies, configuration and environment are the same.

## Boundary evidence checklist

Inspect these in the code. Runtime proof comes from CI or an explicitly requested run; otherwise report it as not run.

- **Changed UI journeys:** direct entry, refresh, keyboard focus, narrow mobile layout and the changed loading, empty, error and denied states ([UI-UX.md](../../../docs/UI-UX.md#verify-and-hand-off)).
- **Changed business data access, API-only included:** allow and deny under the real role and site as `gymtrack_runtime`, and the stored state after a denied write.
- **High-traffic screens (Dashboard, Register, Staff, Caisse) or a new client package:** the request and SQL budgets in `screen-requests.spec.ts`, and the client bundle cost.
- **Changed HTTP contracts:** the API response, OpenAPI and the web `ResponseValidator` agree.

The [verification paths](../../../docs/agents/testing.md#choose-your-verification-path) say what each kind of proof does and does not show.

## Done when

- Every touched boundary has its default checks and inspected checklist items, and unrun proof is named.
- Commands, results, test counts, any evidence paths, skipped checks with reasons and the final `HEAD` SHA are recorded for the PR. Local, CI and live evidence stay separate.
