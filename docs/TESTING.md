# Test policy

This guide decides what belongs in permanent CI tests across `apps/web`, `apps/api`, `scripts` and `tests/e2e`, and how those tests must behave.

- What may run locally: [local verification](../AGENTS.md#local-verification). This policy covers which tests to write and keep. It never authorizes a runtime, browser, database or benchmark run.
- Which command to run: [testing commands](agents/testing.md).
- How to write and run browser journeys: [browser tests](../tests/e2e/README.md).
- Coding rules: [CODE-STANDARDS.md](../CODE-STANDARDS.md).

## Core rule: proof of a fix is not automatically a permanent CI test

Every bug fix or feature needs **proof** in the pull request's validation section. By default that is code evidence: static checks, a focused pure unit test, or the traced code path that explains the defect and the fix. A runtime reproduction, trace, SQL check or before/after screenshot is added only when the owner asks for that activity. Otherwise [list it as unrun](agents/testing.md#report-unrun-proof). **Delete temporary proof tests before commit** unless the test passes **both** Keep Bar criteria:

1. **Non-redundant detection:** TypeScript, OpenAPI/runtime schemas, linters, and existing tests would miss the regression.
2. **Real consequence:** Normal users would hit the bug and force a hotfix, **or** the test guards a [Sacred Keep List](#sacred-keep-list) boundary.

## Sacred Keep List

Never delete the sole guard for any of these high-consequence boundaries:

- **Auth & identity:** Supabase JWT verification, temporary-password / credential-onboarding gate, owner invitation expiry/replay/revocation, web session/middleware/logout, server-side [session expiry](agents/architecture.md#session-expiry) and revocation, and identity-keyed state isolation.
- **Permissions, RBAC & tenancy:** Live entitlement resolution, cross-tenant / unassigned-site / revoked-staff / suspended-organization denials, platform-admin separation, and custom-role deny-by-default / `RBAC_CUSTOM_ROLE_ACTIONS` activation gates.
- **Database security, RLS, grants & migrations:** `gymtrack_runtime` role boundaries, transaction-local identity (`tx`), RLS policies, grants, catalog/runtime-contract guards, and migration history/checksum/lock-scope/cutover safety.
- **Secrets & server-only boundaries:** Credential/token/env redaction, server-only transport isolation, and mail/auth-admin secret handling.
- **Billing, payments, cash & idempotency:** Cash register/PIN/command atomicity, payment periods, calendar calculations, captured agreement snapshots, exact decimal/bigint money math, and renewal/reversal idempotency.
- **Data-loss, pool/abort safety & runtime config:** Database pool limits and shutdown safety, request/export abort and cancellation handling, startup config validation, and delivery state-store / CI evidence integrity.
- **Protocol, contract & perf/budget guards:** OpenAPI contract validation, explicit field allowlists, body-size limits, deadline export row/memory caps, and structural query/round-trip guards.

## What to leave out of permanent CI

- **Type/schema-redundant checks:** Assertions that restate TypeScript types, enum exhaustiveness, or static schema defaults already enforced by `tsc` or contract checks.
- **Trivial wrappers & pass-throughs:** One-line delegators, constant re-exports, or identity formatters with no branching or boundary logic.
- **Smoke runs without behavioral assertions:** Tests that only assert a component renders, a module imports, or a handler returns truthy.
- **Mock-call mirrors:** Tests that assert internal call order or exact mock arguments rather than observable outputs, state transitions, or side effects.
- **Callback wiring:** Checking that `onChange={fn}` invokes `fn` when the component does not transform or guard the event.
- **Static markup, copy, layout, focus, or scroll nits:** Pixel positions, static French labels, CSS class names, or incidental focus/scroll behavior unless tied to an accessibility or regression contract.
- **Exotic edges with harmless outcomes:** Input combinations that cannot occur in production or degrade without data loss or security impact.
- **Removed-feature checks:** Assertions that a deleted label, prop, column or script is still gone. Delete them with the feature. Keep one only when its return would open access, leak data or break a release.
- **Redundant `.each` / table rows:** Keep one representative row per distinct branch or boundary.

## How permanent tests must behave

- **Extend before adding.** Add a case to the nearest existing test file. A new `tests/e2e/**/*.spec.ts` file adds module-load, browser-context and CI shard cost.
- **Use the real changed boundary.** Reproduce the defect there before fixing it when a pure unit test can, or when a runtime run was requested. Otherwise trace it in the code and report the missing reproduction. Do not test a duplicate mock object.
- **Assert observable results:** exact response keys, no write after a denial, values preserved after a failure.
- **Prove database access both ways.** Show allowed and denied paths under `gymtrack_runtime` on an isolated PostgreSQL 17. Write these tests with the change. CI runs them, and a local run needs a request. Never run integration or reset commands against shared DEV or PROD.
- **Never make a gate green by weakening it.** No looser assertions, grants or policies, no arbitrary sleeps, no retries.
- **Clean up shared state.** API unit, HTTP and database test files share worker processes (`isolate: false`). Restore every global, environment value, timer and mock a file changes. Await `ConfigModule.forRoot` before restoring the environment, because it writes `process.env` late.

## Review rule

- A reviewer who requests a new permanent test must name the **exact future regression** it prevents and **why existing checks** (types, lint, schemas, or current tests) would miss it.
- Authors may decline cosmetic, mock-mirror, or exotic-edge coverage nits by citing this Keep Bar.

## Automated guardrails

- **Test-delta advisory (`pnpm test:delta`):** Reports added and removed tests and test lines by category, and prints a Keep Bar reminder when a branch adds `>= 8` net tests, `>= 150` net test lines, or any new test file. Browser files under `apps/web/test-support/` also get the browser module-load advisory.
- **Test-hygiene rules (`pnpm lint:tests` and `pnpm lint:e2e`):** Scoped to test files. They ban per-test timeout overrides, test retries (`retry`), wall-clock timing assertions (`Date.now()` / `performance.now()` deltas), real-time sleeps / `requestAnimationFrame` / `transitionend` waits in browser tests, `.only`, and unreasoned `.skip`. A `.skip` needs `// quarantine: #<issue> <reason>` on the line above.
- **Unused code (`pnpm knip`):** Keeps exported TypeScript types as contracts (`"types": "off"`, `"nsTypes": "off"`) and flags value exports left behind only by deleted tests.
