---
name: safe-migration
description: Author and check Gymtrack SQL migrations, and apply them safely to shared DEV before the merge. Use for any schema, RLS, grant, index, or SQL migration change.
---

# Author and apply a Gymtrack SQL migration

Follow [docs/database-migrations.md](../../../docs/database-migrations.md). Under the [local verification rule](../../../AGENTS.md#local-verification), local database suites and `EXPLAIN` runs need the owner's request. Registering, applying and verifying your own pull request's migration on DEV does not: [do it without asking](../../../docs/agents/workflow.md#work-without-asking). The gates below still block an apply or a merge when their proof is missing.

1. **Protect migration history and the shared DEV slot:**
   - Ordered SQL under `supabase/migrations/` and its `manifest.json` is the only schema history. Never generate Drizzle migrations, never edit/rename/reapply applied SQL, and never bypass history with dashboard SQL.
   - Confirm no other applied-but-unmerged migration currently holds the single shared DEV slot before applying.
2. **Author and register:**
   - Create forward-only, backward-compatible SQL with `pnpm db:new <name>` (use Expand -> Deploy -> Contract for drops or renames).
   - Run `pnpm db:register` and inspect `manifest.json` checksums and the generated catalog. Update `reviewedSelectColumns` in `scripts/db/runtime-contract.mjs` when runtime columns change.
   - Never attach `SECURITY DEFINER` helpers to `SELECT` policies. A `private.*` `INSERT ... WITH CHECK` helper must pin `search_path`, fail closed on a `NULL` actor, call `private.credential_gate_allows_business_access()`, join the migration-gated allowlist in `scripts/db/verify-state.mjs` (its script tests run in CI), and have direct-call negative tests under `gymtrack_runtime`.
   - Every new/altered RLS policy must wrap `current_setting(...)` in a scalar `(SELECT ...)` InitPlan, name explicit target roles (`TO gymtrack_runtime` / `TO authenticated`), and have B-tree index coverage for its filter columns. Avoid correlated `EXISTS` subplans on high-row tables (`payments`, `membership_periods`, `customers`) without proving both selective and scan plans via `EXPLAIN (ANALYZE, BUFFERS)`; if that was not requested, avoid the pattern or record the missing proof as a merge blocker. Check DDL/index lock impact on live tables (`app.payments`, `app.customers`) and keep `SET LOCAL lock_timeout` / `statement_timeout` bounded.
3. **Require isolated PostgreSQL 17 acceptance before DEV:**
   - Write positive and negative tenant/site/role assertions under restricted `gymtrack_runtime`. The proof is a green `pnpm test:database` when the owner requested a local run, or otherwise all three `database-validation` jobs (`suites`, `policies` and `release`) in CI for the current revision. Never apply to DEV without one of them.
   - For **risky changes** (grants, RLS, destructive DDL, data rewrites, heavy locks), push a Draft PR to `develop`. Before applying to DEV, record your SQL review and verify all three `database-validation` jobs (`suites`, `policies` and `release`) on the automatic [GymTrack CI](../../../docs/ci-cd.md#checks-and-merge-gate) run for the current revision. Recheck after SQL or catalog changes.
4. **Apply to DEV with the guarded CLI only:**
   - Preview with `pnpm env:run MIGRATION_DATABASE_URL pnpm db:plan:dev`, then apply interactively with `pnpm env:run MIGRATION_DATABASE_URL pnpm db:apply:dev` and type `APPLY DEV` yourself (never bypass with `--yes`, never mix `MIGRATION_DATABASE_URL` port `5432` with runtime `DATABASE_URL` port `6543`, never point DEV commands at PROD).
   - If the plan flags a staged cutover / writer-lock migration, retire and drain legacy writers first, then apply with an explicit `--through <version>` boundary.
   - Preserve each `migration-dev-receipt.json` before a later apply replaces it. Stop immediately on any failed, timed-out, or partial result and inspect live history/catalog before retrying or writing a forward correction.
5. **Verify and record evidence (with merge hold):**
   - Verify `/health/database`, affected allow/deny paths under `gymtrack_runtime`, and compatibility with the deployed API.
   - If live shared-DEV restricted-runtime verification is unavailable or blocked after SQL is applied, find another safe way to run it and keep the PR in **Draft** until it passes. The migration user cannot `SET ROLE gymtrack_runtime` on DEV: use the API's own `DATABASE_URL`.
   - Record versions, checksums, applied SHA, and secret-free `migration-dev-receipt.json` summary in the PR `## Database migration` section. PROD migrations remain strictly owner-controlled ([author and apply](../../../docs/database-migrations.md#author-and-apply)).

## Done when

- Report pending registration and hold the merge until forward-only SQL is registered with verified checksums and isolated acceptance is green locally or in CI, or named as not run (risky changes also need both GitHub database checks and SQL review before DEV apply).
- After the DEV apply: shared DEV slot, compatibility check, restricted-runtime verification (or explicit Draft/hold merge blocker), and preserved secret-free receipt summary are mapped to the exact PR SHA with zero secrets printed or committed.
