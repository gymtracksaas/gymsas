---
name: fix-bug
description: Diagnose a Gymtrack bug, prove the root cause on the real boundary, and land a minimal fix. Use when investigating errors, regressions, or broken behavior.
---

# Fix a Gymtrack bug

1. **Check symptom, official docs, live telemetry (when hosted), and intent first:** Consult the [Debugging quick map](../../../docs/agents/testing.md#debugging-quick-map), check [official docs-first](../workflow/SKILL.md#2-official-docs-first-and-teammate-fallback) when framework or platform behavior is involved, and run `git log` / `git blame` on the affected path to verify the behavior is a defect and not a load-bearing security or isolation guard. For hosted DEV/PROD errors, regressions, or latency, check [Grafana](../../../docs/observability/grafana-agent.md) (API metrics, completion logs, Tempo DB span waterfalls), [Sentry](../../../docs/observability/sentry-agent.md) (browser/Next.js errors and Web Vitals spans), and [Supabase](../../../docs/observability/supabase-agent.md) (read-only `pg_stat_statements`, Performance/Security Advisors, Postgres/Auth logs) using the first available path: MCP -> CLI -> [`pnpm env:run`](../../../AGENTS.md#env-variables) (DEV) or `.env.prod` token fallback; if none are available on the machine, note that live telemetry is unavailable with a 1-line setup heads-up and proceed with local reproduction.
2. **Reproduce on the real boundary first:** Capture a failing reproduction through the actual changed boundary (focused unit/HTTP test, `pnpm test:database`, or `pnpm qa:journeys`) before editing application code. Never test a duplicate mock object or print secrets while debugging. For latency or throughput defects, first separate SQL planning/execution time, pool-admission wait (`max: 4`) and `organization_mutex` wait using tracing spans and `EXPLAIN (ANALYZE, BUFFERS)`; do not rewrite queries until the slow part is known.
3. **Fix the root mechanism, not a caller band-aid:** Apply the smallest clean fix at the root cause. Do not bundle unrelated refactors, weaken guards/assertions, or silence errors with empty catches or retries.
4. **Prove before vs after:**
   - For browser or user-journey regressions, run [`pnpm qa:prove`](../../../tests/e2e/README.md#prove-an-application-regression) with one test, the expected assertion, and base vs head revisions.
   - For API, DB, or unit defects, capture failing-before and passing-after output on the focused test.
   - For performance defects, capture matched before/after measurements on the same host: [`pnpm perf:database`](../../../docs/agents/testing.md#database-performance-baseline) with `EXPLAIN (ANALYZE, BUFFERS)`, `GYMTRACK_PERF_JOURNEY=1` browser journeys, or alternating k6 smoke runs (validate the 500-row smoke JSON first, run 1 pair before repeats, and reserve `heavy` for Postgres/Playwright).
5. **Apply the [Testing Keep Bar](../../../docs/TESTING.md):** Proof of a fix is not automatically a permanent CI test. Keep a permanent regression test only when TypeScript, schemas, lint, and existing tests would miss a future recurrence and it guards a hotfix-worthy or [Sacred Keep List](../../../docs/TESTING.md#sacred-keep-list) boundary. Prefer extending the nearest existing test file over creating a new file.

## Done when

- Exact root cause is identified and verified against affected callers.
- Before/after reproduction evidence is recorded.
- Local checks pass via the [verify skill](../verify/SKILL.md), with zero temporary debug logs or redundant tests left behind.
