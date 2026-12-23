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
   - Never attach `SECURITY DEFINER` helpers to `SELECT` policies. A `private.*` `INSERT ... WITH CHECK` helper must pin `search_path`, fail closed on a `NULL` actor, call `private.credential_gate_allows_business_access()`, join the migration-gated allowlist in `scripts/db/verify-state.mjs` (then run `pnpm test:delivery`), and have direct-call negative tests under `gymtrack_runtime`.
   - Every new/altered RLS policy must wrap `current_setting(...)` in a scalar `(SELECT ...)` InitPlan, name explicit target roles (`TO gymtrack_runtime` / `TO authenticated`), and have B-tree index coverage for its filter columns. Avoid correlated `EXISTS` subplans on high-row tables (`payments`, `membership_periods`, `customers`) without proving both selective and scan plans via `EXPLAIN (ANALYZE, BUFFERS)`. Check DDL/index lock impact on live tables (`app.payments`, `app.customers`) and keep `SET LOCAL lock_timeout` / `statement_timeout` bounded.
3. **Run isolated PostgreSQL 17 acceptance first:**
   - Run `pnpm test:database` with both positive and negative tenant/site/role assertions under restricted `gymtrack_runtime`.
   - For **risky changes** (grants, RLS, destructive DDL, data rewrites, heavy locks), push a Draft MR and obtain SQL review plus green `database-validation` for the exact SQL and catalog revision **before** applying to DEV using standalone `validation-gate` (auto-discovery skips drafts and the status publisher rejects reporting to drafts). Once the MR is Ready at that exact SHA, run `validation-gate` — it automatically reuses the passing run's trusted `plan-policy-1` artifact to publish the GitHub status via `publish-verified-status.yml` without re-running full CI.
4. **Apply to shared DEV only through the guarded CLI:**
   - Preview with `pnpm db:plan:dev` (on a machine without `.env.dev`, prefix both commands with `pnpm env:run MIGRATION_DATABASE_URL`), then apply interactively with `pnpm db:apply:dev` and type `APPLY DEV` (never bypass with `--yes`, never mix `MIGRATION_DATABASE_URL` port `5432` with runtime `DATABASE_URL` port `6543`, never point DEV commands at PROD).
   - If the plan flags a staged cutover / writer-lock migration, retire and drain legacy writers first, then apply with an explicit `--through <version>` boundary.
   - Preserve each `migration-dev-receipt.json` before a later apply replaces it. Stop immediately on any failed, timed-out, or partial result and inspect live history/catalog before retrying or writing a forward correction.
5. **Verify and record evidence (with merge hold):**
   - Verify `/health/database`, affected allow/deny paths under `gymtrack_runtime`, and compatibility with the deployed API.
   - If live shared-DEV restricted-runtime verification is unavailable or blocked after SQL is applied, keep the MR **Draft or on hold** and record the missing verification as a merge blocker until it passes or the owner explicitly reconciles it.
   - Record versions, checksums, applied SHA, and secret-free `migration-dev-receipt.json` summary in the MR `## Database migration` section. PROD migrations remain strictly owner-controlled ([author and apply](../../../docs/database-migrations.md#author-and-apply)).

## Done when

- Forward-only SQL is registered with verified checksums and `pnpm test:database` is green (plus standalone `validation-gate` `database-validation` and SQL review before DEV apply for risky changes).
- Shared DEV slot, compatibility check, restricted-runtime verification (or explicit Draft/hold merge blocker), and preserved secret-free receipt summary are mapped to the exact MR SHA with zero secrets printed or committed.
