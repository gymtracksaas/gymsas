# SQL migration workflow

The only schema history is the ordered SQL under [supabase/migrations](../supabase/migrations/). Inspect existing migrations, `manifest.json`, `scripts/db/catalogs` and [environment targets](environments.md) before authoring. Drizzle maps and queries runtime data; it does not create another migration history. The Admin Lite reconciliation `20261002114404` is part of canonical registered history; extend it with new forward SQL rather than recreating or modifying it.

## Author and apply

1. Read the Linear issue, dependencies and active shared-DEV blockers.
2. Identify the migration owner and affected API/frontend issues.
3. Coordinate one applied-but-unmerged schema candidate at a time.
4. Create SQL with `pnpm db:new <name>`.
5. Write backward-compatible SQL and update corresponding Drizzle mappings.
6. Run `pnpm db:register`.
7. Review/update the generated `scripts/db/catalogs/<version>.json`. Registration copies prior expectations; it does not infer the new schema.
8. Run relevant checks and commit the candidate.
9. Supply approved DEV `MIGRATION_DATABASE_URL` separately from runtime env.
10. Inspect: `bash scripts/db/migrate.sh list dev` and `bash scripts/db/migrate.sh dry-run dev`.
11. Apply: `pnpm db:apply:dev`. The authorized operator confirms `APPLY DEV` in an interactive terminal.
12. Inspect successful post-verification and `migration-dev-receipt.json`.
13. Run the branch API against DEV with restricted runtime credentials.
14. Test changed behavior and compatibility with the deployed API.
15. Record evidence in Linear/MR and merge promptly after review.

Carry compatibility/integrity constraints, reviewed grants and policies in the SQL itself; avoid destructive changes during overlapping app revisions without a dedicated procedure. Registration records checksums and copies the prior catalog; review the registered checksums and the expected catalog/policy snapshot, because registration does not prove correctness. Never rewrite an applied SQL file or bless an unexpected catalog.

Step 8 means `pnpm test:database` for real isolated PostgreSQL/RLS checks and `pnpm check` for affected application/delivery behavior. On Windows use the repository's Git Bash path for shell wrappers and check script prerequisites rather than assuming shell parity. CI checks historical SQL bytes and current-head history.

Steps 9-12 use the authorized migration credential from the approved secret channel, not an app env file or chat. The wrapper accepts `list|dry-run|apply`; `pnpm db:plan` is the dry-run alias. The interactive command verifies the DEV target and registered checksums, dry-runs, locks, applies and verifies. The ignored secret-free `migration-dev-receipt.json` is local evidence, not production approval.

Step 13 uses the restricted API `DATABASE_URL`; `node scripts/db/verify-api-runtime.mjs` reports that login's identity proof. Merge the exact applied SQL, manifest and catalog promptly into `develop`: until then older CI can reject newer DEV history. Protected-develop legacy `migrate_dev` is manual; coordinated `deliver_dev` applies reviewed migrations when enabled. Feature/MR jobs and previews never write hosted schemas.

## Shared DEV coordination

- Git branches share one hosted DEV schema.
- API-only work requires no SQL application.
- Applied-but-unmerged migrations are tracked as coordination blockers.
- Deliveries missing those migrations in their manifests can fail verification.
- Preserve the deployed API during pre-merge SQL application.
- Applied/registered migration bytes are immutable; use forward corrections.
- Abandoning a branch does not remove its applied SQL.
- A migration lock serializes execution, not compatibility decisions.
- Dry-run lists pending work; it does not execute or validate SQL behavior.
- Post-application failure can follow successful SQL writes. Inspect history/catalog before retrying.
- PROD follows the existing reviewed release procedure.

## Local tooling

- Running the app needs the installed workspace plus a runtime env file built from the committed `*.env.example` names (`apps/api/.env`; the web app's `.env.local`).
- Migration scripts read `MIGRATION_DATABASE_URL` from the process environment and reject it when it equals the runtime `DATABASE_URL`.
- The pinned Supabase CLI is invoked by the repo: `scripts/db/supabase.sh` runs `pnpm dlx supabase@<.supabase-cli-version>` (currently 2.118.0). A global CLI install and a local Supabase/Docker stack are not required for this remote procedure.
- `pnpm test:database` still needs PostgreSQL binaries for its disposable cluster (`scripts/db/test-isolated.sh`, `GYMTRACK_TEST_PG_BIN`); the `validate_database` job runs that script on `postgres:16.15-bookworm`.

## Security and recovery

Target identity alone is not write authorization. SQL creation of restrictions and a login's password provisioning are separate. API `DATABASE_URL` is the restricted runtime credential; migration credentials never enter ordinary API/web runtime. A failed post-apply check may follow a successful SQL write. Inspect the live migration history, catalog and last step before retrying; use a new forward migration or reviewed recovery, never history rewrite, guard bypass or shared DEV reset. Database rollback is not implied by a failed deployment.

The interactive local command shares a PostgreSQL advisory lock with CI, but dashboard edits or other SQL clients do not acquire that lock. Its receipt confirms that command's result, not every web/API acceptance journey. The protected legacy `migrate_dev` job requires a manual action; coordinated `deliver_dev` uses a single app-owned lock and produces a delivery receipt. Check the actual current-head job and live target before reporting a migration applied. PROD SQL application is performed only inside the reviewed manual `deliver_prod` release, with separately verified creator/target and approved exact candidate; never point the DEV local command at PROD.

See [security](agents/database-security.md), [delivery](simple-delivery.md), and [historical DEV admin incident](archive/incidents/2026-10-02-dev-admin-schema-drift.md). Verify the actual hosted PostgreSQL version/creator and target at execution time; CI's PostgreSQL version does not establish hosted version.
