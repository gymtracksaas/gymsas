# Application and configuration delivery

The application repository `gymsas` owns code, SQL migrations and the coordinator; [gymsas-config](https://gitlab.com/trackgym101/gymsas-config) owns encrypted values, variable declarations, targets and synchronization/request tooling. Verify both repository CI files, target registries and current heads before documenting or changing a cross-repo workflow.

CircleCI runs application, isolated database and migration-history validation; it has no delivery job. GitLab app migration, preparation, coordinated delivery and production jobs are disabled (`when: never`). Their scripts, credentials, receipts, locks and recovery checks are retained machinery, not active workflow. Developers apply authorized routine DEV SQL locally as described in the [migration runbook](database-migrations.md). The separate GitHub config repository's DEV config delivery remains unchanged and does not apply app SQL or prove an app deployment. Inspect the Vercel project settings and actual deployment identity; this repository does not establish the current auto-deploy trigger or alias. See [temporary cutover status](agents/circleci-cutover.md).

| Change | Repository, review target | Delivery consequence |
|---|---|---|
| Web/API or SQL | app MR into `develop` | CircleCI validation and independent exact-head review; after merge verify protected develop validation and the real Vercel deployment separately |
| DEV value or variable declaration | config `pnpm config:edit dev web` or `pnpm config:edit dev api`; MR into config `main` | existing config-only DEV synchronization; does not migrate app SQL or prove app deployment |
| PROD value | config `pnpm config:edit prod web` or `pnpm config:edit prod api`; MR into config `main` | variable/config change only; app production jobs remain disabled |
| Production release | reviewed app `develop` to `main` | production delivery path is disabled in the current GitLab config; do not activate through variable changes |

`config:edit` edits SOPS ciphertext and `variables.json` together. Removed names go into `retired` so only reviewed managed Vercel variables are removed. Validate with config `pnpm check`; MR validation has no decryption identity or deployment token. Separate DEV/PROD recipient and ciphertext files; do not manufacture PROD encrypted placeholders. Normal local development uses approved DEV keys/values. New application behavior still needs code review when variable names change.

`DATABASE_URL` is API-only runtime configuration using `gymtrack_runtime` in shared DEV. `MIGRATION_DATABASE_URL` is injected only into the authorized migration operator process from the approved secret channel; it is not in ordinary API/web env files or runtime configuration. SOPS age identities and GitLab/Vercel tokens also stay out of runtime config. Browser `NEXT_PUBLIC_*` variables are public; API protection bypass is server-only. Runtime password provisioning/rotation is separate from changing its encrypted URL.

## Which mode runs

The disabled GitLab app jobs remain disabled regardless of `GYMTRACK_DELIVERY_ENABLED` or `GYMTRACK_PROD_ENABLED`; do not imply these variables activate them. The GitHub config repository's existing DEV config-only workflow is preserved and is not authorization to run app migration/deployment. Re-enabling delivery requires a separately reviewed change to protected identity, exact app/config candidate pairing, shared environment lock, durable receipts, credentials, recovery and the current cutover issue's prerequisites.

After a code merge, inspect the actual Vercel deployment revision and environment, then verify `GET /health/database` and the changed endpoint's success/denial behavior with owned synthetic fixtures. A preview, merge, CI status or config receipt alone does not prove the develop deployment or hosted acceptance. Capture deployed SHA and smoke evidence.

Production coordinator code and approvals remain in the repository, but current GitLab job rules disable production preparation and delivery. Do not use the retained release procedure as evidence of an active path or activate it with variables. The production runbook must be reviewed and current protected gates verified before any future release.

## Activation and recovery

Before any future delivery reactivation, protect both repos' integration/release refs; scope deployment secrets to protected jobs and exact environment; verify target IDs, provider links and auto-publishing/alias settings; review current flags/job rules and test DEV with a harmless change. Keep PROD disabled until recipient files, separate database creator/runtime credential, target/domain verification and a rehearsal are reviewed. The [config environment guide](https://gitlab.com/trackgym101/gymsas-config/-/blob/main/docs/ENVIRONMENTS.md) and [app registry](environments.json) distinguish verified mappings from unverified target readiness. Shared DEV writes require coordination and synthetic data.

A delivery can partially apply SQL or values or publish only one alias. Record the candidate, last successful step, external state and receipt/job IDs. Investigate before retrying a pinned candidate or making a forward correction; `GYMTRACK_RECOVERY_JOB_ID` acknowledges a failed/canceled previous job but does not undo it. A Vercel rollback cannot roll back SQL. Do not use a successful request pipeline as evidence of deployment, or claim PROD acceptance from CI's isolated PostgreSQL check. [Migration runbook](database-migrations.md) covers local DEV application.
