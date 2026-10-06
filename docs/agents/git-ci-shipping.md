# Git, CI and shipping

Use the [branch syntax and review rule](../../AGENTS.md). Application work starts from `develop` and targets `develop`; a reviewed release MR promotes to `main`. The config repository has its own `main` MR target. Keep PRs focused; a feature can span web, API and SQL when required. Describe the problem/result, ticket, changed contracts, relevant checks, material risks, screenshots for UI when useful, and deployment/recovery impact where applicable.

App CI `check_approval` requires an independent approval later than the current MR head, and fails if pipeline SHA differs from that head. A new commit needs a fresh approval; inspect/retry the job for that head after review. `validate_application` does a frozen install, current-head checks, `pnpm check` and migration-history check. `validate_database` runs isolated PostgreSQL 16.15 tests without hosted credentials. A passing pipeline does not make missing security/design review irrelevant.

## CircleCI validation pilot

`.circleci/config.yml` defines exact-checkout application and PostgreSQL 16.15 validation for merge requests and protected `develop`/`main` pushes. The application job runs frozen pnpm installation, `pnpm check`, and migration-history checks against both protected branches; the database job runs `scripts/db/test-isolated.sh`. It uses the pinned Node 24.18.x/pnpm 11.15.0 toolchain and small resource class. No cache is configured because the project does not yet have a demonstrated trust boundary that prevents MR-produced cache content from reaching protected validation.

Pilot implemented does not mean hosted validation proven, enforcement proven, or cutover completed. CircleCI jobs receive no GitLab write token, runtime/migration database credential, SOPS identity or deployment token. They do not approve MRs, run hosted migrations or deploy. GitLab `validate_application`, `validate_database`, `check_approval` and protected delivery remain authoritative until exact-head CircleCI statuses, MR pipeline association, fail-closed merge eligibility and delivery compatibility have been independently observed. Configure the existing CircleCI GitLab trigger to emit merge-request events and protected-branch pushes without creating another trigger; enable redundant-workflow cancellation only for these read-only jobs. Verify these project settings and event behavior in hosted runs. CircleCI does not restore GitLab compute quota, so approval/delivery jobs may remain blocked by GitLab quota.

SonarQube is a local review diagnostic, not a required GitLab CI job. Run `pnpm sonar:pr <iid>`, inspect findings and address relevant issues; after fixes, verify fresh analysis when available. Record unavailable, stale or unverified analysis honestly. Application/database CI and independent current-head approval remain required; any later commit needs fresh approval. See [local Sonar review](sonar-review.md).

## Final-head review

1. Record MR head SHA.
2. Verify application/database machine jobs.
3. Run the local Sonar diagnostic and record its scope, revision, issues and quality gate when available.
4. Perform technical review.
5. Reply to findings and resolve verified corrections.
6. Obtain independent approval postdating the final head.
7. Rerun/check approval gate and confirm pipeline success.

Each row is one claim; copy the table and fill it only from commands, jobs and receipts actually observed.

| Claim | SHA/environment | command/job/receipt | result | limitation |
|---|---|---|---|---|
| CI passed | `<head sha>` / MR pipeline | GitLab `check_approval`, `validate_application`, `validate_database`; CircleCI jobs are reported separately | pass or fail | exact status association and enforcement still require proof |
| Sonar review | `<head sha>` / SonarQube Cloud | `pnpm sonar:pr <iid>` | findings and gate, or unavailable/stale/unverified | analysis producer and API attribution limits |

Treat these as separate claims, each needing its own evidence: code complete, local checks passed, CI passed, SQL applied, merged, deployed, hosted acceptance passed. Approval on the current head is its own gate, separate from machine jobs and from technical review.

Protected `develop` pushes expose legacy manual `migrate_dev` when `GYMTRACK_DELIVERY_ENABLED` is not true. With coordinated delivery enabled, `deliver_dev` owns DEV migration, config sync, exact-SHA builds/readiness and alias publication. On protected `main`, `prepare_prod` and manual `deliver_prod` require both delivery and PROD flags; the manual job can be optional for overall pipeline status. Always inspect the delivery receipt and live acceptance before saying deployed. MR jobs and previews never mutate shared schemas.

Config MR validation has no age identity or deployment token; protected config `main` push selects legacy DEV sync or a coordinated app-pipeline request using the enable flag. Request creation is not delivery success. Review [cross-repo runbook](../simple-delivery.md), actual CI YAML and both repository heads before changing flags. Recovery after partial SQL/config/deployment requires recording the last successful step and external state; do not assume a Vercel rollback reverses SQL.
