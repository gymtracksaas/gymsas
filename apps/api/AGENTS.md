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

Customer APIs: start with `src/customer-domain` and [the customer-domain API contract](../../docs/customer-domain-api-contract.yaml). Reuse `withCustomerRead`, `withCustomerWrite` and `customerPredicate`. Real PostgreSQL acceptance reuses `test/support/customer-postgres-harness.ts` and `test/support/customer-test-fixtures.ts`.

Current `MeController` serves `GET /v1/me/context`. New application API routes are intended to omit `/v1`, but migrating existing routes requires changing clients and tests together. Supabase provider `/auth/v1` is unrelated. Test input/error contracts, JWT failures, denied tenant/site access and real PostgreSQL/RLS behavior when touching these boundaries. `pnpm check:api` and `pnpm test:e2e:api` are local app checks; `pnpm test:database` requires optional local PostgreSQL 17 binaries or runs in CircleCI, and is not a local app-start prerequisite. See the [testing matrix](../../docs/agents/testing-debugging.md#command-matrix).
