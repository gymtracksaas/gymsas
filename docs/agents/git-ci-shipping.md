# Git, CI and shipping

## Application validation and review

CircleCI runs application, isolated database, and migration-history validation on source-branch pushes. GitLab MR pipelines are suppressed. Pushes to `develop` use CircleCI's `protected-branch-validation` without any GitLab runner work; `main` remains unchanged and retains its GitLab application/database validators as well as CircleCI protected validation. Tags select neither CircleCI workflow. The application job checks out the exact `CIRCLE_SHA1`, uses Node 24.18.0 and pnpm 11.15.0, runs `pnpm check`, then checks migration history against `develop` and `main`. The database job also checks the exact revision and runs isolated PostgreSQL 16.15 acceptance. Only untrusted jobs use a pnpm-store cache; protected jobs do not restore or save it. No delivery/runtime/database or GitLab write credentials belong in validation.

For each MR, inspect the current source SHA and verify CircleCI's config revision, workflow, both job results, and checkout SHA. Verify the GitLab external CircleCI status is associated with the MR's current head pipeline and ref. A green branch pipeline, Vercel result, or earlier SHA is not sufficient. GitLab's “Pipelines must succeed” stays enabled. If the external status is not associated with the selected MR candidate pipeline, merging must remain blocked and the team must restore a supported pipeline association before proceeding.

Independent review and approval of the exact final SHA is temporarily a manual team requirement. Review the changes and current head, then record approval in GitLab only after verifying that SHA. Any later push requires renewed review. This is a team procedure, not automatically enforced: the trusted controller is deferred and `check_approval` does not execute. Do not describe manual review as an automated merge gate.

## GitLab job policy and delivery limits

GitLab native application/database/approval jobs do not run for MR events. Develop pushes have no GitLab pipeline or runner work; main pushes retain native application/database validators. App migration, production preparation, and coordinated delivery jobs are disabled in `.gitlab-ci.yml`; their scripts, locks, candidate checks, and receipts are retained for a future reviewed migration. No app migration or deployment is part of this temporary cutover. The separate GitHub `gymsas-config` DEV config delivery remains unchanged; it is a config-only path and rejects coordinated app delivery mode while that mode is disabled.

## Evidence and rollback

Record exact source SHA, CircleCI workflow/config revision, both job URLs/results, checkout SHA, and GitLab MR pipeline/ref/status association. Mark missing, pending, failed, canceled, stale, or unassociated validation as blocking. Record independent reviewer identity and the exact SHA reviewed in the MR discussion.

Rollback: restore the previous `.gitlab-ci.yml` workflow/job rules from the pre-cutover commit and push a new candidate; verify native MR application, database, and approval jobs are present before relying on them. CircleCI can remain enabled. Keep app migration/coordinated delivery disabled during rollback unless a separate delivery plan revalidates credentials, locks, candidate receipts, and recovery. Do not change the GitHub config DEV workflow as part of this rollback.
