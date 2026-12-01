# CircleCI routing and service checks

## Repository policy

| Event | Workflow | Checks |
|---|---|---|
| Push to a feature branch, with or without an open MR | `pilot-validation` | Web, API unit, API e2e, delivery, database, Member browser, candidate catalog and gate |
| Push to `main` | `protected-branch-validation` | Web, API unit, API e2e, delivery, database, Member browser and gate |
| Push to `develop` | `develop-shared-validation` | CircleCI API HTTP, delivery and aggregate gate. GitHub-hosted web and API unit jobs. Blacksmith PostgreSQL and four Member shards |
| MR event, tag or unsupported event | None | No release implied |

`pilot-validation` runs `web-validation`, `api-unit-validation`, `api-e2e-validation`, `delivery-validation`, `database-validation`, `member-browser-validation`, the independent `candidate-catalog` generator and `validation-gate`. `protected-branch-validation` runs the same six validation jobs plus `validation-gate`, never `candidate-catalog`. `member-browser-validation` installs the pinned Chromium runtime and PostgreSQL prerequisites, runs `lint:e2e`/`typecheck:e2e` and then the existing disposable Member browser runner; it is declared coverage, not evidence that the journey already ran here. Every validation job checks the exact revision, pins Node 24.18.0 / pnpm 11.15.0 and installs from the frozen lockfile; Member browser validation uses `medium` for build memory headroom after its production-mode web build exited 137 on `small`. The other validation jobs use `small`. Batch 3 benchmarked `database-validation` on `medium` and rejected it: the database job measured 220.6 s against 216.2-226.3 s on `small`, inside run-to-run variance, while `medium` doubles the credit rate. Keep the database job on `small`.

The feature split pilot is inactive. The restricted dispatch credential stays on `develop` pending the [protected dispatcher and allowlisted MR](../ci/e2e-verification-handoff.md#feature-pilot-prerequisites).

Pilot jobs restore the pnpm download store with a key scoped to the cache policy, branch, platform, toolchain, `package.json`, `pnpm-lock.yaml` and `pnpm-workspace.yaml`. Only `web-validation` saves the store. Member browser validation caches Chromium by feature branch and Playwright version. Both cache writers use 7-day retention. Protected validation installs dependencies and Chromium cold without restoring or saving project caches.

The public member browser receipt includes phase durations in milliseconds and binary exit codes for recorded API builds, Web builds and Playwright runs. It omits the phase list when no valid timings were recorded.

The no-op `validation-gate` requires all six validation jobs on feature branches and `main`. In `pilot-validation` it also requires `candidate-catalog`. The gate consumes no compute. Merge evidence certifies the exact workflow job set — including each split job exactly once, all terminal-success and from the same pipeline — not just a green gate. Native GitLab runner work is disabled, while external status integration and **Pipelines must succeed** remain required. The workflow names retain the existing branch-push status names.

MR-only filtering is deferred. The optimization candidate previously excluded feature pushes and depended on `merge_request` events. CircleCI pipelines #86 and #87 received pushes for that branch but selected no workflows. A no-workflow pipeline does not validate a candidate. The corrected YAML preserves the known branch-push path and ignores separate MR events, so one delivered push selects exactly one workflow.

CircleCI documents **Only Merge Requests** as filtering pushes to branches with an open MR; the preset name does not guarantee a `merge_request` runtime event. Do not reintroduce event filtering based on that assumption. This repository cannot deduplicate multiple service triggers for the same push.

The [1 December timing and smoke handoff](../ci/e2e-verification-handoff.md) traces a protected push across all three providers.

## Service checks

1. In CircleCI Project Settings > Triggers, inspect the existing trigger and its config/checkout source. Preserve branch-push delivery, including `develop` and `main`. The documented **Build Push and Merge Requests** preset supports branch pushes; do not add an overlapping trigger. Verify actual delivery before changing a working setting. Do not use **Only Merge Requests** if it removes protected push coverage.
2. Keep **Auto-cancel redundant workflows** disabled for this program. Global auto-cancel would also cancel `develop` validation and can discard exact-merged-SHA release evidence. Revisit only as a separate policy decision, with a feature-only or explicitly accepted latest-`develop` policy. GitLab's own cancellation setting does not configure CircleCI. Account settings remain unverified until recorded from the service.
3. Push the candidate and confirm one intended workflow for the current SHA, every validation job and the gate successful, and the CircleCI result in the GitLab MR head pipeline. Opening an MR alone is not a guaranteed validation trigger; require a matching successful source-SHA result. Do not merge through a Vercel-only green pipeline.
4. Keep missing/pending/failed/canceled/stale CircleCI validation merge-negative, including when Vercel reports success. Manual final-head review remains required; no automatic approval controller is installed. Certify service enforcement with separately coordinated disposable candidates; do not forge statuses or weaken protections.
5. Confirm post-merge protected validation on `develop`. Before releasing this config to `main`, certify its push coverage and status association before relying on removal of native main validators. The YAML on `develop` does not alter `main` until a release carries it there.
6. Record workflow/config revision, checkout SHA, every validation job URL, the gate result, MR pipeline/ref, trigger and cancellation evidence. The evidence checker requires the exact split job set, each job once and terminal-success, all from the same pipeline and project; a green gate alone is not evidence. YAML tests establish the routing matrix, not account settings or provider delivery.

## Usage measurement and later optimization

Compare workflow counts, total credits, job setup/install time, cache hit/restore time and failures per merged MR over comparable periods. The cutover removed duplicate native validators on branches where they were still active. Feature-push execution frequency stayed the same. The split adds install work to three jobs, so measure credits before drawing a conclusion. Keep the other build jobs on `small`. The Batch 3 `medium` benchmark for `database-validation` showed no reliable speedup and doubled the credit rate. Custom images, setup jobs and test splitting need measured benefit first.

A later MR-only optimization needs observed event values, one validation per candidate and protected push coverage, plus verified status association and cancellation. Until then, retain branch-push validation.

## Recovery

Use the exact baseline and trigger recovery steps in [Git/CI shipping](git-ci-shipping.md#evidence-and-recovery). Keep hosted migration and production automation disabled. Config-repository delivery is independent.

## Official references

- [GitLab trigger options](https://circleci.com/docs/guides/orchestrate/gitlab-trigger-options/)
- [Pipeline variables](https://circleci.com/docs/reference/variables/)
- [Auto-cancel scope](https://circleci.com/docs/guides/orchestrate/skip-build/)
- [Dependency caches](https://circleci.com/docs/guides/optimize/caching/)
- [GitLab external status association](https://docs.gitlab.com/ci/ci_cd_for_external_repos/external_commit_statuses/)
