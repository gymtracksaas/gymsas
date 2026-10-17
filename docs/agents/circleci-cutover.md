# CircleCI routing activation

## Repository policy

| Event | Workflow | Checks |
|---|---|---|
| Feature push without MR event | None | Local checks |
| MR opened or updated, including release MRs | `merge-request-validation` | Full application + isolated database |
| Push to `develop` or `main` | `protected-branch-validation` | Full application + isolated database |
| Tag or unsupported event | None | No release implied |

The YAML routes on GitLab's event type, not an API lookup or a credential-bearing preflight job. Both validation jobs check the exact revision. Native GitLab runner work is disabled, while external status integration and **Pipelines must succeed** remain required.

## Service settings and acceptance before merge

These are activation requirements, not claims that settings have already been changed. Keep the optimization MR draft until the current candidate is validated.

1. In CircleCI Project Settings > Triggers, inspect the existing trigger and its config/checkout source. Ensure it delivers GitLab MR creation/update events plus pushes to `develop` and `main`. A custom filter can select `EventType = Merge Request` OR (`EventType = Push` AND `Branch matches ^(develop|main)$`). If the UI cannot express that grouping, use the documented broad **Build Push and Merge Requests** trigger and let YAML select workflows. Do not add overlapping triggers. The standalone **Only Merge Requests** preset is insufficient if it removes protected push coverage; verify the actual emitted event type rather than assuming its name matches the YAML.
2. Enable **Auto-cancel redundant workflows** in CircleCI's Advanced settings. GitLab's own cancellation setting does not configure CircleCI. Confirm it cancels an older feature/MR run after a new push. CircleCI excludes the default branch (`main`); `develop` validation can be superseded. Never extend this cancellation policy to hosted schema writes or release operations.
3. Open an MR and push a second commit. Confirm both events produce one intended validation workflow for the current SHA, and that the GitLab MR head pipeline includes the CircleCI result. Confirm a feature push without an MR does not execute either expensive job. A pipeline object with no workflow is not evidence of successful validation.
4. Verify pending/failed/canceled/missing CircleCI validation cannot be mistaken for merge readiness, including when Vercel reports success. Do not forge statuses. Use separately coordinated disposable candidates for negative-case certification. Manual final-head review remains required; no automatic approval controller is installed.
5. Check protected push routing on the reviewed integration candidate, including `main` before relying on the removal of its native validators. The YAML change on `develop` does not alter the existing config on `main` until a release carries it there.
6. Record workflow/config revision, checkout SHA, both job URLs, MR pipeline/ref, trigger configuration and cancellation evidence. Update the workflow/status name wherever the project explicitly requires the former `pilot-validation` status.

Do not merge through an absent workflow or a Vercel-only green pipeline. Restore supported trigger/status association first. The YAML tests validate routing logic, not account settings or provider event delivery.

## Usage measurement

Compare workflow counts, total credits, job setup/install time, cache hit/restore time and failures per merged MR over comparable periods. The changes reduce feature-push executions and allow protected dependency reuse; no percentage saving is claimed. Keep the two small parallel jobs; custom images, setup jobs and test splitting need measured benefit first.

## Recovery

Use the exact baseline and trigger recovery steps in [Git/CI shipping](git-ci-shipping.md#evidence-and-recovery). Keep hosted migration and production automation disabled. Config-repository delivery is independent.

## Official references

- [GitLab trigger options](https://circleci.com/docs/guides/orchestrate/gitlab-trigger-options/)
- [Pipeline variables](https://circleci.com/docs/reference/variables/)
- [Auto-cancel scope](https://circleci.com/docs/guides/orchestrate/skip-build/)
- [Dependency caches](https://circleci.com/docs/guides/optimize/caching/)
- [GitLab external status association](https://docs.gitlab.com/ci/ci_cd_for_external_repos/external_commit_statuses/)
