# SQL migration workflow

The only schema history is the ordered SQL files under `supabase/migrations/` in `trackgym101/gymsas`. Drizzle or another ORM may query/map the database later but must not generate a second migration history. Wave 0 creates no business schema and does not reset or alter a remote project.

## Toolchain and authoring

Supabase CLI is pinned to `2.118.0` in `.supabase-cli-version`; `scripts/db/supabase.sh` invokes that exact version through pnpm. No local Supabase or Docker service is required.

After DEV is verified, its non-secret identity is recorded in both `docs/environments.md` and `docs/environments.json`, and a migration-only direct database credential is made available outside Git:

```bash
cp apps/api/.env.example apps/api/.env
# Fill only verified DEV identifiers and use an authorized local secret source.
./scripts/db/migrate.sh list dev
./scripts/db/migrate.sh dry-run dev
./scripts/db/supabase.sh migration new descriptive_change
```

Review the generated SQL for dependencies, compatibility, permissions and data impact. Update from current `main` before merging and reconcile SQL meaning and timestamp order, not only Git conflicts. Never rename/rewrite an applied migration; add a forward fix. Keep migrations additive when old and new app revisions overlap.

`MIGRATION_DATABASE_URL` is a credential-bearing direct PostgreSQL URL supplied from an approved secret store; never paste it into a command, issue, log, or committed env file. `list` and `dry-run` use it read-only. `apply dev` is restricted by the script to a main-branch push pipeline and rechecks that the pipeline SHA is still current main before and after the dry-run. The current environment registry is unverified, so all remote migration commands fail closed. Feature/MR pipelines have no schema-write job. A production release uses its exact candidate manifest and a separate PROD guard; this DEV-only command cannot target PROD.

The integration workflow lists history, runs `supabase db push --db-url ... --dry-run`, applies with `--skip-vault` and without `--include-all`, then records the resulting migration list. Target validation requires a registered DEV API URL and a direct database hostname for the same project ref. Supabase CLI applies only local migrations missing from remote history; an empty pending set is intended to be a no-op. This no-pending remote behavior remains unverified until an authorized Gymtrack DEV project is available.

Do not edit shared schema in the Supabase dashboard. Dashboard inspection is allowed. Dry-run/listing is not proof of successful remote application. A schema migration failure closes the delivery latch; inspect actual schema and migration history, then use an explicit forward fix/recovery. Do not reset shared DEV as ordinary setup.

Remote replay cannot be equated with a full project reset: Supabase Auth users, custom roles, provider settings and storage configuration have separate lifecycle. Do not copy DEV records or Auth users to PROD.
