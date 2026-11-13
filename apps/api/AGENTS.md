# API engineering guidance

Read [root guidance](../../AGENTS.md), relevant [domain context](../../CONTEXT.md) and [official NestJS references](../../docs/agents/official-documentation.md#nestjs-direct-official-urls). Check online examples against installed exports/types. This is an ESM/NodeNext app: runtime relative imports use `.js`; decorator injection tokens must exist at runtime, not only as erased type imports.

## Start from the existing domain

- Controllers validate/map HTTP; injectable services implement operations. Export dependencies explicitly through domain modules. Reuse existing helpers before introducing a repository layer/shared package; do not import the web app.
- Customer operations start in `src/customer-domain`, `src/members`, `src/membership-plans`, `src/memberships` and [their contract](../../docs/customer-domain-api-contract.yaml). Calendar/financial work uses `src/payments`, [its scope](../../docs/payment-periods.md) and [contract](../../docs/payment-periods-api.yaml). Cash recording/reversal commands are not implemented by the existing period/read slice.
- Reuse platform-admin guard/provisioning/lifecycle contracts for admin work. The canonical Admin Lite SQL foundation is existing history, not a migration to recreate. New application routes omit `/v1`; moving existing `/v1/me/context` requires coordinated caller/tests. Supabase `/auth/v1` is unrelated.

## Preserve identity and transaction boundaries

- `src/auth/supabase-jwt.service.ts` verifies signature, issuer, audience, subject and authenticated role. Identity comes from the verified token; organization membership/site access is resolved live. Do not accept body/header user identity or replace this with a tutorial auth stack.
- Protected reads use `DatabaseService.withIdentity`, writes use `withIdentityWrite`. They bind `gymtrack.auth_user_id` transaction-locally. Every related query, audit insert and scoped lookup uses the supplied `tx`, never `database.db` outside that callback. Do not substitute `SET LOCAL ROLE` or `request.jwt.claims`.
- Customer operations reuse `withCustomerRead`, `withCustomerWrite` and `customerPredicate` in `src/customer-domain/scope/customer-scope.ts`; writes include the organization mutex and fresh permission resolution. See `src/members/members-write.service.ts` for an existing path. Preserve API checks plus restricted-runtime RLS/constraints; platform-admin status does not imply business access.
- Keep atomic writes, idempotency records and audits together. Use constraints/affected-row checks for races and test rollback/conflict. Avoid remote calls inside open transactions. Singleton providers may hold safe dependencies, never a caller's token/tenant/request state; do not add request-scoped providers merely to pass identity already available as an argument.
- `src/database/database.service.ts` owns the Postgres.js client and serverless connection limits. Preserve its reviewed pooling/prepared-statement settings unless the task specifically changes hosting/connection behavior with evidence. Ordinary runtime stays non-owner, non-superuser and non-BYPASSRLS.

## Validate and map deliberately

- Treat body/query/path/header values as unknown. Reuse feature validators (`src/customer-domain/validation`, `src/payments/validation.ts`), reject unintended writable fields, bound pagination and make coercion explicit. TypeScript annotations alone do not validate requests. New validation libraries/global pipes require an intentional change, not tutorial copying.
- Preserve the feature's error contract. Customer routes use `CustomerDomainHttp` and their domain exception filter; do not make that filter global across unrelated admin/context routes. Translate known conflicts and return deliberate response shapes. Never expose raw SQL/provider errors, credentials or false write success.
- Public resource types and response mappers use a fixed field allowlist. Follow `src/customer-domain/contracts/resources.ts`'s `Member` and `toMember`: adding a table column must not widen the public contract. Test the real mapper with an extra internal property and preserve null/date semantics. Reuse existing HTTP key assertions where they already cover the operation.
- Keep exact decimal and bigint money semantics, site-local dates and UTC timestamps. Use existing calendar/validity functions and captured agreement terms; do not derive period amounts from a mutable plan or use JS Number for bigint money.
- Change HTTP contracts, validators, response mapping and callers together. `pnpm check:contract` validates only the customer-domain YAML. Other contracts need YAML/reference review and relevant HTTP/response tests; disclose missing automated coverage.
- Keep essential startup validation in `src/runtime-config.ts`, wired through `ConfigModule`. Validate only values required by the operation/process; preserve optional integration behavior and supported local fixtures. Errors name invalid variables without echoing their values. URL syntax validation does not prove database/Auth connectivity.

## Local work and verification

Use approved `apps/api/.env` with shared DEV Auth and restricted runtime `DATABASE_URL`; never migration credentials. See [local setup](../../docs/database-migrations.md#local-application-development). `/health` is liveness; `/health/database` checks runtime role/business RLS and the credential gate's mapped read projection, runtime SELECT access, effective RLS, FORCE RLS and non-ownership. The GYM-79 API requires its credential migration; earlier schema boundaries are unready. This does not certify every feature table/policy, provider configuration or functional acceptance. See the [onboarding delivery boundary](../../docs/database-migrations.md#onboarding-schema-and-api-compatibility-gym-7879).

Tests use Vitest: unit `*.spec.ts`, in-process HTTP `*.e2e-spec.ts`, and real PostgreSQL `test/*.integration.test.ts` have separate configs. Reuse `test/support/customer-postgres-harness.ts` and owned synthetic fixtures. Test input/error contracts, missing/invalid identity, success and tenant/site denial; business-table changes require real PostgreSQL/RLS acceptance even without SQL edits. Mocks cannot establish policy safety.

Use [focused checks](../../docs/agents/testing-debugging.md#focused-checks), including affected unit/HTTP tests, success/denial cases and relevant lint/types, during editing and before handoff. Do not run `pnpm check:api` or full local suites by default; the complete API pipeline remains in required CI. Broaden locally only for an explicit request or a documented diagnostic/change-impact reason. Follow [agent execution](../../docs/agents/agent-execution.md) for opt-in delegation, per-machine heavy-job coordination and Windows/Linux shell handling. `pnpm test:database` supplies separate disposable acceptance; optional local PostgreSQL is not an app-start requirement, and CI must still supply required real database proof. Schema/grants/RLS changes follow the [migration runbook](../../docs/database-migrations.md); API-only work does not claim migration ownership. Finish with current-head CI/review evidence in the [task workflow](../../docs/agents/task-workflow.md).

For module boundaries, new patterns or a performance task, use [architecture and design](../../docs/agents/architecture-and-design.md); record the actual constraint before adding abstractions or scaling infrastructure.

## NestJS Observe instrumentation

Integrate Observe **once** at the API bootstrap (`src/observe.ts`); do not add vendor hooks to individual feature modules or replace the database driver. The feature defaults off without credentials. `VERCEL_ENV=production` always disables it, even if the switch was set accidentally; GYM-50 owns any later production code change.

Only GYM-49 may conduct a **controlled hosted DEV trial**, after GYM-48 provisions approved DEV credentials. Keep routine previews/CI uninstrumented. The initial profile disables source context, request capture, log forwarding, runtime metrics and outgoing spans; URL query strings are redacted. The vendor may still record URL **path parameters and error messages**: do not send real customer traffic to Observe until the hosted privacy acceptance checks those surfaces. No custom user/member/site identifiers or manual spans without demonstrated need.
