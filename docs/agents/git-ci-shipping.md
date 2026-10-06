# Git, CI and shipping

Use the [branch syntax and review rule](../../AGENTS.md). Application work starts from `develop` and targets `develop`; a reviewed release MR promotes to `main`. The config repository has its own `main` MR target. Keep PRs focused; a feature can span web, API and SQL when required. Describe the problem/result, ticket, changed contracts, relevant checks, material risks, screenshots for UI when useful, and deployment/recovery impact where applicable.

App CI `check_approval` requires an independent approval later than the current MR head, and fails if pipeline SHA differs from that head. A new commit needs a fresh approval; inspect/retry the job for that head after review. `validate_application` does a frozen install, current-head checks, `pnpm check` and migration-history check. `validate_database` runs isolated PostgreSQL 16.15 tests without hosted credentials. A passing pipeline does not make missing security/design review irrelevant.

Request final independent approval only after `validate_application`, `validate_database`, and `validate_sonar` pass on the intended final head; any later commit needs fresh approval. `validate_sonar` needs a read-only project token available to the MR pipeline under the project's protected-variable trust policy; never expose that token to untrusted fork or branch pipelines.

## Final-head review

1. Record MR head SHA.
2. Verify application/database machine jobs.
3. Verify Sonar analysis revision and quality gate.
4. Perform technical review.
5. Reply to findings and resolve verified corrections.
6. Obtain independent approval postdating the final head.
7. Rerun/check approval gate and confirm pipeline success.

Each row is one claim; copy the table and fill it only from commands, jobs and receipts actually observed.

| Claim | SHA/environment | command/job/receipt | result | limitation |
|---|---|---|---|---|
| CI passed | `<head sha>` / MR pipeline | `check_approval`, `validate_application`, `validate_database` | pass or fail | what the pipeline does not prove |

Treat these as separate claims, each needing its own evidence: code complete, local checks passed, CI passed, SQL applied, merged, deployed, hosted acceptance passed. Approval on the current head is its own gate, separate from machine jobs and from technical review.

Protected `develop` pushes expose legacy manual `migrate_dev` when `GYMTRACK_DELIVERY_ENABLED` is not true. With coordinated delivery enabled, `deliver_dev` owns DEV migration, config sync, exact-SHA builds/readiness and alias publication. On protected `main`, `prepare_prod` and manual `deliver_prod` require both delivery and PROD flags; the manual job can be optional for overall pipeline status. Always inspect the delivery receipt and live acceptance before saying deployed. MR jobs and previews never mutate shared schemas.

Config MR validation has no age identity or deployment token; protected config `main` push selects legacy DEV sync or a coordinated app-pipeline request using the enable flag. Request creation is not delivery success. Review [cross-repo runbook](../simple-delivery.md), actual CI YAML and both repository heads before changing flags. Recovery after partial SQL/config/deployment requires recording the last successful step and external state; do not assume a Vercel rollback reverses SQL.
