# Git, CI and shipping

Use the [branch syntax and review rule](../../AGENTS.md). Application work starts from `develop` and targets `develop`; a reviewed release MR promotes to `main`. The config repository has its own `main` MR target. Keep PRs focused; a feature can span web, API and SQL when required. Describe the problem/result, ticket, changed contracts, relevant checks, material risks, screenshots for UI when useful, and deployment/recovery impact where applicable.

App CI `check_approval` verifies pipeline SHA against current MR SHA and checks whether an independent approval timestamp is later than the commit timestamp. This timestamp comparison is not authoritative: commit timestamps are author-controlled and do not bind approval to a revision. Keep the current job as a fail-closed safeguard, but do not claim independent current-head approval is proven until approval reset/invalidation is verified through a trusted controller. `validate_application` does a frozen install, current-head checks, `pnpm check` and migration-history check. `validate_database` runs isolated PostgreSQL 16.15 tests without hosted credentials. A passing pipeline does not make missing security/design review irrelevant.

## CircleCI validation pilot

`.circleci/config.yml` routes GitLab `push` events on the MR !64 pilot branch (`chore/45-developer_platform_readiness_and_quality_gates`) to one exact-checkout application and PostgreSQL 16.15 workflow named `pilot-validation`. Protected `develop`/`main` pushes select one separate workflow. A pilot push cannot select the protected workflow; unrelated branch pushes and tags select neither. This proves routing only for the named pilot branch, not general MR coverage. The application job uses frozen pnpm install, `pnpm check`, and migration-history checks; the database job runs `scripts/db/test-isolated.sh`. Toolchain pins are Node 24.18.0 and pnpm 11.15.0. Only the untrusted pilot opts into pnpm-store caching; protected workflows do not restore/save that cache. No CircleCI write/API or delivery credentials are present in validation jobs.

At SHA `1b9aa3f00e2adb50cf9f0b217b0172dbe967ace3`, exact status lookup found CircleCI workflow status `16991411009`, `CircleCI: Workflow pilot-validation`, successful on MR pipeline `2921120701`, ref `refs/merge-requests/64/head` ([pipeline](https://gitlab.com/trackgym101/gymsas/-/pipelines/2921120701), [workflow](https://app.circleci.com/workflow/9f2d417e-4c0f-422a-a9d4-6513f5f7cc2d)). CircleCI job-level logs/results are not available here, so do not infer individual job test counts from the workflow status. On that same MR pipeline, native `check_approval`, `validate_application`, and `validate_database` failed before execution with `ci_quota_exceeded`. The separate external branch pipeline is not the MR pipeline. Retain GitLab safeguards until a trusted controller is deployed and merge enforcement is demonstrated. Pilot implemented; hosted job-level proof, enforcement, and cutover are incomplete. See [cutover/controller status](circleci-cutover.md).

No approval retry automation exists in this repository. Do not rerun application/database work just to reevaluate approval. Until a trusted external approval controller is deployed and proven, keep GitLab `check_approval` active; after independent review, retry only that job for the current head. GitLab delivery and migration jobs remain non-interruptible. CircleCI cancellation/settings and cache timings/credits have not been independently inspected.

SonarQube is a local review diagnostic, not a required GitLab CI job. Run `pnpm sonar:pr <iid>`, inspect findings and address relevant issues; after fixes, verify fresh analysis when available. Record unavailable, stale or unverified analysis honestly. Application/database CI and independent current-head approval remain required; any later commit needs fresh approval. See [local Sonar review](sonar-review.md).

## Final-head review

1. Record MR head SHA.
2. Verify application/database machine jobs.
3. Run the local Sonar diagnostic and record its scope, revision, issues and quality gate when available.
4. Perform technical review.
5. Reply to findings and resolve verified corrections.
6. Obtain independent approval for the final head and verify freshness independently of commit timestamps.
7. Confirm required application, database, and approval evidence is current and merge-blocking.

Each row is one claim; copy the table and fill it only from commands, jobs and receipts actually observed.

| Claim | SHA/environment | command/job/receipt | result | limitation |
|---|---|---|---|---|
| CI passed | `<head sha>` / MR pipeline | GitLab `check_approval`, `validate_application`, `validate_database`; CircleCI jobs are reported separately | pass or fail | exact status association and enforcement still require proof |
| Sonar review | `<head sha>` / SonarQube Cloud | `pnpm sonar:pr <iid>` | findings and gate, or unavailable/stale/unverified | analysis producer and API attribution limits |

Treat these as separate claims, each needing its own evidence: code complete, local checks passed, CI passed, SQL applied, merged, deployed, hosted acceptance passed. Approval on the current head is its own gate, separate from machine jobs and from technical review.

Protected `develop` pushes expose legacy manual `migrate_dev` when `GYMTRACK_DELIVERY_ENABLED` is not true. With coordinated delivery enabled, `deliver_dev` owns DEV migration, config sync, exact-SHA builds/readiness and alias publication. On protected `main`, `prepare_prod` and manual `deliver_prod` require both delivery and PROD flags; the manual job can be optional for overall pipeline status. Always inspect the delivery receipt and live acceptance before saying deployed. MR jobs and previews never mutate shared schemas.

Config MR validation has no age identity or deployment token; protected config `main` push selects legacy DEV sync or a coordinated app-pipeline request using the enable flag. Request creation is not delivery success. Review [cross-repo runbook](../simple-delivery.md), actual CI YAML and both repository heads before changing flags. Recovery after partial SQL/config/deployment requires recording the last successful step and external state; do not assume a Vercel rollback reverses SQL.
