# SQL migration workflow

The ordered SQL files in `supabase/migrations/` in `trackgym101/gymsas` are the only schema history. Drizzle and other ORMs may query the database but must not create another migration history. Never edit or rename an applied migration; add a reviewed forward migration.

## Create and review a migration

Use the root scripts so the migration is named and registered with its reviewed catalog expectations:

```sh
pnpm db:new descriptive_change
# Edit the generated SQL and required catalog expectations.
pnpm db:register
pnpm check
```

Review dependencies, compatibility, data impact, RLS and grants. Keep changes forward-compatible when old and new application revisions may overlap. Schema expectations and isolated database tests are part of migration review; do not automatically bless a new catalog snapshot.

## DEV delivery

The app repository owns the protected `develop` integration branch, DEV migration and coordinated deployment. The protected app pipeline provides the serialized write boundary: it validates the exact app commit and migration range, checks the live target and catalog, applies reviewed SQL, syncs selected encrypted config from `gymsas-config`, builds the web/API pair, checks runtime readiness and smoke tests, then updates stable aliases. Migration credentials are protected and masked GitLab variables scoped to the migration environment; MR and feature pipelines never receive them. Feature branches, MR pipelines and previews never write shared DEV schema. Shared DEV is common across developers and previews, so use synthetic fixtures and coordinate destructive acceptance work. Do not apply schema from a local feature checkout or dashboard.

Only a successful `deliver_dev` job with its `delivery.json` artifact proves the coordinated delivery completed. A merge, pipeline success, migration dry run or Vercel deployment alone is not sufficient evidence. Investigate failed or canceled deliveries before retrying; a SQL or deploy failure does not roll back earlier completed steps.

## Credential and runtime boundary

`MIGRATION_DATABASE_URL` is for migration execution only. The API uses its separate `DATABASE_URL`, which must authenticate as restricted `gymtrack_runtime`. Never substitute one for the other or expose either credential to browser code. The runtime role remains non-superuser and non-`BYPASSRLS`, owns no business tables, and has no `CREATEDB`, `CREATEROLE` or replication privileges. Keep RLS enabled and forced on protected business tables; do not broaden grants to make validation pass. API business authorization uses the verified JWT identity propagated transaction-locally; browser code uses Supabase for Auth, not direct access to Gymtrack business schemas.

Target identity and migration history are recorded in [the environment register](environments.md) and machine-readable [target file](environments.json). Read-only inspection or a dry run does not authorize writes. The canonical Admin Lite database foundation, including `app.organizations.status`, is migration `20261002114404`; application Admin authorization remains in progress. Do not recreate that foundation or edit its applied SQL.

See [coordinated delivery](simple-delivery.md) for config synchronization and deployment, and [the controlled release runbook](releases/production.md) for the separate PROD boundary.
