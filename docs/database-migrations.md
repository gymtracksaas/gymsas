# SQL migration workflow

The only schema history is the ordered SQL files under `supabase/migrations/` in `trackgym101/gymsas`. Drizzle or another ORM may query/map the database later but must not generate a second migration history. Wave 0 creates no business schema and does not reset or alter a remote project.

## Toolchain and authoring

Supabase CLI is pinned to `2.118.0` in `.supabase-cli-version`; `scripts/db/supabase.sh` invokes that exact version through pnpm. No local Supabase or Docker service is required.

DEV project identity and migration history are recorded in `docs/environments.md` and `docs/environments.json`. Identity verification does not authorize schema writes. Read-only commands use the same migration-only DEV session-pooler credential supplied outside Git:

```bash
cp apps/api/.env.example apps/api/.env
# Fill only verified DEV identifiers and use an authorized local secret source.
./scripts/db/migrate.sh list dev
./scripts/db/migrate.sh dry-run dev
./scripts/db/supabase.sh migration new descriptive_change
```

Review the generated SQL for dependencies, compatibility, permissions and data impact. Feature MRs target `develop`; keep it synchronized with the reviewed `main` baseline and reconcile SQL meaning and timestamp order, not only Git conflicts. Never rename/rewrite an applied migration; add a forward fix. Keep migrations additive when old and new app revisions overlap.

## Governed DEV execution

Protected `develop` is the authorized DEV integration branch: develop → DEV Supabase → Vercel Preview. Main promotion is not required for DEV migration execution. Production remains out of scope.

`migrate_dev` is a blocking manual job available only in protected `develop` push pipelines, after `validate_application` passes. Manual execution permits the maintainer to confirm the live preconditions and approved pending range before writing shared DEV. It has `resource_group: gymtrack-dev-db-migrations`, is non-interruptible, and invokes only `scripts/db/migrate.sh apply dev`. Main, MR, feature, tag, schedule and web pipelines cannot run this job. A failed job must be investigated before any retry; serialization prevents concurrent executions, while catalog checks reject unexpected state.

The repository owner confirmed that the migration-only variable `MIGRATION_DATABASE_URL` is now configured in GitLab. It must be protected, masked, hidden where supported, with expansion disabled and environment scope `dev-migrations`. It must contain the authorized DEV migration/admin identity through the Supabase shared **session pooler** `aws-1-eu-west-1.pooler.supabase.com:5432/postgres`, using username `postgres.hlycqcypnlycidpgkkyb` and encrypted TLS enforced with `sslmode=require`. `verify-full` would require installing/configuring the trusted Supabase CA certificate in the CI environment; the current DEV migration CI deliberately uses `require` so encryption remains mandatory without depending on an unavailable local CA chain. This is migration CI only, DEV only, and never the API runtime credential; plaintext (`sslmode=disable`) remains rejected. The direct `db.hlycqcypnlycidpgkkyb.supabase.co:5432` endpoint is intentionally rejected for GitLab CI because the live runner resolved it to IPv6 and could not connect. It is never the API `DATABASE_URL`, never a service-role API credential, and never an artifact. Disallow CI debug tracing. The CLI wrapper buffers and redacts connection strings/passwords before logging; catalog errors suppress credential details.

The apply sequence checks exact current develop, verifies the fixed DEV ref/API/session-pooler host and username, lists history, verifies the reviewed local SQL hashes and live preconditions, dry-runs, repeats catalog and current-develop checks immediately before apply, applies without vault/seed/role/reset/repair/include-all operations, lists history again, then verifies live catalogs in a read-only transaction. The explicit hash/range guard registers the three existing migrations (`20260928225500`, `20260929120000`, `20260930120000`) and the proposed `20261001100914` database-security foundation. The new range becomes authorized only after this MR is reviewed and merged; later migrations still require review and a guard update. A completed security migration is accepted as an idempotent no-op only when its live catalog proof also passes.

The target registry records DEV `verified: true` for project identity, and the repository owner confirmed that the migration-only variable is configured in GitLab. Neither fact verifies the API's database identity or authorizes a feature checkout to write shared DEV. The supplied audit received on 2026-10-01 reports all three historical migrations applied, organizations in `app` with ENABLE/FORCE RLS and no policies, and the other three business tables with RLS disabled. Its capture time and execution origin were not supplied. A query reporting `postgres` is not API runtime evidence. This task performed no fresh hosted verification or shared schema writes.

The API's separate `DATABASE_URL` must log in directly as `gymtrack_runtime`, a non-superuser/non-BYPASSRLS role that owns none of the four business tables. Readiness verifies both connection identities, ownership (including owner-role membership), and ENABLE/FORCE/effective RLS on `app.organizations`, `app.sites`, `app.staff_memberships` and `app.site_assignments`. `/health` remains liveness; `/health/database` fails closed with a generic 503 when any check fails. Startup still requires `DATABASE_URL`.

See [database security and coordinated activation](database-security-foundation.md) for configuration prerequisites, the deployment-order window and evidence gates. `node scripts/db/verify-api-runtime.mjs` uses only the authorized API `DATABASE_URL` and prints non-secret role/catalog observations. If runtime cannot read migration history, do not grant it migration privileges: corroborate history using the authorized read-only migration verifier instead. API credentials were unavailable during this task, so hosted runtime identity/readiness verification remains pending.

The catalog verifier accepts each historical reviewed prefix before activation and requires the full four-migration history afterward. It checks exact policy predicates/roles/commands, table owners, RLS, role attributes and membership, schema/table/column effective grants, index/constraint validity, and catalog-visible PostgREST schema overrides. Historical migration checksums are unchanged. Differences fail closed; inspect them read-only rather than bypassing the guard. The first historical Supabase observation has organizations RLS enabled; a bare replay of its SQL does not enable RLS until the second migration.

Do not edit shared schema in the Supabase dashboard. Dashboard inspection is allowed. Dry-run/listing is not proof of successful remote application. A schema migration failure closes the delivery latch; inspect actual schema and migration history, then use an explicit forward fix/recovery. Do not reset shared DEV as ordinary setup.

Remote replay cannot be equated with a full project reset: Supabase Auth users, custom roles, provider settings and storage configuration have separate lifecycle. Do not copy DEV records or Auth users to PROD.
