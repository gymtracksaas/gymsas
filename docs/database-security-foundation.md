# Database security foundation and activation handoff

Scope is the existing `app.organizations`, `app.sites`, `app.staff_memberships`
and `app.site_assignments` only. Admin Lite, invitations, organization status,
Members, Payments and the rest of the target schema remain outside this MR.

## Observations and evidence gates

- Base rechecked on 2026-10-01: canonical GitLab `develop` at
  `835b63e5317967f359746ef21fe828cad978ace9`.
- Supplied audit received 2026-10-01: migrations `20260928225500`,
  `20260929120000`, `20260930120000`; organizations in `app`, owned by
  `postgres`, ENABLE/FORCE RLS with no policies; other business tables owned
  by `postgres` with RLS disabled; no dedicated runtime role observed;
  existing composite FKs and unique indexes valid. Capture timestamp and
  query execution origin were not supplied. Its `postgres` role result
  does not establish the API's role.
- Fresh isolated evidence, 2026-10-01: disposable PostgreSQL 16.15 replay with
  synthetic Atlas/Rif records and a minimal `auth.users` fixture (not a full
  Supabase project). Real login connections have both `current_user` and
  `session_user` equal to `gymtrack_runtime`. Tests call the actual API
  database/context services. They verify owner sites, assigned/unassigned
  managers, multiple organizations, no access, revocation, direct cross-tenant
  denial, all four tables with missing identity, commit/rollback cleanup on
  a reused connection, denied writes, valid composite FK enforcement, and
  readiness failing after any table loses FORCE RLS. Live catalog verification
  checks each historical prefix and the final role/policy/grant/RLS state.
- Migration-creator regression, 2026-10-01: PostgreSQL 16.15 isolated local
  cluster; the unchanged migration ran as `gymtrack_migrator`, a
  non-superuser CREATEROLE login. Temporary fixture ownership supplied the
  table/schema DDL privileges the migration needs; original table/schema
  owners were restored after the migration. The verifier used the same
  creator-prerequisite and membership-validation path as DEV. It confirmed
  `current_user` and `session_user`, and accepted the automatically-created
  membership only with the fixture-approved `postgres` grantor and exact
  `ADMIN=true`, `INHERIT=false`, `SET=false` options. This is local evidence
  only; it does not establish hosted DEV's migration identity, version, flags
  or bootstrap grantor.
- **PENDING: DEV creator contract unverified.** The supplied audit reports
  `postgres.rolsuper = false`, but authorized read-only `MIGRATION_DATABASE_URL`
  access was unavailable in this task. Missing observations are actual
  `current_user`, `session_user`, `server_version_num`, the relevant
  `postgres` role flags (especially `rolcreaterole`), and the bootstrap grantor
  for the automatic creator membership. The verifier has no DEV creator
  fallback and blocks before `db push --yes` until an explicit reviewed
  contract is recorded. The isolated test contract is not a production bypass.
- **PENDING:** actual authorized API connection identity, effective privileges,
  hosted catalog/migration state, and hosted readiness. No `DATABASE_URL` was
  available in this checkout. No SQL Editor identity was substituted.
- **PENDING:** independent review, runtime-secret provisioning, verified API
  deployment target, hosted Data API settings, and coordinated DEV acceptance.
  Isolated PostgreSQL evidence does not prove hosted Supabase/pooler behavior.

Validation results on 2026-10-01: `pnpm check` and `git diff --check` passed.
The isolated PostgreSQL 16.15 suite passed 10 real database checks; regular validation passed
17 API unit tests, 12 HTTP/e2e tests, four web tests and 31 delivery checks.
HTTP/unit results are mocked evidence; the isolated suite is real PostgreSQL
role/RLS evidence. Hosted acceptance remains pending.

Validation commands:

```bash
./scripts/db/test-isolated.sh
pnpm check
git diff --check
# Only with the actual API credential supplied securely, never migration credentials:
node --env-file-if-exists=apps/api/.env scripts/db/verify-api-runtime.mjs
# Authorized read-only migration credential and verified DEV target:
node scripts/db/verify-state.mjs before
```

