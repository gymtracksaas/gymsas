# Testing Keep Bar and Hygiene

This guide sets the bar for what belongs in permanent CI tests across Gymtrack (`apps/web`, `apps/api`, `scripts`, and `tests/e2e`). Operational commands and verification paths live in [docs/agents/testing.md](agents/testing.md); coding standards live in [CODE-STANDARDS.md](../CODE-STANDARDS.md).

## Core rule: proof of a fix is not automatically a permanent CI test

Every bug fix or feature needs **proof** in the MR verification section (a reproduction command, temporary test, trace, SQL check, or before/after screenshot). Temporary proof tests are **deleted before commit** unless the test passes **both** Keep Bar criteria:

1. **Non-redundant detection:** TypeScript, OpenAPI/runtime schemas, linters, and existing tests would miss the regression.
2. **Real consequence:** Normal users would hit the bug and force a hotfix, **or** the test guards a [Sacred Keep List](#sacred-keep-list) boundary.

## Sacred Keep List

Never delete the sole guard for any of these high-consequence boundaries:

- **Auth & identity:** Supabase JWT verification, temporary-password / credential-onboarding gate, owner invitation expiry/replay/revocation, web session/middleware/logout and identity-keyed state isolation.
- **Permissions, RBAC & tenancy:** Live entitlement resolution, cross-tenant / unassigned-site / revoked-staff / suspended-organization denials, platform-admin separation, and custom-role deny-by-default / `RBAC_CUSTOM_ROLE_ACTIONS` activation gates.
- **Database security, RLS, grants & migrations:** `gymtrack_runtime` role boundaries, transaction-local identity (`tx`), RLS policies, grants, catalog/runtime-contract guards, and migration history/checksum/lock-scope/cutover safety.
- **Secrets & server-only boundaries:** Credential/token/env redaction, server-only transport isolation, and mail/auth-admin secret handling.
- **Billing, payments, cash & idempotency:** Cash register/PIN/command atomicity, payment periods, calendar calculations, captured agreement snapshots, exact decimal/bigint money math, and renewal/reversal idempotency.
- **Data-loss, pool/abort safety & runtime config:** Database pool limits and shutdown safety, request/export abort and cancellation handling, startup config validation, and delivery state-store / CI evidence integrity.
- **Protocol, contract & perf/budget guards:** OpenAPI contract validation, explicit field allowlists, body-size limits, deadline export row/memory caps, and structural query/round-trip guards.

## What to leave out of permanent CI

Do not commit permanent tests for:

- **Type/schema-redundant checks:** Assertions that merely restate TypeScript types, enum exhaustiveness, or static schema defaults already enforced by `tsc` or contract checks.
- **Trivial wrappers & pass-throughs:** One-line delegators, constant re-exports, or identity formatters with no branching or boundary logic.
- **Smoke runs without behavioral assertions:** Tests that only assert a component renders, a module imports, or a handler returns truthy without checking a contract or failure path.
- **Mock-call mirrors:** Tests that assert internal helper call order or exact mock arguments rather than observable outputs, state transitions, or side effects.
- **Callback wiring:** Checking that passing `onChange={fn}` invokes `fn` on click when the component does not transform or guard the event.
- **Static markup, copy, layout, focus, or scroll nits:** Pixel positions, static French labels/headings, CSS class names, or incidental focus/scroll behavior unless tied to an accessibility or regression contract.
- **Exotic edges with harmless outcomes:** Contrived input combinations that cannot occur in production or degrade harmlessly without data loss or security impact.
- **Redundant `.each` / table rows:** Multiple table rows exercising the exact same branch with slightly different literals; keep one representative row per distinct branch or boundary.

## Extend before adding

Prefer extending the nearest existing test file (adding a case or table row) over creating a new standalone test file. This is especially important for browser/E2E specs (`tests/e2e/**/*.spec.ts`), where every new file adds module-load, browser-context, and CI shard overhead.

## Review rule

- Any reviewer requesting a new permanent test must name the **exact future regression** it prevents and **why existing checks** (types, lint, schemas, or current tests) would miss it.
- Authors may decline cosmetic, mock-mirror, or exotic-edge coverage nits by citing this Keep Bar.

## Automated guardrails

- **Test-delta advisory (`pnpm test:delta` / `scripts/test-delta.cjs`):** Reports net added/removed tests and test lines by category (`unit`, `integration`, `e2e`) and newly added test or browser files, surfacing a Keep Bar reminder whenever a branch adds `>= 8` net tests, `>= 150` net test lines, or any new test file.
- **Flake-killing lint rules (`pnpm lint:tests` / `scripts/dev/check-test-hygiene.mjs` + `pnpm lint:e2e`):** Scoped to test files, banning per-test timeout overrides, test retries (`retry`), wall-clock timing assertions (`Date.now()` / `performance.now()` deltas), real-time sleeps / `requestAnimationFrame` / `transitionend` waits in browser tests, `.only`, and unreasoned `.skip` (`.skip` requires `// quarantine: #<issue> <reason>` on the line above).
- **Dead-export & unused-code check (`pnpm knip` / `knip.jsonc`):** Keeps exported TypeScript types as contracts (`"types": "off"`, `"nsTypes": "off"`) while flagging value exports left behind only by deleted tests.
- **Measured browser shard weights (`shardWeights.json` / `scripts/update-test-shard-weights.ts`):** Records per-file Playwright durations (`>= 0.5s`) from JSON reporter output to keep 4-shard browser CI balanced.
