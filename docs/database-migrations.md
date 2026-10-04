# SQL migration workflow

The only schema history is the ordered SQL under [supabase/migrations](../supabase/migrations/). Inspect existing migrations, `manifest.json`, `scripts/db/catalogs` and [environment targets](environments.md) before authoring. Drizzle maps and queries runtime data; it does not create another migration history. Supabase CLI is pinned in `.supabase-cli-version`.

1. Run `pnpm db:new <name>`; write forward SQL, compatibility/integrity constraints, reviewed grants and policies. Avoid destructive changes during overlapping app revisions without a dedicated procedure.
2. Run `pnpm db:register`. Review the registered checksums and expected catalog/policy snapshot; registration does not prove correctness. Never rewrite an applied SQL file or bless an unexpected catalog.
3. Run `pnpm test:database` for real isolated PostgreSQL/RLS checks and `pnpm check` for affected application/delivery behavior. CI also checks historical SQL bytes and current-head history.
4. For an authorized *shared DEV* application, coordinate with the team, supply `MIGRATION_DATABASE_URL` through the approved secret channel (not an app env file or chat), and run `pnpm db:apply:dev` from an interactive terminal. Its prompt requires `APPLY DEV`; it checks target/history/catalog, dry-runs, locks, applies and verifies. The ignored secret-free `migration-dev-receipt.json` is local evidence, not production approval.
5. Merge the exact applied SQL, manifest and catalog promptly into `develop`. Until then older CI can reject newer DEV history. Protected-develop legacy `migrate_dev` is manual; coordinated `deliver_dev` applies reviewed migrations when enabled. Feature/MR jobs and previews never write hosted schemas.

Target identity alone is not write authorization. SQL creation of restrictions and a login's password provisioning are separate. API `DATABASE_URL` is the restricted runtime credential; migration credentials never enter ordinary API/web runtime. A failed post-apply check may follow a successful SQL write. Inspect the live migration history, catalog and last step before retrying; use a new forward migration or reviewed recovery, never history rewrite, guard bypass or shared DEV reset. Database rollback is not implied by a failed deployment.

See [security](agents/database-security.md), [delivery](simple-delivery.md), and [historical DEV admin incident](archive/incidents/2026-10-02-dev-admin-schema-drift.md). Verify the actual hosted PostgreSQL version/creator and target at execution time; CI's PostgreSQL version does not establish hosted version.
