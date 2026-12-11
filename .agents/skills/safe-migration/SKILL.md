---
name: safe-migration
description: Author, verify, and apply Gymtrack SQL migrations safely across isolated PostgreSQL 17 and shared DEV. Use for any schema, RLS, grant, index, or SQL migration change.
---

# Author and apply a Gymtrack SQL migration

Follow [docs/database-migrations.md](../../../docs/database-migrations.md).

1. **Protect migration history and the shared DEV slot:**
   - Ordered SQL under `supabase/migrations/` and its `manifest.json` is the only schema history. Never generate Drizzle migrations, never edit/rename/reapply applied SQL, and never bypass history with dashboard SQL.
   - Confirm no other applied-but-unmerged migration currently holds the single shared DEV slot before applying.
2. **Author and register:**
   - Create forward-only, backward-compatible SQL with `pnpm db:new <name>` (use Expand -> Deploy -> Contract for drops or renames).
   - Run `pnpm db:register` and inspect `manifest.json` checksums and the generated catalog. Update `reviewedSelectColumns` in `scripts/db/runtime-contract.mjs` when runtime columns change.
3. **Run isolated PostgreSQL 17 acceptance first:**
   - Run `pnpm test:database` with both positive and negative tenant/site/role assertions under restricted `gymtrack_runtime`.
   - For **risky changes** (grants, RLS, destructive DDL, data rewrites, heavy locks), push a Draft MR and obtain green isolated database CI plus SQL review **before** applying to DEV.
4. **Apply to shared DEV only through the guarded CLI:**
   - Preview with `pnpm db:plan:dev`, then apply interactively with `pnpm db:apply:dev` and type `APPLY DEV` (never bypass with `--yes`, never mix `MIGRATION_DATABASE_URL` port `5432` with runtime `DATABASE_URL` port `6543`, never point DEV commands at PROD).
   - Stop immediately on any failed, timed-out, or partial result and inspect live history/catalog before retrying or writing a forward correction.
5. **Verify and record evidence:**
   - Verify `/health/database`, affected allow/deny paths under `gymtrack_runtime`, and compatibility with the deployed API.
   - Record versions, checksums, applied SHA, and secret-free `migration-dev-receipt.json` summary in the MR `## Database migration` section. PROD migrations remain strictly owner-controlled ([author and apply](../../../docs/database-migrations.md#author-and-apply)).

## Done when

- Forward-only SQL is registered with verified checksums and `pnpm test:database` is green.
- Shared DEV slot, compatibility check, and secret-free receipt summary are mapped to the exact MR SHA (zero secrets printed or committed).
