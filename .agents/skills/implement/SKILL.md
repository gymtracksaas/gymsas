---
name: implement
description: Analyze a Gymtrack issue and implement the smallest vertical slice without over-engineering. Use when starting a feature, enhancement, or code change.
---

# Implement a Gymtrack slice

1. **Scope and budget before editing:** Inspect `git status`, current branch, and the issue acceptance criteria. Read [CODE-STANDARDS.md](../../../CODE-STANDARDS.md) and the relevant app guide ([API](../../../apps/api/AGENTS.md) / [Web](../../../apps/web/AGENTS.md)). State the user-visible outcome, exact files/boundaries in scope, **3-number call/query budget** (target `0` new HTTP calls, `0` extra DB transactions, and the exact index/seek-cursor/projection handling 10k/100k rows), and what stays out of scope (no unrelated cleanup, no CI/runner churn).
2. **Trace before writing:** Inspect existing callers, contracts, tests, and `git blame` on any defensive guard before changing or removing it.
3. **Keep it minimal (KISS, YAGNI, Rule of Three):** Extend the nearest existing helper, validator, mapper, or transaction wrapper instead of creating a parallel path. Do not introduce generic abstractions, config flags, or new packages for a single caller.
4. **Enforce Gymtrack boundaries:**
   - **Auth & tenancy:** Authorize first. Never trust submitted org/site/role IDs as entitlement. Keep protected DB work on the `tx` from `withIdentity` / `withIdentityWrite` / `withCustomerRead` / `withCustomerWrite` under `gymtrack_runtime`.
   - **Contracts & precision:** Treat external inputs as `unknown`, keep explicit input/output allowlists (`toMember` pattern), and update OpenAPI YAML + `pnpm check:contract` + web `ResponseValidator` together. Use exact bigint/decimal money and site-local dates vs UTC timestamps.
   - **Stack rules:** API uses NestJS 12 ESM/NodeNext (`.js` relative imports; decorator DI tokens must exist at runtime, not only as erased type imports). Web uses Next.js 16 (`src/proxy.ts`, `import "server-only"`, `cache: "no-store"`, read `node_modules/next/dist/docs/` before assuming Next APIs).
   - **TypeScript & React quality:** Model explicit business/result states with discriminated unions, prefer inference over redundant annotations, handle async failures explicitly, and avoid clever generics. Avoid `useEffect` for derived state or event-driven work, and compose small components instead of boolean-prop explosion.
   - **Performance & DB safety:** Target one request and one short identity-bound `tx` per action. No N+1 loops, no request waterfalls, no `setInterval` polling, no `"use cache"` or `revalidatePath("/", "layout")`, no redundant `getContext()`, and no deep `OFFSET` scans. Keep `max: 4` / `prepare: false` / `fetch_types: false` (`to_jsonb(...)` for raw-SQL arrays), route heavy reads through `ReadAdmission`, map `57014` timeouts to `503`, wrap RLS `current_setting(...)` in `(SELECT ...)`, reference each RLS table once, omit `RETURNING` on RLS inserts when client IDs/`now()` suffice, keep `organization_mutex` before `FOR UPDATE` locks, preserve `dashboard_cash_*` projections and Caisse seek pagination, and prove hot-path SQL with `pnpm perf:database` + `EXPLAIN (ANALYZE, BUFFERS)` ([performance rules](../../../CODE-STANDARDS.md#3-performance-by-default)).
5. **Vertical-slice tests (Red -> Green -> Refactor):** Prove behavior at the real boundary (happy path, invalid input, unauthorized/cross-tenant denial, failure/recovery). Follow the [Testing Keep Bar](../../../docs/TESTING.md): extend existing test files first and keep a permanent test only when it provides **non-redundant detection AND** guards either a hotfix-worthy failure or a [Sacred Keep List](../../../docs/TESTING.md#sacred-keep-list) boundary; delete temporary proof tests otherwise.
6. **Self-review, anti-slop pass & docs sync:** Run the solo 4-lens pass (Reuse, Quality, Efficiency, Altitude) in [workflow.md](../../../docs/agents/workflow.md#2-implement-one-vertical-slice), strip speculative fallbacks, redundant wrapper layers, dead props, and boilerplate outside the slice, and update affected owning docs in the same MR per the [docs impact trigger map](../../../docs/agents/workflow.md#docs-impact-trigger-map).

## Done when

- Changes stay strictly inside the stated slice with zero debug logs, explanatory code comments, or unreasoned `any`/suppressions.
- All applicable surfaces (callers, identity/roles, state transitions, contracts, UI/a11y) are verified using the [verify skill](../verify/SKILL.md) and its [boundary evidence checklist](../verify/SKILL.md#boundary-evidence-checklist).
- Affected owning docs are updated (or `None` justified for `## Docs impact`).
