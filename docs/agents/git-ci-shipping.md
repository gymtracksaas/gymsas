# Git, CI and shipping

## Application validation and review

CircleCI is the application repository's only CI runner. `pilot-validation` selects GitLab pushes to branches other than `develop` and `main`; `protected-branch-validation` selects pushes to `develop` and `main`. Feature branches run whether or not an MR is open. MR events, tags and other events select neither workflow, avoiding a second validation from a separate MR event. A matching push must still reach CircleCI: complete the [service checks](circleci-cutover.md). MR-only trigger filtering is deferred because the observed account delivers branch pushes; a trigger preset's name does not establish the runtime event type. Native GitLab runner pipelines are suppressed on every branch once this configuration reaches that branch.

Both workflows run the complete application and database jobs in parallel on `small` executors. The application job verifies `CIRCLE_SHA1`, uses Node 24.18.0 / pnpm 11.15.0, runs `pnpm check`, then checks historical SQL/catalog bytes against `develop` and `main`. The database job verifies the same revision and runs isolated PostgreSQL 17.11 acceptance. Neither job connects to shared DEV or PROD. Keep both jobs; do not add selective test routing without measured savings and equivalent candidate coverage.

Both jobs restore only the pnpm download store, keyed by scope, branch, platform, toolchain, manifest and lockfile. Only the application job saves it. A first parallel database run can miss the cache; do not serialize validation just to warm it. Protected and untrusted cache keys have no fallback between them. These names avoid accidental mixing; they are not an access-control boundary against malicious pipeline configuration. Validation receives no migration, runtime, SOPS, deployment or GitLab API credentials.

For each MR, verify the current source SHA, CircleCI workflow/config revision, both successful job results and checkout SHA. Verify CircleCI's external status belongs to the MR's selected current-head pipeline and ref. Keep GitLab's **Pipelines must succeed** enabled and skipped pipelines disallowed. A successful Vercel status alone does not establish validation. Missing, failed, canceled, skipped, pending, stale or incorrectly associated CircleCI evidence blocks the team's merge decision, even if the UI appears green.

Independent review of the exact final SHA remains a manual team requirement, not an automatically enforced approval controller. The reviewer must not be the author. A later push requires both fresh CI and renewed review. MR validation covers the source revision, not the hypothetical merge result. Keep post-merge protected validation before releasing the integrated revision.

## Migrations and delivery

Use the standard [MR template](../../.gitlab/merge_request_templates/Default.md). Schema changes record an owner, reviewed risk, ordered versions/checksums, applied commit/receipt, compatibility proof and whether DEV is ahead of `develop`. Follow [database migrations](../database-migrations.md); risky SQL needs successful isolated database CI before manual application. No CI or preview applies hosted SQL.

No migration, preparation or deployment jobs remain in active GitLab YAML. The guarded scripts remain available for reviewed recovery, not an active release path. GitHub Actions owns the separate [config repository](https://github.com/trackgym101/-gymsas-config); its DEV config-delivery workflow requires the repository variable `CONFIG_DEV_DELIVERY_ENABLED` to be exactly `true`. Verify its live setting separately; GYM-48 is not a delivery prerequisite. This application workflow does not activate config delivery or production.

Provider Git deployments, including automatic previews, are separate from CircleCI and may run independently. Agents do not manage them or use hosted acceptance endpoints; a provider deployment is not established by local checks. Provider operations and hosted acceptance remain owner responsibilities, described in [delivery](../simple-delivery.md#dev-release-ordering).

## Evidence and recovery

Attach current CI/job links, pipeline/ref/SHA association and reviewer identity to the MR. Agents record local acceptance separately; the owner records provider deployment SHA and hosted smoke evidence. No old pilot result certifies a new revision.

For this optimization's rollback, restore `.circleci/config.yml`, `.gitlab-ci.yml` and the matching CI test expectations from `14d712893f8525d7933659e5248ef84ab607d37f`, then restore the previous CircleCI trigger settings. Rewrite only the CI-specific parts of the runbooks to describe that restored behavior. Preserve the agent/context/design guides merged in MR !81; do not restore older documentation wholesale. That baseline restores branch-push CircleCI validation and native main validators; it does not restore native MR approval enforcement. Keep hosted migrations and app delivery disabled. Never disable merge checks to work around missing CI.
