# CircleCI routing and service checks

## Repository policy

| Event | Workflow | Checks |
|---|---|---|
| Push to a feature branch, with or without an open MR | `pilot-validation` | Full application + isolated database |
| Push to `develop` or `main` | `protected-branch-validation` | Full application + isolated database |
| MR event, tag or unsupported event | None | No release implied |

Both validation jobs check the exact revision. Native GitLab runner work is disabled, while external status integration and **Pipelines must succeed** remain required. The workflow names retain the existing branch-push status names.

MR-only filtering is deferred. The optimization candidate previously excluded feature pushes and depended on `merge_request` events. CircleCI pipelines #86 and #87 received pushes for that branch but selected no workflows. A no-workflow pipeline does not validate a candidate. The corrected YAML preserves the known branch-push path and ignores separate MR events, so one delivered push selects exactly one workflow.

CircleCI documents **Only Merge Requests** as filtering pushes to branches with an open MR; the preset name does not guarantee a `merge_request` runtime event. Do not reintroduce event filtering based on that assumption. This repository cannot deduplicate multiple service triggers for the same push.

## Service checks

1. In CircleCI Project Settings > Triggers, inspect the existing trigger and its config/checkout source. Preserve branch-push delivery, including `develop` and `main`. The documented **Build Push and Merge Requests** preset supports branch pushes; do not add an overlapping trigger. Verify actual delivery before changing a working setting. Do not use **Only Merge Requests** if it removes protected push coverage.
2. Enable **Auto-cancel redundant workflows** in CircleCI's Advanced settings. GitLab's own cancellation setting does not configure CircleCI. Confirm an older feature run is canceled after a new push. CircleCI excludes the default branch (`main`); `develop` validation can be superseded. Never extend cancellation to hosted schema writes or releases. Account settings remain unverified until recorded from the service.
3. Push the candidate and confirm one intended workflow for the current SHA, both successful jobs and the CircleCI result in the GitLab MR head pipeline. Opening an MR alone is not a guaranteed validation trigger; require a matching successful source-SHA result. Do not merge through a Vercel-only green pipeline.
4. Keep missing/pending/failed/canceled/stale CircleCI validation merge-negative, including when Vercel reports success. Manual final-head review remains required; no automatic approval controller is installed. Certify service enforcement with separately coordinated disposable candidates; do not forge statuses or weaken protections.
5. Confirm post-merge protected validation on `develop`. Before releasing this config to `main`, certify its push coverage and status association before relying on removal of native main validators. The YAML on `develop` does not alter `main` until a release carries it there.
6. Record workflow/config revision, checkout SHA, both job URLs, MR pipeline/ref, trigger and cancellation evidence. YAML tests establish the routing matrix, not account settings or provider delivery.

## Usage measurement and later optimization

Compare workflow counts, total credits, job setup/install time, cache hit/restore time and failures per merged MR over comparable periods. This change removes duplicate native validators on branches where they were still active and allows protected dependency reuse; it does not reduce feature-push executions or claim a percentage saving. Keep the two small parallel jobs; custom images, setup jobs and test splitting need measured benefit first.

A later MR-only optimization needs observed event values, one validation per candidate and protected push coverage, plus verified status association and cancellation. Until then, retain branch-push validation.

## Recovery

Use the exact baseline and trigger recovery steps in [Git/CI shipping](git-ci-shipping.md#evidence-and-recovery). Keep hosted migration and production automation disabled. Config-repository delivery is independent.

## Official references

- [GitLab trigger options](https://circleci.com/docs/guides/orchestrate/gitlab-trigger-options/)
- [Pipeline variables](https://circleci.com/docs/reference/variables/)
- [Auto-cancel scope](https://circleci.com/docs/guides/orchestrate/skip-build/)
- [Dependency caches](https://circleci.com/docs/guides/optimize/caching/)
- [GitLab external status association](https://docs.gitlab.com/ci/ci_cd_for_external_repos/external_commit_statuses/)
