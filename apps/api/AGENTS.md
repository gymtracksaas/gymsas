# API engineering guidance

Read [root guidance](../../AGENTS.md), [code standards](../../CODE-STANDARDS.md) and the matching part of the [API reference](../../docs/agents/architecture.md#api-implementation-reference) before editing. Read this whole file, even if a loaded copy was truncated.

## Critical rules

- **Identity:** use only the token verified by `src/auth/supabase-jwt.service.ts`. Resolve membership and site access live. Never accept body/header user identity. Platform-admin status does not grant business access.
- **Transactions:** protected reads use `withIdentity` / `withAllowedIdentityRead`; writes use `withIdentityWrite` / `withAllowedIdentityWrite`. Customer work uses `withCustomerRead`, `withCustomerWrite` and `customerPredicate`. Every related query and audit uses the supplied `tx`, never `database.db` outside `src/database/` (sole exception: unauthenticated public invitation acceptance in `src/owner-invitations/`). Never substitute `SET LOCAL ROLE` or `request.jwt.claims`.
- **Credential gate:** identity, timeouts, gate and session check share one bootstrap statement; add no pre-check query. Mark routes gated inside that transaction `@CredentialGateInTransaction()` and list them in `src/auth/credential-gate-inventory.spec.ts`. Database or provider work outside the wrapper stays guard-gated. Validate raw input after the gate and before the organization lock.
- **Sessions:** only `POST /session/activity` renews activity. `@CredentialGateExempt()` keeps the session check; use `@CredentialGateInService()` only when the service evaluates the gate in its own transaction. [Session rules](../../docs/agents/architecture.md#session-expiry).
- **Database:** runtime stays non-owner, non-superuser and non-BYPASSRLS. Keep API checks plus RLS and constraints. Take `organization_mutex` before `FOR UPDATE` on `private.staff_cash_pins`. Keep writes, idempotency records and audits atomic, with no remote call in an open transaction.
- **Pool:** keep `max: 4`, `prepare: false`, `fetch_types: false`; route heavy reads through `ReadAdmission`; map `57014` to `503`. Follow the [performance rules](../../CODE-STANDARDS.md#3-performance-by-default).
- **State:** singletons never hold a caller's token, tenant or request state.

## Contracts and data

- Treat every input as unknown. Reuse feature validators, reject unintended fields and bound pagination.
- Map responses through fixed field allowlists. Never expose raw SQL/provider errors, credentials or false write success.
- Keep money exact (decimal or bigint, never JS Number), dates site-local and timestamps UTC. Use captured agreement terms, not the mutable plan.
- Change OpenAPI, validators, mappers, callers and tests together. Run `pnpm check:contract` and disclose coverage it lacks.
- Reuse domain modules and helpers; never import the web app. Runtime relative imports use `.js`. New routes omit `/v1`.
- Observe stays in `src/observe.ts` only, off in production, CI and non-`develop` previews. [Limits](../../docs/agents/architecture.md#api-observe-instrumentation).

## Verify

1. Name the behavior and its failing case first: invalid input, missing identity, tenant/site denial, custom-role grant (`RBAC_CUSTOM_ROLE_ACTIONS`), conflict or rollback.
2. Run [code checks only](../../CODE-STANDARDS.md#local-checks-code-only-by-default): `pnpm lint:api`, `pnpm typecheck:api`, `pnpm lint:standards` and focused pure unit specs. HTTP, e2e and database tests, builds and servers need an explicit owner request.
3. Any business-table access change needs real PostgreSQL/RLS proof, even without SQL edits. Mocks cannot prove policy safety. Leave `pnpm test:database` to CI and report it as unrun unless requested.
4. Schema, grant or RLS changes follow the [migration runbook](../../docs/database-migrations.md). When DEV work is requested, use the restricted `DATABASE_URL`, never migration credentials.
5. Leave `pnpm check:api` and full suites to CI. `/health` and `/health/database` are not functional acceptance.

[Verification details](../../docs/agents/architecture.md#api-verification) · [API notes and contracts](../../docs/api-notes.md)
