# SQL migration workflow

This is the current, authoritative guide: the guarded manual premerge DEV procedure plus the owner-controlled PROD release. Independent exact-revision review follows [REVIEW.md](../REVIEW.md); coordinate work through the GitLab issue/MR per [agents/gitlab-tasks.md](agents/gitlab-tasks.md). The only schema history is the ordered SQL under [supabase/migrations](../supabase/migrations/) and its `manifest.json`; Drizzle maps and queries runtime data but owns no second history. Historical Oct 2026 cutover records are at [database-migrations-history-2026-10.md](archive/database-migrations-history-2026-10.md).

## Local application development

Local web and API use shared Supabase DEV Auth and PostgreSQL. No local PostgreSQL, Supabase stack or Docker is required. API runs at `http://localhost:3001`; web at `http://localhost:3000`.

- Install with the pinned Node/pnpm versions and `pnpm install --frozen-lockfile`; follow [agent execution](agents/agent-execution.md). Do not reinstall before every check or mutate another task's dependency tree.
- Populate `apps/api/.env` from `apps/api/.env.example`: DEV `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, restricted `gymtrack_runtime` `DATABASE_URL`, `PORT=3001`, `CORS_ALLOWED_ORIGINS=http://localhost:3000`.
- Populate `apps/web/.env.local` from `apps/web/.env.example`: same DEV Supabase URL/publishable key and `NEXT_PUBLIC_API_URL=http://localhost:3001`.
- Allow `http://localhost:3000` and `http://localhost:3000/auth/callback` in the existing DEV Auth URL configuration; ask the environment owner if the entry is missing.
- Start `pnpm dev:api` and `pnpm dev:web`; sign in through DEV Auth and make a protected request through web/API. Never call business tables from the browser.
- Approved DEV env files may be read as data with Node `--env-file`; never source, print or commit them. `DATABASE_URL` stays API-only. `MIGRATION_DATABASE_URL` stays out of `.env`, `.env.local`, web config and persistent shell profiles — migration credentials are separate from runtime.

## Author and apply

