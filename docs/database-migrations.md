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

The apply sequence checks exact current develop, verifies the fixed DEV ref/API/session-pooler host and username, lists history, verifies the reviewed local SQL hashes and live preconditions, dry-runs, repeats catalog and current-develop checks immediately before apply, applies without vault/seed/role/reset/repair/include-all operations, lists history again, then verifies live catalogs in a read-only transaction. Only the three currently reviewed migrations (`20260928225500`, `20260929120000`, `20260930120000`) are allowed; adding another migration requires reviewing and updating the explicit hash/range guard. A completed security migration is accepted as an idempotent no-op only when its live catalog proof also passes.

The target registry records DEV `verified: true`: its project identity was independently verified through read-only CLI inspection. The repository owner confirmed that `MIGRATION_DATABASE_URL` is now configured in GitLab. No credential value was requested or recorded. Migration execution is still pending independent approval of the follow-up MR and merge into protected develop. After those gates pass, the serialized manual `migrate_dev` job must verify the credential's DEV session-pooler identity and current live migration preconditions before applying the pending security migration. Leave PROD metadata untouched; do not run tag creation or production deployment for this milestone.

The API's `DATABASE_URL` is separate and must use a dedicated non-`BYPASSRLS` runtime role. API database readiness checks `current_user`, `session_user`, `rolbypassrls`, and `row_security_active('app_private.organizations')`; it reports unavailable unless the session uses that restricted role with RLS active. Startup requires `DATABASE_URL`. This checkout has no API runtime credential, so it cannot prove the deployed role identity or successful readiness. Do not deploy until an administrator provisions the restricted role and verifies readiness through the actual API connection.

The workflow must receive independent approval and be merged into develop, and have its manual job explicitly started before a pending migration can be applied. The existing read-only CLI inspection confirmed DEV ref `hlycqcypnlycidpgkkyb` and migration `20260928225500`; the new forward migration remains pending. Its SQL moves the existing public table, preserving rows, into `app_private`, enables and forces RLS, and removes direct grants. It must be reviewed against the live DEV schema and run through the authorized serialized workflow.

Do not edit shared schema in the Supabase dashboard. Dashboard inspection is allowed. Dry-run/listing is not proof of successful remote application. A schema migration failure closes the delivery latch; inspect actual schema and migration history, then use an explicit forward fix/recovery. Do not reset shared DEV as ordinary setup.

Remote replay cannot be equated with a full project reset: Supabase Auth users, custom roles, provider settings and storage configuration have separate lifecycle. Do not copy DEV records or Auth users to PROD.
