# SQL migration workflow

The only schema history is the ordered SQL files under `supabase/migrations/` in `trackgym101/gymsas`. Drizzle or another ORM may query/map the database later but must not generate a second migration history. Wave 0 creates no business schema and does not reset or alter a remote project.

## Toolchain and authoring

Supabase CLI is pinned to `2.118.0` in `.supabase-cli-version`; `scripts/db/supabase.sh` invokes that exact version through pnpm. No local Supabase or Docker service is required.

DEV project identity and migration history are recorded in `docs/environments.md` and `docs/environments.json`. Identity verification does not authorize schema writes. Read-only commands may use a migration-only direct database credential supplied outside Git:

```bash
cp apps/api/.env.example apps/api/.env
# Fill only verified DEV identifiers and use an authorized local secret source.
./scripts/db/migrate.sh list dev
./scripts/db/migrate.sh dry-run dev
./scripts/db/supabase.sh migration new descriptive_change
```

Review the generated SQL for dependencies, compatibility, permissions and data impact. Feature MRs target `develop`; keep it synchronized with the reviewed `main` baseline and reconcile SQL meaning and timestamp order, not only Git conflicts. Never rename/rewrite an applied migration; add a forward fix. Keep migrations additive when old and new app revisions overlap.

`MIGRATION_DATABASE_URL` is a credential-bearing direct PostgreSQL URL supplied from an approved secret store; never paste it into a command, issue, log, or committed env file. `list` and `dry-run` are read-only. The protected, serialized, manual DEV CI job is the only write path and runs only on `develop` after reviewed migration SQL changes. Feature checkouts cannot apply migrations. Do not use ad hoc `db push`, reset, repair, or dashboard edits as substitutes. No PROD link, credential, or write is allowed in this workflow.

The DEV identity is recorded as verified from the prior read-only CLI check. This does not verify the migration credential or runtime role. The CI write job remains blocked until an administrator provisions a restricted `MIGRATION_DATABASE_URL` and enables `DEV_MIGRATION_AUTHORIZED` after reviewing the role and protected environment settings. Direct CLI inspection was read-only.

The API's `DATABASE_URL` is separate and must use a dedicated non-`BYPASSRLS` runtime role. API database readiness checks `current_user`, `session_user`, `rolbypassrls`, and `row_security_active('app_private.organizations')`; it reports unavailable unless the session uses that restricted role with RLS active. Startup requires `DATABASE_URL`. This checkout has no API runtime credential, so it cannot prove the deployed role identity or successful readiness. Do not deploy until an administrator provisions the restricted role and verifies readiness through the actual API connection.

The authorized integration workflow must be established and reviewed before a pending migration can be applied. The existing read-only CLI inspection confirmed DEV ref `hlycqcypnlycidpgkkyb` and migration `20260928225500`; the new forward migration remains pending. Its SQL moves the existing public table, preserving rows, into `app_private`, enables and forces RLS, and removes direct grants. It must be reviewed against the live DEV schema and run through the authorized serialized workflow.

Do not edit shared schema in the Supabase dashboard. Dashboard inspection is allowed. Dry-run/listing is not proof of successful remote application. A schema migration failure closes the delivery latch; inspect actual schema and migration history, then use an explicit forward fix/recovery. Do not reset shared DEV as ordinary setup.

Remote replay cannot be equated with a full project reset: Supabase Auth users, custom roles, provider settings and storage configuration have separate lifecycle. Do not copy DEV records or Auth users to PROD.
