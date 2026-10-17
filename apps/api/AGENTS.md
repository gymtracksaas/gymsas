# API engineering guidance

Read [root guidance](../../AGENTS.md) and [domain context](../../CONTEXT.md). This is the ESM NestJS app; follow its actual NodeNext import conventions. Group operations by domain module, export dependencies explicitly, and do not import the web app. Controllers validate/map HTTP; services implement operations using the existing database service. Do not introduce a repository abstraction or shared package by default.

Validate unknown input, allow only intended writable fields, bound list sizes, map errors consistently and return deliberate response shapes. Keep public methods typed. Handle transactions, affected-row checks, idempotency and races where an operation needs them. Preserve exact decimal/date semantics.

The existing jose verifier authenticates Supabase JWT signature, issuer and audience. Derive identity from the verified token; resolve live roles, organization state and site assignment server-side. API checks authorize operations; RLS and constraints enforce row/integrity limits. `gymtrack_runtime` is the restricted runtime role. For protected reads use `withIdentity`; for protected writes use `withIdentityWrite`. These helpers set `gymtrack.auth_user_id` through bound `set_config(..., true)` inside a transaction. Keep every related query on its transaction handle. Do not add `SET LOCAL ROLE`, `request.jwt.claims` or client-supplied org context as substitutes. Platform operations and security-definer functions need narrowly reviewed contracts. See [database security](../../docs/agents/database-security.md).

The existing `AdminLifecycleService.getReadiness` shows the protected-read shape (with its operation-specific readiness setting omitted here):

```ts
return this.database.withIdentity(authUserId, async (tx) => {
  const [organization] = await tx
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.id, organizationId));
  if (!organization) throw new NotFoundException('Organization not found');
  // Continue protected queries on tx, within this callback.
});
```

`DatabaseService.withIdentity` sets `gymtrack.auth_user_id` inside the transaction before calling this callback. Use `withIdentityWrite` for permitted writes, keeping any audit insert on the same `tx`. See `src/admin-lifecycle/admin-lifecycle.service.ts` and `src/database/database.service.ts` for the complete implementation.

Admin Lite code builds on the canonical `20261002114404` SQL foundation. Reuse the existing platform-admin guard, provisioning/lifecycle modules and reviewed privileged operation contracts; inspect current behavior before adding a route. Do not recreate that migration or change schema in the Supabase dashboard. Keep trusted writes and business authorization in the API with row-level safeguards in PostgreSQL; ordinary runtime access must remain non-`BYPASSRLS`.

Database connections use the verified shared Supabase DEV session-pooler/runtime settings in `src/database/database.service.ts`; alter them only with a tested connection/hosting change. Local API setup is in `apps/api/.env`, using `DATABASE_URL` for restricted `gymtrack_runtime` plus the Supabase Auth issuer/key; never use a local PostgreSQL instance or place migration credentials in this file. See [local setup and migration workflow](../../docs/database-migrations.md#local-application-development). `/health` is liveness; `/health/database` checks readiness/security and should fail loudly when required tables or RLS are unavailable.

Customer APIs: start with `src/customer-domain` and [the customer-domain API contract](../../docs/customer-domain-api-contract.yaml). Financial/calendar work also uses `src/payments`, [payment-period scope](../../docs/payment-periods.md) and its [separate API contract](../../docs/payment-periods-api.yaml); do not assume cash recording/reversal commands already exist. Reuse `withCustomerRead`, `withCustomerWrite` and `customerPredicate`. Real PostgreSQL acceptance reuses `test/support/customer-postgres-harness.ts` and `test/support/customer-test-fixtures.ts`.

Current `MeController` serves `GET /v1/me/context`. New application API routes are intended to omit `/v1`, but migrating existing routes requires changing clients and tests together. Supabase provider `/auth/v1` is unrelated. Test input/error contracts, JWT failures, denied tenant/site access and real PostgreSQL/RLS behavior when touching these boundaries. `pnpm check:api` and `pnpm test:e2e:api` are local app checks; `pnpm test:database` requires optional local PostgreSQL 17 binaries or runs in CircleCI, and is not a local app-start prerequisite. See the [testing matrix](../../docs/agents/testing-debugging.md#command-matrix).

## Implementation and verification

- Keep controllers thin, domain behavior in injectable services and module exports explicit. Reuse existing providers; avoid circular module dependencies and global mutable identity/request state. Singleton providers must not retain a caller's tenant or token.
- TypeScript types do not validate network input. Extend `src/customer-domain/validation` and the feature's established validators; check body/query/path values, unknown writable fields, bounds and explicit coercion. Do not add a global ValidationPipe, class-validator, Zod or a new auth stack by copying a tutorial into this app.
- Preserve the domain error filter and deliberate response shapes. Translate known database conflicts consistently; never return SQL details, connection strings or raw provider errors. Do not catch failures and report successful writes.
- Keep atomic writes and audit records on the same identity transaction. Use constraints and affected-row checks for races; test conflicts and rollback where changed. Do not replace row policies with controller-only checks.
- Keep the customer OpenAPI contract, validators, response mapping and web callers consistent. `pnpm check:contract` structurally validates only `docs/customer-domain-api-contract.yaml`; it is not a general validator for the financial contract. For other contract edits, check YAML/references and matching HTTP/response tests, and report any unavailable automated coverage alongside affected API checks. Preserve NodeNext `.js` import conventions and actual provider wiring.
- Use the existing Vitest/Nest testing setup for service and HTTP contracts. Exercise invalid input, missing/invalid identity, denied tenant/site and success cases. For business-table changes, require isolated PostgreSQL/RLS acceptance; mocks and `test:e2e:api` alone cannot certify it.

Read the relevant [official NestJS references](../../docs/agents/official-documentation.md#nestjs-direct-official-urls), checking installed APIs before using current online examples. Follow the [task workflow](../../docs/agents/task-workflow.md) for migration evidence and merge readiness.
