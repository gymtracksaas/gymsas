# Delivery and coordination

This guide owns the active delivery routes and the supervised DEV
coordination sequence.
For PROD releases, use [production/rollout.md](production/rollout.md).

## Active delivery state

- **Application repository:** GitHub `gymtracksaas/gymsas` (development targets
  `develop`; reviewed production releases target `main`).
- **Configuration repository:** GitHub [`trackgym101/-gymsas-config`](https://github.com/trackgym101/-gymsas-config)
  (`main`), owning SOPS-encrypted values, `variables.json`, and target
  definitions ([workflow guide](https://github.com/trackgym101/-gymsas-config/blob/main/docs/WORKFLOW.md),
  [environment guide](https://github.com/trackgym101/-gymsas-config/blob/main/docs/ENVIRONMENTS.md)).
  If the link fails, ask the owner for access or its current
  location, and do not guess another repository.
- **CI and deployment:** GitHub Actions validates PRs and both branches. Vercel builds DEV from develop. A merge into `main` can start the [automated release](production/rollout.md#automated-release). GitHub Actions owns config-only
  DEV sync gated by `CONFIG_DEV_DELIVERY_ENABLED=true`.
- **SQL migrations:** The guarded manual premerge DEV procedure in
  [database-migrations.md](database-migrations.md) remains authoritative.
- **Target registry:** [environments.json](environments.json) maps the verified
  DEV and PROD Supabase project refs. Always verify live targets before any
  write or release.

| Change | Repository & target | Delivery consequence |
| --- | --- | --- |
| Web/API or SQL | App pull request into `develop` | GitHub Actions (`validation-gate`) + exact-SHA review or a recorded [owner exception](ci-cd.md#record-review-or-an-owner-exception). The merge deploys DEV |
| DEV config/vars | Config repository → `main` (DEV web or API) | Config-only DEV sync when enabled; does not migrate SQL or prove app deployment |
| PROD config/vars | Config repository → `main` (PROD web or API) | Config change only; PROD app deployment stays owner-controlled |
| PROD release | Reviewed `develop` → `main` | The merge can deploy PROD on its own. Follow the [automated release](production/rollout.md#automated-release) and [standing authorization](../AGENTS.md#standing-authorization) |

`DATABASE_URL` is API-only runtime config (`gymtrack_runtime`).
`MIGRATION_DATABASE_URL`, SOPS keys, and provider tokens stay out of runtime
config. Browser `NEXT_PUBLIC_*` variables are public.

## Supervised DEV sequence

1. **Identify scope & authority:** Record issue, branch/SHA, target, and any
   paired config SHA. Classify as app-only, SQL, config-only, or coordinated.
   Check [standing authorization](../AGENTS.md#standing-authorization); code or
   merge permission does not authorize a release.
2. **Prepare & validate:** Start from updated `develop`, run focused checks
   ([agents/testing.md](agents/testing.md)), push, fill the
   [pull request template](../.github/pull_request_template.md), and verify
   exact-SHA CI ([ci-cd.md](ci-cd.md#full-github-validation)).
3. **Apply DEV SQL (only if schema changed):** If the owner has not requested DEV application, report the pending migration and hold the merge. Otherwise follow
   [database-migrations.md](database-migrations.md#author-and-apply) before
   merging (`pnpm env:run MIGRATION_DATABASE_URL pnpm db:plan:dev` → `pnpm env:run MIGRATION_DATABASE_URL pnpm db:apply:dev` with interactive
   `APPLY DEV`), keeping one applied-but-unmerged candidate. Preserve the
   receipt and verify restricted-runtime behavior.
4. **Merge:** Recheck source SHA, target, conflicts, required CI, and review or
   authorized exception ([ci-cd.md](ci-cd.md#record-review-or-an-owner-exception)).
   Record the actual merge SHA and applied-SQL mapping.
5. **Post-merge & handoff:** Verify `validation-gate` on the merged `develop`
   SHA, or `release-gate` on `main`. Hand the owner
   the exact app/config/SQL tuple, CI links, receipt, and compatibility notes
   for hosted verification. When the owner requests hosted checks after DEV deployment, run the
   [clock data checks](production/rollout.md#clock-data-checks) with the DEV
   API's `DATABASE_URL`. Finish any hosted DEV step of the change, such as the
   [photo bucket](database-migrations.md#profile-photo-storage) or the
   [Auth hook](database-migrations.md#session-expiry-migration-and-hook), with
   the authority it needs, or record it as open.

## Stop and recover from partial results

For DEV. For PROD, use the [resume table](production/rollout.md#resume-an-interrupted-release).

| Observed result | Next action |
| --- | --- |
| SQL fails, times out, or crashes mid-apply | Stop further mutation. Inspect live history/catalog and receipt before any forward correction; never blind-replay or rewrite applied SQL |
| Merge/provider request loses response | Inspect actual refs, operation IDs, and deployment state before retrying |
| API succeeds but web/config fails | Record actual versions; choose a compatible forward fix or rollback (note: Vercel rollback never undoes SQL) |
| Approval, SHA, or target changes | Stop the affected phase and renew CI/review for the new identity |

## Legacy offline delivery code

<a id="delivery-internals-mr03mr06"></a><a id="contracts"></a><a id="evidence-collection-historical-rehearsal"></a><a id="execution-isolation"></a><a id="credential-stripped-legacy-git-paths"></a><a id="durable-state"></a>

Some modules in `scripts/delivery/` and `scripts/ci/` still model the retired
GitLab and CircleCI delivery: the collectors, contracts, state store,
coordinator and privileged entry. No workflow or package command runs them,
except their own tests in `pnpm test:delivery`. Never use them to authorize,
prove or perform a release. The live release code is `release.mjs` and the
`release-*.mjs` files next to it, with `prod-rollout.mjs`. The former design
notes are in the Git history of this file.
