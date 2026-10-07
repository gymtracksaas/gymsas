# Application and configuration delivery

The application repository `gymsas` owns code, SQL migrations and the coordinator; [gymsas-config](https://gitlab.com/trackgym101/gymsas-config) owns encrypted values, variable declarations, targets and synchronization/request tooling. Verify both repository CI files, target registries and current heads before documenting or changing a cross-repo workflow.

CircleCI is used for application validation only; no CircleCI delivery job is enabled. The app's GitLab migration, preparation, and coordinated delivery jobs are temporarily disabled. Their credentials, scripts, receipts, locks, and recovery safeguards are retained for a later reviewed migration. Do not infer delivery from a validation pass. The separate GitHub config repository's DEV config delivery remains unchanged and does not apply app SQL or deploy the app; coordinated app delivery remains disabled. See [temporary cutover status](agents/circleci-cutover.md).

| Change | Repository, review target | Delivery consequence |
|---|---|---|
| Web/API or SQL | app MR into `develop` | validated merge; protected develop delivery according to mode |
| DEV value or variable declaration | config `pnpm config:edit dev web` or `pnpm config:edit dev api`; MR into config `main` | legacy DEV sync or coordinated app request |
| PROD value | config `pnpm config:edit prod web` or `pnpm config:edit prod api`; MR into config `main` | candidate preparation only when enabled; never automatic PROD publication |
| Production release | reviewed app `develop` to `main` | pinned candidate, three recorded developer agreements, manual `deliver_prod` |

`config:edit` edits SOPS ciphertext and `variables.json` together. Removed names go into `retired` so only reviewed managed Vercel variables are removed. Validate with config `pnpm check`; MR validation has no decryption identity or deployment token. Separate DEV/PROD recipient and ciphertext files; do not manufacture PROD encrypted placeholders. Normal local development uses approved DEV keys/values. New application behavior still needs code review when variable names change.

`DATABASE_URL` is API-only runtime configuration using `gymtrack_runtime` in the intended project. `MIGRATION_DATABASE_URL`, SOPS age identities, GitLab read/trigger tokens and Vercel tokens have separate protected CI ownership and must never enter web or ordinary API config. Browser `NEXT_PUBLIC_*` variables are public; API protection bypass is server-only. Runtime password provisioning/rotation is separate from changing its encrypted URL.

## Which mode runs

App migration and coordinated delivery are currently disabled regardless of `GYMTRACK_DELIVERY_ENABLED`; do not enable them through variable changes. The GitHub config repository's existing DEV config-only workflow is preserved and is not authorization to run app migration/deployment. Any future reactivation requires a separately reviewed migration of protected identity, exact app/config candidate pairing, shared environment lock, durable receipts, credentials, and recovery.

Coordinated DEV acceptance then covers, in order:

- Confirm the delivered app and config revisions match the successful delivery receipt.
- Confirm `GET /health/database` readiness and the intended database security posture.
- Smoke test the changed endpoint's success and denial paths with synthetic data.
- A Vercel preview status alone does not prove coordinated DEV delivery.

For production, `GYMTRACK_PROD_ENABLED` adds `prepare_prod` and manual `deliver_prod` on protected app `main`; production config-only changes can prepare a candidate without DEV deployment. Freeze app and config SHAs plus ordered SQL checksums. A reviewed release MR, successful matching DEV receipt and three authenticated developers' `release-approve <digest>` notes on that MR precede the manual job. `release-revoke <digest>` withdraws agreement. The digest binds exact revisions/checksums. A green main pipeline alone does not imply `deliver_prod` ran: inspect its successful `delivery.json` and real smoke. Production uses distinct configuration and builds, not a promoted DEV artifact.

## Activation and recovery

Protect both repos' integration/release refs; scope deployment secrets to protected jobs and exact environment; verify target IDs, provider links and auto-publishing/alias settings; drain legacy jobs; switch both enable flags together; then test DEV with a harmless change. Keep PROD disabled until recipient files, separate database creator/runtime credential, target/domain verification and a rehearsal are reviewed. The [config environment guide](https://gitlab.com/trackgym101/gymsas-config/-/blob/main/docs/ENVIRONMENTS.md) and [app registry](environments.json) distinguish verified mappings from unverified target readiness. Shared DEV writes require coordination and synthetic data.

A delivery can partially apply SQL or values or publish only one alias. Record the candidate, last successful step, external state and receipt/job IDs. Investigate before retrying a pinned candidate or making a forward correction; `GYMTRACK_RECOVERY_JOB_ID` acknowledges a failed/canceled previous job but does not undo it. A Vercel rollback cannot roll back SQL. Do not use a successful request pipeline as evidence of deployment, or claim PROD acceptance from CI's isolated PostgreSQL check. [Migration runbook](database-migrations.md) covers local DEV application.