The isolated runner creates and destroys its own loopback PostgreSQL cluster;
it never reads hosted credentials. It requires local PostgreSQL 16 binaries by
default and uses port 55440. `GYMTRACK_TEST_PG_BIN` can select another installed
version, but the creator-membership regression requires PostgreSQL 16 or later.
The suite is opt-in and is not a feature/MR pipeline schema job. Regular mocked
API tests validate wiring and HTTP failure handling, not RLS enforcement.

## Runtime configuration prerequisites

An authorized administrator must provision LOGIN and a strong password for
`gymtrack_runtime` through the existing approved runtime-secret workflow,
outside Git and migration SQL. The migration deliberately creates NOLOGIN.
Keep all privileged role flags disabled, NOINHERIT, no memberships where
`gymtrack_runtime` is the member, and no business-table ownership. PostgreSQL
16+ gives a non-superuser CREATEROLE creator an automatic administrative
membership in a role it creates. After the DEV creator and bootstrap grantor
are verified, the catalog verifier will accept only that exact inbound member
and grantor with `ADMIN=true`, `INHERIT=false`, `SET=false`; all other inbound
members, grantors or option combinations fail closed. Runtime keeps only the reviewed schema
USAGE/SELECT grants. No application helpers are required. Do not grant runtime
access to Auth users or migration-history tables to make verification easier.

Supply the API variable **`DATABASE_URL`** directly through that approved
runtime-secret workflow. It is excluded from the config repository's normal
sync. Keep `MIGRATION_DATABASE_URL` in the separate protected migration path;
never reuse it as the runtime credential. Config bootstrap/SOPS state and
API deployment mappings must be verified by the responsible operator before
activation. This MR does not invent or activate a secret-sync mechanism.
Credentials, credential-bearing URLs and passwords must not appear in SQL,
Git, MR descriptions, command tracing or logs. Use an approved secret manager
and parameterized provisioning, not a pasted password command.

Verify target identity and TLS for the chosen direct/session-pooler runtime
connection. Pooler login decoration must still produce the expected database
`current_user`/`session_user`; test it through the actual API connection.
Keep `app`, `app_private` and `private` out of hosted Supabase exposed schemas.
The local CLI config exposes only `public` and `graphql_public`; catalog-visible
PostgREST overrides are checked by the verifier, but external hosted settings
must also be inspected. `anon`, `authenticated` and `service_role` have no direct
business-table/schema privileges even if an API key is obtained.

## Coordinated DEV activation (outside this MR preparation)

1. Review and merge the exact migration and compatible API code into protected
   `develop`. Confirm the current head, target identity, approved four-migration
   range, catalog and runtime-secret owner. Arrange a DEV acceptance window.
2. Stage the compatible API revision and prepare the runtime-secret handoff.
   Do not route acceptance traffic through a partially activated combination.
3. Through the authorized serialized protected-develop workflow, apply the
   reviewed migration and require the full post-apply catalog proof. Do not
   apply from a feature/MR pipeline, preview or local feature checkout.
4. Provision runtime LOGIN/password securely, switch API `DATABASE_URL` to the
   restricted identity and activate the compatible API revision together.
   Recycle the old connection pool so old privileged sessions are not retained.
5. Verify actual API role/privileges with the read-only runtime probe, corroborate
   migration history with the migration-only verifier, require `/health/database`
   success, and repeat Atlas/Rif acceptance through the deployed API/pooler.
   Record operator, UTC time, exact app/config SHAs, target and results without
   secrets. Pending hosted gates must be closed before declaring completion.

Deployment-order window: the previous API never sets transaction identity.
Once it uses the restricted role it returns no business rows, even if the new
migration is present. Before the migration, the new API's readiness fails and
the new runtime role cannot support context. Leaving old privileged credentials
in service after the migration can continue bypassing RLS. The prior readiness
probe references the removed `app_private.organizations`, so it also cannot
prove healthy access. Use a maintenance/drain window or a coordinated staged
cutover of all three components: reviewed SQL, compatible API, runtime credential.
If any gate fails, keep traffic closed and investigate; do not disable RLS or
restore a privileged runtime credential to obtain a green readiness check.

No shared DEV schema change, deployed credential switch, PROD action or release
approval is performed by preparing this MR. Production requires its separate
controlled release process.
