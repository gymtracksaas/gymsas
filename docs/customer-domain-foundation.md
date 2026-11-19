# GYM-39 customer API foundation

The [OpenAPI contract](customer-domain-api-contract.yaml) freezes the Members,
Membership Plans and Memberships APIs for GYM-40 through GYM-43 and GYM-38.
GYM-39 supplied the shared foundation. The Member (`src/members`), Membership
Plan (`src/membership-plans`), and Membership (`src/memberships`) API modules,
controllers/services are now implemented and wired into `app.module.ts` on the
reviewed `develop` baseline for GYM-59 (`02ce38bfc885f32e5f8e72e4c3f072d10f7e8ead`,
8 October 2026). This document originated as GYM-39 foundation evidence;
its historical verification section below is not current release or hosted
acceptance evidence. The customer-domain web CRUD screens are separate work.

## Database and public mapping

`database/schema/index.ts` exports `customers`, `membershipPlans`, `memberships`
and their Drizzle relations. These map the existing canonical migration
`20261004120849_customer_memberships.sql`, including composite foreign keys,
checks, defaults, nullable columns and indexes. They generate no migrations.
SQL `customer_id` and `membership_plan_id` become public `memberId` and `planId`.
Numeric prices stay exact strings; SQL dates stay strings; timestamps become ISO
strings. A product Member is a customer, not an Auth User or staff membership.

## List contract

Every list response is exactly `{items, limit, offset, hasMore}`. There is no
`total`. `hasMore` is computed by fetching one extra authorized row, so no exact
count is returned or implied. `limit` defaults to 25 with range 1-100, `offset`
defaults to 0 with range 0-100000, and the order is `createdAt DESC, id DESC`.
`Page<T>` in `contracts/resources.ts` plus `contracts.spec.ts` hold a
compile-time proof that `total` cannot reappear.

Query keys are exact and anything else is 400:

- `GET /members` allows `limit`, `offset`, `q`, `siteId`, `status`.
- `GET /membership-plans` allows `limit`, `offset`, `q`, `isActive`.
- `GET /memberships` allows `limit`, `offset`, `siteId`, `memberId`, `status`,
  `effectiveStatus`, and the optional `include=relations` projection (GYM-69). The projection adds
  minimal authorized `member` and `plan` summaries through scoped left joins;
  unreadable relations are null. Every read also includes `validity` (GYM-67),
  calculated in the site's timezone. `status` filters stored values;
  `effectiveStatus` filters current validity before pagination. Mutation resource
  shapes stay unchanged. No per-row requests or unbounded relation loads are needed.

See [membership validity](membership-validity.md) for date boundaries and tests.

`planId` is deliberately **not** a membership list filter, because GYM-43 does
not authorize one, so it is rejected as an unknown key. It remains valid in the
membership resource, `POST /memberships` and `PATCH /memberships/:membershipId`.

`q` is an optional trimmed term of at most 100 characters measured after
trimming. Blank or whitespace-only means no search and the filter key is omitted
from the validated query. A longer value, a non-string value, a repeated `q` or
an unknown key is 400. The frozen contract records that search is a
case-insensitive literal substring over the columns each issue owns — members:
`firstName`, `lastName` and the stored normalized phone; plans: `name` only —
that `%` and `_` are literal user characters the query must escape, that
email is never searched, that the term is not phone-normalized, and that all
input is parameterized. Members and Plans implement that literal substring search
with the shared `literalSearchPattern` helper from
`src/customer-domain/validation/query.ts`, wrapped in `ILIKE ... ESCAPE '!'`;
inspect `src/members/members-read.service.ts` and
`src/membership-plans/membership-plans-read.service.ts`.

## Validation

UUIDs must be canonical hyphenated values with version nibble 1-8 and RFC variant
nibble 8/9/a/b. The generic 8-4-4-4-12 hexadecimal shape is no longer accepted,
because a random hex string is not a UUID this API should route on. Input is
case-insensitive and output is lowercase. The compact no-hyphen form, surrounding
whitespace, malformed lengths, repeated organization-header values and
non-canonical variants are 400. `UUID_PATTERN` is exported so the runtime and the
OpenAPI schema cannot drift.

Names, phones, emails, prices and dates keep the reviewed V1 rules: Moroccan
local numbers become `+212`, international numbers must already be canonical,
email lowercases only the domain, prices are exact two-decimal strings that
never round, and dates are real Gregorian `YYYY-MM-DD`.

## Restricted persistence write contracts

`persistence/customer-write.ts` is the explicit write contract each table needs
so a service cannot hand an unrestricted inferred Drizzle insert model to
the driver. Types are written field by field rather than derived from the table,
and builders copy only their own allowlisted keys, so an extra property on an
input object is dropped rather than forwarded.

- Member insert: `organizationId`, `siteId`, `firstName`, `lastName`, `phone`,
  `email`, `status`. Member update adds `updatedAt`, always set from server time
  on a successful PATCH. Neither exposes `id` or `createdAt`, and an update
  cannot carry `organizationId` or `siteId`.
- Plan insert: `organizationId`, `name`, `description`, `durationMonths`,
  `price`, `currency`, `isActive`. Plan update adds `updatedAt`; neither
  mutates `organizationId`, `id` or `createdAt`.
