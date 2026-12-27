---
name: fix-bug
description: Diagnose a Gymtrack bug, prove the root cause with code-level evidence, and land a minimal fix. Use when investigating errors, regressions, or broken behavior.
---

# Fix a Gymtrack bug

1. **Understand the symptom and the intent.**
   - Start with the [debugging quick map](../../../docs/agents/testing.md#debugging-quick-map). Use the [docs-first lookup](../workflow/SKILL.md#2-official-docs-first-and-teammate-fallback) for framework or platform behavior.
   - Run `git log` and `git blame` on the path. Confirm that the behavior is a defect and not a security or isolation guard.
   - Trace the failure in the code first. When the owner asks for hosted telemetry, read [Grafana](../../../docs/observability/grafana-agent.md) (API metrics, logs, traces), [Sentry](../../../docs/observability/sentry-agent.md) (browser and Next.js errors) or [Supabase](../../../docs/observability/supabase-agent.md) (statements, advisors, logs), read-only.
2. **Reproduce in an isolated pure unit test** before editing application code, when the defect allows it. Do not test a duplicate mock or print secrets. If only a running app, browser or database can show the defect, follow the [local verification rule](../../../AGENTS.md#local-verification): trace the exact code path, mark the cause as unconfirmed at runtime and continue. For latency, inspect SQL shape, indexes, call count, pool use (`max: 4`) and `organization_mutex` scope in the code.
3. **Fix the root cause** with the smallest change. Do not bundle refactors, weaken guards or assertions, or hide errors with empty catches or retries.
4. **Prove before and after** with the same focused unit test, failing before and passing after. Use these only when the owner explicitly requests that activity:
   - **Browser journey:** [`pnpm qa:prove`](../../../tests/e2e/README.md#prove-an-application-regression) with one test, the expected assertion and both revisions.
   - **API HTTP or database:** the same focused test on both revisions.
   - **Performance:** matched measurements on one host, with [`pnpm perf:database`](../../../docs/agents/testing.md#database-performance-baseline), `GYMTRACK_PERF_JOURNEY=1` journeys or alternating k6 smoke runs. Check a 500-row smoke run and one pair before you repeat.
5. **Decide what stays.** Proof of a fix is not automatically a permanent test. Apply the [Testing Keep Bar](../../../docs/TESTING.md) and the [Sacred Keep List](../../../docs/TESTING.md#sacred-keep-list), and prefer extending an existing file.

## Done when

- The root cause is identified and checked against every affected caller.
- Before and after evidence is recorded, or the runtime proof that did not run is named.
- The [verify skill](../verify/SKILL.md) checks pass, with no debug logs or redundant tests left.