This is the routine agent path for DEV. See [PROD releases](#prod-releases-owner-controlled) for production authority.

1. Read the tracker issue/MR, dependencies and active shared-DEV blockers; coordinate the single applied-but-unmerged candidate in the GitLab issue/MR per [agents/gitlab-tasks.md](agents/gitlab-tasks.md).
2. Create SQL with `pnpm db:new <name>`, write forward-only SQL plus application changes, then `pnpm db:register`. Registration updates `manifest.json` and auto-generates an unpublished catalog snapshot locally with PG 17 when available; CI verifies determinism. Review checksums and catalog — registration does not prove correctness.
3. Run relevant local checks, commit and push the candidate. Open/update the MR and inspect required CI. Risky changes (grants, RLS, destructive changes, heavy locks) need successful isolated database CI and SQL review before application; a new SQL/catalog revision invalidates that evidence. Use [focused checks](agents/testing-debugging.md#focused-checks) while editing.
4. Preview with `pnpm db:plan:dev` (or `pnpm db:apply:dev --plan`), then apply interactively with `pnpm db:apply:dev` and enter `APPLY DEV` when prompted (auto-loads `.env.dev`, DEV-only `hlycqcypnlycidpgkkyb`, single `postgres.js` executor, secret-free `migration-dev-receipt.json`). Do not bypass confirmation with `--yes` during routine agent runs. If the plan flags a staged cutover / writer-lock migration, implicit apply refuses to cross it: retire and drain legacy writers first, then apply with an explicit `--through <version>` boundary. Under [standing authorization](../AGENTS.md#standing-authorization) an agent may apply task-required migrations to the verified DEV target and enter `APPLY DEV`; all checks and slot requirements still apply. Preserve each receipt before a later apply replaces it.
5. After applying in DEV, verify `/health/database`, affected success and denial paths with owned synthetic fixtures under restricted `gymtrack_runtime`, and compatibility with the deployed app. Run disposable PostgreSQL acceptance as well. If live shared-DEV runtime verification is blocked or unavailable, keep the MR draft or on hold and record the missing verification as a merge blocker until it is completed or explicitly reconciled by the owner. Stop on any failed, timed-out or partial result and inspect live history and catalog before retrying or writing a forward correction. Attach the receipt summary (commit SHA, versions/checksums, DEV target, verification) to the MR, map it to the exact final MR SHA if merge changes it, and merge to `develop` only after the verification gate and other merge requirements are satisfied. The merge records the applied migration without reapplying it.

### Risk policy and MR evidence

Use the [standard MR template](../.gitlab/merge_request_templates/Default.md) to record migration ownership, versions/checksums, receipt and compatibility evidence. This is a team review policy; the CLI cannot infer SQL risk or enforce a remote CI approval.

- **Routine compatible:** small additive changes reviewed to preserve supported app versions; follow steps 1–5.
- **Risky:** grants/RLS, destructive changes, data rewrites or DDL with material locks; push a draft MR first, obtain isolated database CI and SQL review, then apply under the agreed compatibility/recovery plan. Passing CI alone does not authorize destructive shared-DEV writes.
- **No SQL change:** API/web-only work applies no migration; business-table API changes still require database acceptance in CI.

## PROD releases (owner-controlled)

PROD SQL migrations, provider operations, deployments and promotions, merges to `main`, and hosted acceptance are never automatic and remain owner-controlled by default. An agent may execute reviewed PROD steps only under explicit per-release user authorization in the conversation, as defined in [standing authorization](../AGENTS.md#standing-authorization). Full gates, rehearsal and evidence requirements are in [production/database-release.md](production/database-release.md).

1. Merge `develop` -> `main` (`vercel.json` disables auto-deploy on `main`).
2. Wait for `main` CI green and tag `prod-vX.Y.Z`.
3. Run `pnpm db:plan:prod --release <tag> --sha <sha>` -> `pnpm db:apply:prod ...`. SQL must stay backward-compatible with the live API; use Expand -> Deploy -> Contract for renames/drops.
4. Stage Vercel API + Web, verify `/health/database` and smoke test, then promote API then Web.

## Shared DEV coordination

- Git branches share one hosted DEV schema; API-only work needs no SQL application.
- Deliveries missing applied migrations in their manifests can fail verification; preserve the deployed API during pre-merge SQL application.
- Abandoning a branch does not remove its applied SQL. Keep exactly one applied-but-unmerged candidate and clear the blocker only after the exact SQL/checksums are merged and reconciled.
- A failed post-application check can follow successful SQL writes. Inspect history/catalog before retrying; use a reviewed forward correction, never a reset or replay.

## Local tooling

- Running the app needs only the workspace and ignored app env files (`apps/api/.env`, `apps/web/.env.local`) with hosted DEV values; no local PostgreSQL, Supabase CLI or Docker.
- Migration scripts read `MIGRATION_DATABASE_URL` from the process environment and reject it when it equals runtime `DATABASE_URL`.
- The pinned CLI is invoked by `scripts/db/supabase.sh` (`pnpm dlx supabase@<.supabase-cli-version>`, currently 2.118.0); no global install or local stack is required.
- `pnpm test:database` is separate disposable PostgreSQL 17 acceptance (`scripts/db/test-isolated.sh` discovers PostgreSQL 17 on PATH or in standard install locations, with `GYMTRACK_TEST_PG_BIN` as an override); it never connects to hosted DEV/PROD. Full app/repository suites and `pnpm check` are CI gates, not default local handoff requirements.

## Historical boundary notes

The headings below remain so existing links resolve. Their original content is archived verbatim at [database-migrations-history-2026-10.md](archive/database-migrations-history-2026-10.md).

## Onboarding schema and API compatibility (GYM-78/79)

Archived: [GYM-78/79 onboarding notes](archive/database-migrations-history-2026-10.md#onboarding-schema-and-api-compatibility-gym-7879).

## Staged cutover apply (GYM-77)

Archived: [GYM-77 staged cutover](archive/database-migrations-history-2026-10.md#staged-cutover-apply-gym-77).

### Coordinated GYM-77 / GYM-90 / GYM-91 operator checklist

Archived: [GYM-77/90/91 operator checklist](archive/database-migrations-history-2026-10.md#coordinated-gym-77--gym-90--gym-91-operator-checklist).

## Non-negotiable rules

- Never rewrite, rename or reapply applied SQL; use forward corrections. Applied bytes and checksums are immutable history.
- Never bypass history with dashboard SQL or other clients; they do not take the advisory lock. Never use a submitted org/site ID as entitlement.
- Never put `MIGRATION_DATABASE_URL` in app/web runtime or reuse runtime credentials as migration credentials; never point the DEV command at PROD.
- Never weaken tests, grants or policies to obtain a pass; never reset shared DEV or replay a migration blindly.
- Stop and inspect live history/catalog on any uncertain or failed result — a failed post-apply check can follow a successful write. A deployment rollback does not undo SQL.
- Keep one applied-but-unmerged candidate. The advisory lock serializes execution, not compatibility decisions; abandoning a branch does not remove its SQL.
- PROD automation stays disabled. Follow the [production release authority](../AGENTS.md#standing-authorization) for every PROD step. Keep credentials and values out of logs and reports.

See [security](agents/database-security.md), [delivery](simple-delivery.md) and [historical DEV admin incident](archive/incidents/2026-10-02-dev-admin-schema-drift.md). Verify the live PostgreSQL version, creator and target at execution time; CI's PostgreSQL version does not establish the hosted version.
