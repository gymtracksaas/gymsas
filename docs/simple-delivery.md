# Application and configuration delivery

The application repository `gymsas` owns code, SQL migrations and the coordinator; [gymsas-config](https://gitlab.com/trackgym101/gymsas-config) owns encrypted values, variable declarations, targets and synchronization/request tooling. Verify both repository CI files, target registries and current heads before documenting or changing a cross-repo workflow.

CircleCI is currently a validation pilot only. No CircleCI delivery job is enabled. GitLab protected jobs, credentials, receipts and per-project resource groups remain the active delivery path until an exact-candidate CircleCI adapter, protected contexts, durable receipts and a shared cross-repository lock are tested. The proposed shared lock uses CircleCI `serial-group` only if both projects are confirmed in the same organization; the current GitLab app/config resource groups are different and do not serialize each other. See [controller and cutover proof](agents/circleci-cutover.md).

| Change | Repository, review target | Delivery consequence |
|---|---|---|
| Web/API or SQL | app MR into `develop` | validated merge; protected develop delivery according to mode |
| DEV value or variable declaration | config `pnpm config:edit dev web` or `pnpm config:edit dev api`; MR into config `main` | legacy DEV sync or coordinated app request |
| PROD value | config `pnpm config:edit prod web` or `pnpm config:edit prod api`; MR into config `main` | candidate preparation only when enabled; never automatic PROD publication |
| Production release | reviewed app `develop` to `main` | pinned candidate, three recorded developer agreements, manual `deliver_prod` |

`config:edit` edits SOPS ciphertext and `variables.json` together. Removed names go into `retired` so only reviewed managed Vercel variables are removed. Validate with config `pnpm check`; MR validation has no decryption identity or deployment token. Separate DEV/PROD recipient and ciphertext files; do not manufacture PROD encrypted placeholders. Normal local development uses approved DEV keys/values. New application behavior still needs code review when variable names change.

`DATABASE_URL` is API-only runtime configuration using `gymtrack_runtime` in the intended project. `MIGRATION_DATABASE_URL`, SOPS age identities, GitLab read/trigger tokens and Vercel tokens have separate protected CI ownership and must never enter web or ordinary API config. Browser `NEXT_PUBLIC_*` variables are public; API protection bypass is server-only. Runtime password provisioning/rotation is separate from changing its encrypted URL.

## Which mode runs

While `GYMTRACK_DELIVERY_ENABLED` is unset/false, app protected `develop` offers manual `migrate_dev` and protected config `main` can run its legacy DEV Preview sync/redeployment. The config [workflow](https://gitlab.com/trackgym101/gymsas-config/-/blob/main/docs/WORKFLOW.md) describes both modes. When the enable flag is true **in both repos** and legacy jobs are drained, a relevant config main change requests the app-owned protected pipeline; a docs-only config merge makes no delivery request. App `deliver_dev` validates exact app/config SHAs, serializes migrations/sync/build/readiness and publishes stable aliases. A successful request only proves the app pipeline was requested; verify that pipeline's `delivery.json`, live readiness/CORS and web/API aliases. Config CI never runs SQL.

Coordinated DEV acceptance then covers, in order:

- Confirm the delivered app and config revisions match the successful delivery receipt.
- Confirm `GET /health/database` readiness and the intended database security posture.
- Smoke test the changed endpoint's success and denial paths with synthetic data.
- A Vercel preview status alone does not prove coordinated DEV delivery.

For production, `GYMTRACK_PROD_ENABLED` adds `prepare_prod` and manual `deliver_prod` on protected app `main`; production config-only changes can prepare a candidate without DEV deployment. Freeze app and config SHAs plus ordered SQL checksums. A reviewed release MR, successful matching DEV receipt and three authenticated developers' `release-approve <digest>` notes on that MR precede the manual job. `release-revoke <digest>` withdraws agreement. The digest binds exact revisions/checksums. A green main pipeline alone does not imply `deliver_prod` ran: inspect its successful `delivery.json` and real smoke. Production uses distinct configuration and builds, not a promoted DEV artifact.

## Activation and recovery

Protect both repos' integration/release refs; scope deployment secrets to protected jobs and exact environment; verify target IDs, provider links and auto-publishing/alias settings; drain legacy jobs; switch both enable flags together; then test DEV with a harmless change. Keep PROD disabled until recipient files, separate database creator/runtime credential, target/domain verification and a rehearsal are reviewed. The [config environment guide](https://gitlab.com/trackgym101/gymsas-config/-/blob/main/docs/ENVIRONMENTS.md) and [app registry](environments.json) distinguish verified mappings from unverified target readiness. Shared DEV writes require coordination and synthetic data.

A delivery can partially apply SQL or values or publish only one alias. Record the candidate, last successful step, external state and receipt/job IDs. Investigate before retrying a pinned candidate or making a forward correction; `GYMTRACK_RECOVERY_JOB_ID` acknowledges a failed/canceled previous job but does not undo it. A Vercel rollback cannot roll back SQL. Do not use a successful request pipeline as evidence of deployment, or claim PROD acceptance from CI's isolated PostgreSQL check. [Migration runbook](database-migrations.md) covers local DEV application.
