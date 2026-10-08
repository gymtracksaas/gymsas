# Temporary CircleCI application validation

CircleCI runs application, isolated database, and migration-history validation for source-branch pushes. The feature/unprotected route runs both jobs with untrusted pnpm-store caching; protected `develop`/`main` pushes run both jobs without that cache; tags select neither. The workflows are disjoint. GitLab runner work is suppressed for MRs and develop pushes; main GitLab application/database validation remains active. Validation verifies the checkout against `CIRCLE_SHA1`, pins Node 24.18.0 / pnpm 11.15.0, and uses isolated PostgreSQL 17.11. The PG major matches the verified hosted DEV major; this does not make CI a hosted database test. No GitLab write, runtime, migration, SOPS, or deployment credentials are passed to CircleCI validation.

GitLab MR runner jobs are suppressed to avoid duplicate/quota-failing native jobs. Protected branch validators remain configured. GitLab “Pipelines must succeed” remains enabled. This is safe only when CircleCI's external status is attached to the exact current MR candidate pipeline/ref. Check SHA, ref, pipeline ID, workflow/config revision, both job results, and checkout SHA for every final head. A separate branch pipeline, old green status, or Vercel status does not establish MR validation.

Independent review of the final exact SHA is a manual team requirement. The reviewer must not be the author; any subsequent push requires a new review. No deployed approval/status controller currently enforces this procedure. Manual process is not automatic merge enforcement. If GitLab does not accept the CircleCI status on the MR candidate pipeline, stop and restore a supported pipeline association before considering a merge.

App migration and coordinated delivery jobs are disabled in GitLab and no CircleCI delivery path is enabled. The underlying scripts and safeguards remain. GitHub Actions owns CI/CD for the active GitHub [`trackgym101/-gymsas-config`](https://github.com/trackgym101/-gymsas-config) repository. Its config-only DEV delivery workflow is currently gated off pending GYM-48; it never applies app SQL. The GitLab config repository is historical. Sonar remains a local HTTP diagnostic, not a CI gate.

## Rollback

Restore `.gitlab-ci.yml` from the pre-cutover revision, push that as a new candidate, and verify native MR validators/approval job are present and runnable before relying on them. Keep CircleCI enabled during recovery. Do not enable app migrations or coordinated delivery as part of rollback. The GitHub config DEV delivery remains unchanged.

## Historical evidence

Older pilot workflow/status IDs and their SHAs are historical only. They do not validate current MR heads. Record fresh evidence in the MR description for each candidate; do not carry old green status claims forward.
