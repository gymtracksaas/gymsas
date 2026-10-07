# Git, CI and shipping

Use the [branch syntax and review rule](../../AGENTS.md). Application work starts from `develop` and targets `develop`; a reviewed release MR promotes to `main`. The config repository has its own `main` MR target. Keep PRs focused; a feature can span web, API and SQL when required. Describe the problem/result, ticket, changed contracts, relevant checks, material risks, screenshots for UI when useful, and deployment/recovery impact where applicable.

App CI `check_approval` verifies pipeline SHA against current MR SHA and checks whether an independent approval timestamp is later than the commit timestamp. This timestamp comparison is not authoritative: commit timestamps are author-controlled and do not bind approval to a revision. Keep the current job as a fail-closed safeguard, but do not claim independent current-head approval is proven until approval reset/invalidation is verified through a trusted controller. `validate_application` does a frozen install, current-head checks, `pnpm check` and migration-history check. `validate_database` runs isolated PostgreSQL 16.15 tests without hosted credentials. A passing pipeline does not make missing security/design review irrelevant.

## CircleCI application validation

`.circleci/config.yml` routes GitLab `push` events for non-protected branches to one untrusted `pilot-validation` workflow; `develop` and `main` pushes select one separate protected workflow. Tag events select neither. The workflow conditions are disjoint, so an event can select at most one of them. The current CircleCI trigger is push-based: creating an MR without a new source-branch push does not itself prove that validation starts. The all-branch routing is implemented locally, but hosted execution beyond the pilot branch has not been observed. Do not claim general MR coverage until a non-pilot MR push is seen with both jobs on its exact head.

Both jobs verify `HEAD == CIRCLE_SHA1`. The application job uses frozen pnpm install, `pnpm check`, and migration-history checks; the database job uses PostgreSQL 16.15 and `scripts/db/test-isolated.sh`. Toolchain pins are Node 24.18.0 and pnpm 11.15.0. Untrusted jobs cache only the pnpm store under a lockfile/toolchain/platform key; protected workflows do not restore or save that cache. Validation jobs receive no API/status, delivery, runtime, or database credentials. The existing workflow name remains `pilot-validation` for compatibility with the current status/controller contract; rename only with a coordinated trusted-controller update.

At SHA `38fdcd17cc2e3a29e77a1424a4d944935414f6db`, CircleCI workflow status `16993760868` was successful on MR pipeline `2921470483`, ref `refs/merge-requests/64/head` ([GitLab MR pipeline](https://gitlab.com/trackgym101/gymsas/-/pipelines/2921470483), [CircleCI workflow](https://app.circleci.com/workflow/377dd3ef-ef56-49c3-96e6-c8d96bd63f61)). A separate status for the same SHA on external branch pipeline `2921470469` was running; it is not the MR pipeline status. This session could not inspect CircleCI job logs/config revision, so the aggregate workflow status does not establish both job outcomes or test counts. GitLab native MR jobs failed before execution with `ci_quota_exceeded`. GitLab `Pipelines must succeed` remains enabled. Preserve its validators and approval job until a trusted controller is activated and all required merge-blocking cases are demonstrated.

The trusted approval/status controller is preserved at config commit `c4d0293`, but it is not proven deployed and its source is not yet reconciled into the config repository's new GitHub/GitHub Actions arrangement. This application-only change does not port or duplicate it. Do not disable GitLab `check_approval`, `validate_application`, or `validate_database` until the trusted GitHub-hosted source, webhook, credentials, exact pipeline association, revision-bound approval invalidation, and negative merge-eligibility cases are verified. The existing timestamp comparison is only a legacy safeguard; commit timestamps are author-controlled and do not bind approval to a revision. Delivery/migration execution remains unchanged and is not part of CircleCI validation. CircleCI cancellation settings, cache reuse/timing, and credits have not been independently inspected.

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
