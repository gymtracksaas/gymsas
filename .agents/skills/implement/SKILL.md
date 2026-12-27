---
name: implement
description: Analyze a Gymtrack issue and implement the smallest vertical slice without over-engineering. Use when starting a feature, enhancement, or code change.
---

# Implement a Gymtrack slice

1. **Claim, then scope.** [Claim the issue](../../../docs/agents/workflow.md#claim-the-issue-first) with `pnpm issue:start <number>` and work in its worktree. Complete [intake](../workflow/SKILL.md#stage-1-intake), including the call/query budget. The target is `0` extra HTTP calls and `0` extra transactions. Read [CODE-STANDARDS.md](../../../CODE-STANDARDS.md) and the [API](../../../apps/api/AGENTS.md) or [Web](../../../apps/web/AGENTS.md) guide. Use the [docs-first lookup](../workflow/SKILL.md#2-official-docs-first-and-teammate-fallback) for framework or platform behavior.
2. **Trace before writing.** Inspect callers, contracts and tests. Run `git blame` on a defensive guard before you change or remove it.
3. **Keep it minimal.** Extend the nearest helper, validator, mapper or transaction wrapper. Add no abstraction, flag or package for a single caller, and no unrelated cleanup.
4. **Hold the boundaries:**
   - **Access:** authorize first. Never trust a submitted organization, site or role ID as entitlement. Keep protected database work on the `tx` from `withIdentity`, `withIdentityWrite`, `withCustomerRead` or `withCustomerWrite`, under `gymtrack_runtime`.
   - **Contracts:** treat external input as `unknown` and keep explicit input and output allowlists. Update the OpenAPI YAML, API and web `ResponseValidator` together, then run `pnpm check:contract`. Keep money exact, and site-local dates separate from UTC timestamps.
   - **Stack:** the API is NestJS ESM/NodeNext, so use `.js` relative imports and dependency tokens that exist at runtime. The web is Next.js with `src/proxy.ts`, `import "server-only"` and `cache: "no-store"`.
   - **Types and React:** model states with discriminated unions and handle async failures explicitly. Do not use `useEffect` for derived state or event work. Compose small components instead of adding boolean props.
   - **Performance and SQL:** read and apply the [performance rules](../../../CODE-STANDARDS.md#3-performance-by-default) before touching a query, policy, transaction, list or screen request. Check hot-path SQL by reading its plan shape, indexes and row bounds. Benchmark only when the owner explicitly requests it.
5. **Test the logic.** Cover the normal path, invalid input, denied access and recovery in focused unit tests. Extend existing test files. When a changed boundary needs an HTTP, database or browser test, write or update it for CI and report it as not run, following the [local verification rule](../../../AGENTS.md#local-verification). Keep a permanent test only when it passes the [Testing Keep Bar](../../../docs/TESTING.md); delete temporary proof.
6. **Review and sync docs.** Run the [two-pass self-review](../../../docs/agents/workflow.md#two-pass-self-review), remove speculative fallbacks and wrapper layers, and update the docs named by the [docs impact map](../../../docs/agents/workflow.md#docs-impact-trigger-map).

## Done when

- The diff stays inside the slice, with no debug logs, explanatory code comments, or unreasoned `any` or suppressions.
- Every applicable surface is checked, or its unrun proof is named, with the [verify skill](../verify/SKILL.md) and its [boundary checklist](../verify/SKILL.md#boundary-evidence-checklist).
- Owning docs are updated, or `None` is justified in `## Docs impact`.