- Membership insert: `organizationId`, `siteId`, `customerId`,
  `membershipPlanId`, `startDate`, `endDate`, `status`. Membership update allows
  `membershipPlanId`, `startDate`, `endDate`, `status` and a server-set
  `updatedAt`, and cannot carry `organizationId`, `siteId`, `customerId`, `id` or
  `createdAt`.

Public terminology stays separate from persistence terminology: the API
`memberId` persists as `customerId` and the API `planId` as `membershipPlanId`.
`customer-write.spec.ts` holds compile-time proofs that each forbidden or
generated column is not a key of any accepted shape, plus runtime proofs that a
smuggled `id`, `createdAt`, `organizationId` or `siteId` is dropped.

This matters because the canonical SQL grants `INSERT` and `UPDATE` on named
columns only. The integration suite proves that naming an ungranted column is
refused with `42501` even when every granted column is supplied, and that a
Drizzle typed `.values()` insert is therefore refused for naming the generated
`id`/`created_at`/`updated_at`. The implemented Member and Plan services issue
an explicit parameterized column list, which is exactly what these builders
describe.

## Authorization and scoping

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

The explicit predicate is load-bearing rather than a duplicate of RLS. RLS
reasons about the authenticated user, not the selected organization, so a
dual-organization identity legitimately passes RLS for rows in both
organizations. The integration suite demonstrates this and then shows
`customerPredicate` narrowing the result to the selection.

Services must check scoped member/site/plan consistency before mutations: Member
create and site-filtered Member list resolve the site inside the scoped
organization, and the Membership service resolves the member, site and plan
through the same scoped authorization contract. For PATCH, preserve omitted fields and update
updatedAt on the server. The Membership service must also validate the merged
membership dates using `mergedMembershipDates` after the scoped read.
End dates are inclusive; equal start/end dates are valid. Null clears only the
documented nullable fields. No DELETE helper or endpoint is provided.

## Error model

`{statusCode, error, code, message}` with static generic messages. The error
translator classifies driver codes deliberately and never reads a message, table
name, constraint name or credential:

- `23503` foreign key and `23505` unique map to 409 `BUSINESS_CONFLICT`. These
  are race-condition backstops, because the request contract already resolves
  related resources through scoped lookups before writing.
- `23514` check violation maps to 500 `INTERNAL_ERROR`, **not** 409. Every CHECK
  on the three customer tables mirrors a field this API prevalidates, so
  reaching one means the validator and canonical SQL have drifted. Reporting it
  as a conflict would mislabel a defect as a caller error and hide it.
- `40001` serialization failure and `40P01` deadlock map to 503
  `SERVICE_UNAVAILABLE`, as do `55P03`, SQLSTATE class `08`, `53300`, `57P01`,
  `57P02`, `57P03` and the recognized pool/connectivity codes. They are
  transient concurrency outcomes and must never be reported as business
  conflicts, which would invite a UI to prompt for input that cannot fix them.
- `42501` insufficient privilege maps to 403 `FORBIDDEN`, since under the
  restricted runtime role that is an RLS or column-grant denial.
- Everything else maps to 500 `INTERNAL_ERROR`.

Every response, including errors, is `Cache-Control: private, no-store`.

## Historical verification (GYM-39, MR !59)

The numbers, commit and environment limitations below are GYM-39 evidence
recorded at the time; they are not a claim about current `develop`.

Node 24.18.0, pnpm 11.15.0, PostgreSQL 16.15 on a disposable loopback-only
cluster. Base `develop` for MR !59 was `97b0277a4404c8105609e0d9aa421f9fd50de8b5`;
no migration was added or modified, no hosted DEV database was mutated, and no
PROD operation was performed.

- `pnpm --filter api exec vitest run src/customer-domain`: 204 passed.
- `pnpm --filter api exec vitest run --config vitest.config.database.ts test/customer-scope.integration.test.ts`: 20 passed against a real disposable PostgreSQL 16.15 cluster.
- `pnpm --filter api test`: 273 passed across 14 files.
- `pnpm --filter api exec vitest run --config vitest.config.e2e.ts`: 26 passed.
- `pnpm --filter api lint` and `pnpm --filter api exec tsc --noEmit`: clean.
- `pnpm --filter api build`: clean.
- `python3 scripts/ci/validate-customer-openapi.py docs/customer-domain-api-contract.yaml`: 12 operations, 101 internal refs, 6 paths, no `/v1`, query allowlists and defaults exact, private/no-store on every response, `hasMore` present and `total` absent.
- The published UUID pattern was differentially fuzzed against the runtime regex over 20496 inputs with zero divergence.
- `git diff --check`: clean.

The customer-domain scope suite builds its own disposable cluster on a free
loopback port and runs under the existing `vitest.config.database.ts` include
pattern, so `./scripts/db/test-isolated.sh` picks it up without a new harness.

### Known pre-existing environment failure

`./scripts/db/test-isolated.sh` completes its `vitest.config.database.ts` stage
with 42 tests passing across 2 files, including the 20 new customer-domain scope
tests, but then fails in the pre-existing `scripts/db/customer-database.test.mjs`
stage. That stage starts its cluster with `pg_ctl` and no `-k` socket directory,
so the server falls back to `/var/run/postgresql`, which is not writable by the
non-root user running this checkout. The same failure reproduces on the
unmodified base commit, so it is an environment limitation of this sandbox and
not a regression from this MR. It needs CI, or a writable socket directory, to
run. No claim is made that this stage passes here.
