# GYM-39 customer API foundation

The [OpenAPI contract](customer-domain-api-contract.yaml) freezes the future
Members, Membership Plans and Memberships APIs for GYM-40 through GYM-43 and
GYM-38. No production customer controller is registered by this foundation.

## Database and public mapping

`database/schema/index.ts` exports `customers`, `membershipPlans`, `memberships`
and their Drizzle relations. These map the existing canonical migration
`20261004120849_customer_memberships.sql`, including composite foreign keys,
checks, defaults, nullable columns and indexes. They generate no migrations.
SQL `customer_id` and `membership_plan_id` become public `memberId` and `planId`.
Numeric prices stay exact strings; SQL dates stay strings; timestamps become ISO
strings. A product Member is a customer, not an Auth User or staff membership.

## Future controller integration

Import common contracts, validators and scope helpers from `customer-domain/index.ts`.
Bind `CustomerDomainHttp()` to each future controller. It reuses SupabaseJwtGuard,
sets success Cache-Control, and binds a controller-local exception filter that
also handles guard errors without changing existing domains. Use `CurrentUser`
from the existing auth module for identity; never accept identity/role from a body.
Provide AuthModule and the filter through the future module's normal Nest wiring.

Pass `rawCustomerQuery(request.originalUrl)` to the resource query validator.
This detects duplicates even if an Express query parser collapses repeated keys.
Pass the single `x-organization-id` header to the operation scope. Arrays, missing
headers and combined UUID values fail validation. The body never accepts organizationId.

Reads use `withCustomerRead`, which reuses `withIdentity`. Writes use
`withCustomerWrite`, which reuses `withIdentityWrite`, acquires the existing
organization mutex, rereads unrevoked staff membership and organization status,
then resolves unrevoked manager assignments before invoking business work.
All authorization queries and the business callback use the same transaction.
Platform Admin is deliberately never consulted as a business-access grant.

Use `customerPredicate(scope, table)` in every resource lookup, item query and
count. Pass the actual customers/memberships table so its siteId is available;
membershipPlans has no siteId and is organization-scoped. Combine resource IDs
with the predicate; never look up a related resource by ID alone. Foreign-tenant
resources return NOT_FOUND. Owners cover all sites in the selected organization;
managers cover assigned sites only and have read-only organization plan access.
Writes require active status; suspended/provisioning mutations fail. Reads retain
the access allowed by PostgreSQL RLS. No helper changes role or bypasses RLS.

Future services must check scoped member/site/plan consistency before mutations.
For PATCH, preserve omitted fields and update updatedAt on the server. Validate
the merged membership dates using `mergedMembershipDates` after the scoped read.
End dates are inclusive; equal start/end dates are valid. Null clears only the
documented nullable fields. No DELETE helper or endpoint is provided.

## Validation and failures

Pure validators normalize UUID case, trim bounded names, normalize Moroccan and
international phones, and lowercase email domains while preserving local-part
case. Exact decimal strings reject rounding/exponents/numbers. Calendar dates,
status enums, pagination bounds, unknown fields and empty PATCH are validated.
POST defaults are documented in OpenAPI. The common error filter and DB translator
expose only static messages; SQL, constraints and credentials never reach clients.
Expected FK/unique conflicts map to BUSINESS_CONFLICT; connection failures map to
SERVICE_UNAVAILABLE; unexpected failures map to INTERNAL_ERROR.

Unit tests cover table metadata/public mapping, validation boundaries, dual-org
scope, manager sites, owner scope, absent staff membership, write ordering and
organization state. The existing isolated PostgreSQL suite remains the real RLS
gate. No hosted credential or database mutation is needed for unit tests.

## Local verification (2026-10-04)

- `pnpm --filter api exec vitest run src/customer-domain src/database/schema/customer-schema.spec.ts`: 124 passed.
- `pnpm --filter api exec vitest run --config vitest.config.e2e.ts test/customer-foundation.e2e-spec.ts`: 4 passed, including guard errors and no-store headers.
- `pnpm check:api`: lint, typecheck, 178 unit tests, 26 HTTP tests and build passed. After the final constraint-name adjustment, targeted tests, `pnpm typecheck:api`, `pnpm lint:api` and `pnpm build:api` were rerun successfully.
- `pnpm check`: web lint/typecheck passed; existing web architecture tests failed on Windows path separators. The command stopped before later stages; no web source was changed.
- `pnpm test:delivery`: 64 passed, 5 opt-in DB tests skipped.
- `pnpm test:database`: failed before PostgreSQL startup because the Windows package-script shell cannot execute `./scripts/db/test-isolated.sh`. The full PostgreSQL 16+ gate remains pending.
- With `GYMTRACK_CUSTOMER_TEST_PG_BIN=C:/Program Files/PostgreSQL/12/bin`, `node --test scripts/db/customer-database.test.mjs`: 5 passed after running outside the sandbox that blocked pg_ctl. Only a disposable loopback cluster was used; PostgreSQL 12 evidence does not replace the PostgreSQL 16+ gate.
- OpenAPI YAML parsed, 169 internal references resolved, schema keywords/methods/cache headers checked. This is structural verification, not a full OpenAPI conformance scanner.
- `git diff --check`: passed. New files were also checked without staging. No new versioned customer routes, business controllers, migration changes, commits, pushes or remote DB operations.

The installed Node is 24.21.0, not the required 24.18.0; pnpm is 11.15.0.
SonarScanner/configuration is not available locally. Small pure validators,
shared permission/error logic, strict types, bounded readable regexes and focused
tests anticipate the requested rules; no remote Sonar quality gate is claimed.
