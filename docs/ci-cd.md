# CI/CD, Git and shipping

GitLab hosts `trackgym101/gymsas` with **Pipelines must succeed** enabled and
skipped pipelines disallowed. Native GitLab jobs are disabled
([.gitlab-ci.yml](../.gitlab-ci.yml)). GitHub Actions and Blacksmith provide the required
validation. CircleCI triggers are paused. Use the
[full GitHub validation procedure](#full-github-validation) to verify
the exact revision before merging.

## CircleCI rollback workflows

[.circleci/config.yml](../.circleci/config.yml) selects the workflow by push
target. MR events, tags (`prod-v*`), and reserved branches
(`ops/delivery-policy`, `ops/delivery-state`) select no workflow.

| Push target | CircleCI workflow | Required jobs |
| --- | --- | --- |
| Feature branch | `pilot-validation` | `web-validation`, `api-unit-validation`, `api-e2e-validation`, `delivery-validation`, `database-validation`, `member-browser-validation`, `candidate-catalog`, `validation-gate` (**8 jobs**) |
| `develop` | `develop-shared-validation` | `github-shared-validation` (dispatches exact GitLab SHA to [gymtrack-validation.yml](https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/gymtrack-validation.yml) on GitHub Actions + Blacksmith), `api-e2e-validation`, `delivery-validation`, `validation-gate` (**4 CircleCI jobs** + verified Actions run & receipts) |
| `main` | `protected-branch-validation` | Six CircleCI validation jobs + `validation-gate` (**7 jobs**; no `candidate-catalog`) |

### Job coverage and runtime boundaries

- `web-validation`: web lint, typecheck, tests, and build.
- `api-unit-validation`: API lint, typecheck, unit tests, and build.
- `api-e2e-validation`: API HTTP tests.
- `delivery-validation`: OpenAPI contracts, delivery script tests, and SQL/catalog history.
- `database-validation`: disposable PostgreSQL 17 acceptance (RLS/access). Runs on `small` with a frozen API workspace install.
- `member-browser-validation`: E2E lint/typecheck + bounded Member Playwright journey in a disposable stack (`medium` executor; four CircleCI shards on feature branches, four Blacksmith shards on `develop`, one CircleCI runner on `main`). Feature shards build the API and web concurrently before starting their disposable acceptance stack.
- `candidate-catalog`: regenerates candidate catalogs and verifies determinism (feature branches only).
- `validation-gate`: CircleCI no-op aggregator with required job dependencies; CircleCI supplies the final external GitLab pipeline status.

Jobs verify `CIRCLE_SHA1`. Jobs that install application dependencies use pinned Node/pnpm versions with
`--frozen-lockfile`. Feature jobs have no migration, runtime, SOPS,
deployment, or GitLab API credentials. Feature jobs cache the pnpm store (written only by
`web-validation`) and Chromium (7-day retention); protected workflows install
cold without project caches.

Feature browser shards share one required CircleCI job. Each shard uses its own
disposable stack, and node zero runs browser lint and typecheck once. CircleCI
keeps a browser receipt for each node. Use all four receipts to compare total
coverage with the unsharded baseline and compare workflow wall time separately
from aggregate executor time.

## Feature database eligibility

The feature workflow keeps `database-validation` required. Before installing
the application toolchain it compares the exact checkout with its unique
merge base against a fresh fetch of the project's `origin/develop`. The
classifier's explicit allowlist starts with the public landing page's CSS
module and the UI, CI, and testing Markdown guides. All other paths, file
type or executable mode changes, empty diffs, and uncertain Git results
require isolated PostgreSQL acceptance. Deletions are included and a rename
is evaluated as a deletion plus an addition. `main` and the shared
`develop` workflow always run their existing database acceptance.

The CircleCI job publishes one verdict artifact. `database-run-receipt`
accompanies the isolated acceptance log. `database-skip-receipt` records
`skipped`, candidate SHA, merge base, and `eligible-diff`. Use
`pnpm ci:evidence --sha <candidate> --branch <branch>` from a clean,
current protected-policy checkout that has the candidate commit available.
It checks the database job's artifacts and independently classifies the exact
candidate against fresh `develop`. It rejects missing, stale or inconsistent
receipts. A skip must use the CircleCI config and classifier committed at
the trusted merge base. Rebase and run CI again if a changed base invalidates
a receipt. Legacy runs must have the database acceptance log.

The offline delivery collector still requires its independently approved
compiled configuration digest. Keep skip-capable feature configurations out
of that collector's approved policy until it can verify the skip receipt.

## Shared workflow pin and smoke

On `develop`, `github-shared-validation` uses the protected-only
`gymtrack-actions-pilot` context (SSH reruns disabled) and pins `workflowSha`
in [scripts/ci/github-shared-validation.mjs](../scripts/ci/github-shared-validation.mjs).
The bridge verifies the first dispatched attempt and exact job set, retrying
the job list up to 5 times at 3-second intervals only while `publish-gitlab-status` is
missing or a required job is still pending/queued/in-progress with a `null`
conclusion.

- Coordinate any change to GitHub `main` with an updated `workflowSha` pin and
  a fresh `develop` verification run.
- Member shard 3 also runs the anonymous-access smoke (63 distinct IDs: 16
  desktop auth, 16 mobile auth, 31 API authz) using disposable fixture Auth.
  See [agents/testing.md](agents/testing.md#focused-authentication-and-authorization-smoke)
  for local invocation.

## Full GitHub validation

Run `pnpm ci:run --dry-run` to inspect the dispatch for the clean, pushed
candidate. Run `pnpm ci:run --mr <iid>` for a ready feature MR and
`pnpm ci:run` on the pushed `develop` or `main` revision (protected branches
automatically default `report_status=false` so `GITLAB_STATUS_TOKEN` stays
least-privilege `Developer` without hitting protected-branch HTTP 403). Use
`--no-report` on feature branches for standalone evidence.
Draft pushes do not dispatch validation.

The [full GitHub workflow](https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/gymtrack-validation.yml)
uses the complete feature diff against `develop`. It skips a job only when
the trusted plan proves the job is outside the change. Workflow, tooling and
ambiguous changes run the complete profile. Both protected branches run every
validation job. Browser shards reuse the validated web and API builds from the
same run. Use `node scripts/ci/collect-timings.mjs --github-run <MR>:<run-id>`
for runner minutes and provider billing records for charges.

The final publisher uses the main-only `gitlab-status-publisher` environment
and verifies the approved workflow revision, first attempt, job conclusions,
and the live GitLab ref before publishing. Candidate jobs only receive the
read-only checkout credential. The publisher checks out the CI repository
and does not run application code or share its caches. A failed validation
cannot publish success.

GitLab accepts a successful pipeline even if it contains only Vercel checks.
Activate the publisher only after a disposable MR proves GitLab blocks an
untested SHA and a failed validation, allows the validated SHA, and blocks
again after a push. Keep the pipeline and discussion merge requirements
enabled. Verify the selected pipeline on the exact SHA and the corresponding
GitHub run for each merge. If the gate fails after activation, disable status
publication and restore CircleCI triggers when execution credits are available.

## Verify CircleCI after rollback

Use the built-in helpers (`scripts/ci/circleci-inspect.mjs`) — they handle
`CIRCLE_TOKEN` discovery from `.env.dev`, SHA matching, and evidence formatting:

```sh
pnpm ci:status
pnpm ci:logs
pnpm ci:evidence
```

When the rollback workflow is active, verify the exact MR source SHA:

1. **Exact-head CI:** Complete canonical job set (`scripts/ci/circleci-evidence.mjs`)
   terminal-success once from the same CircleCI pipeline/project, matching
   `trigger_parameters.gitlab.checkout_sha`, `ref`, and `.circleci/config.yml`
   revision, with valid GitLab head-pipeline status association. A green
   `validation-gate` or Vercel preview status alone is never sufficient.
2. **For `develop`:** Also inspect the linked Actions run ID from the bridge
   log (`gh run view <run-id> -R EGA-BUILDS/gymtrack-ci-cd --json headSha,displayTitle,jobs`)
   and verify all matrix jobs and receipts match the exact GitLab SHA.
3. **MR evidence:** Populate all fields in the
   [MR template](../.gitlab/merge_request_templates/Default.md) (`Final source SHA`,
   `CircleCI workflow/config revision and application/database job links`,
   `GitLab current-head pipeline/ref association`, and
   `Independent reviewer and reviewed SHA`).

## Record review or an owner exception

Independent non-author human review of the exact source SHA is the default
requirement (verify live GitLab approval rules via
`glab api projects/trackgym101%2Fgymsas/approvals`; zero required approvals in
GitLab does not waive team review). Any new push invalidates prior CI and
review.

- **Owner waiver (single `develop` MR):** Owner may explicitly waive review for
  a specific `develop` MR; record MR number, exact SHA, and owner decision.
- **Owner-authorized autonomous `develop` merges:** When the owner explicitly
  authorizes autonomous merging into `develop` in the conversation:
  1. Confirm the exact-head full GitHub workflow passes and its verified status is on the selected GitLab pipeline.
  2. Fail-closed pre-MR self-review ([agents/workflow.md](agents/workflow.md#4-self-review-docs-impact-and-merge-readiness)) passes with zero blocking defects.
  3. SHA-protected merge into `develop` via GitLab API/UI (never `main`, never force merge).
  4. Record `Owner-authorized autonomous develop merge (self-review only, no external reviewer) at SHA <sha>` in the MR review field.
  5. Verify the post-merge full GitHub workflow on the merged `develop` SHA.
- **CI-001 initiative review policy (`#41`, tasks `#42`–`#50`, `develop` only):**
  Qualifying MRs may use SOL 6.2 Low (`codex / gpt-6.2-sol`, `reasoningEffort: low`)
  in a fresh review context as the independent technical gate (`APPROVED`/`PASS`,
  zero unresolved P0/P1/P2 or acceptance-blocking P3 findings, max 2 substantive
  rejections per task without owner recovery exception, SOL never edits/merges).
  Record SOL identity, SHA, and verdict distinctly from human approval, and
  verify post-merge `develop-shared-validation`.

Production releases (`main`), hosted PROD migrations, and provider operations
remain owner-controlled by default (see [production/rollout.md](production/rollout.md)
and [standing authorization](../AGENTS.md#standing-authorization)).

## CircleCI rollback prerequisites

- When restoring CircleCI, enable branch-push delivery (**Build Push and Merge Requests**;
  do not enable MR-only filtering if it drops protected push coverage).
- Keep **Auto-cancel redundant workflows** disabled so exact merged `develop`
  and `main` validation runs are never discarded.

## Deployments, configuration, and SQL

| Path | Current owner |
| --- | --- |
| DEV previews | Vercel Git integration on `develop` (independent of CircleCI) |
| PROD rollout | [production/rollout.md](production/rollout.md) and [production/database-release.md](production/database-release.md) |
| Environment config | [`trackgym101/-gymsas-config`](https://github.com/trackgym101/-gymsas-config) (`main`, GitHub Actions) |
| SQL migrations | [database-migrations.md](database-migrations.md) |
| Delivery routes & internals | [delivery.md](delivery.md) |

## Vercel Git deployments

Both versioned project configs enable automatic Git deployments only for `develop`.
Feature branches, including slash-named branches, and `main` do not trigger Git
deployments. Protected `develop` receives changes through merge; both web and API
then build for DEV. The GitLab merge gate remains required. Existing failed statuses on earlier commits are historical and are not
cleared by this policy.

After rollout, verify that a new feature revision creates no failing web or API
Vercel deployment check and that both projects deploy the resulting merged
`develop` SHA. The policy is versioned configuration, not proof of hosted behavior.
To restore the prior branch policy, revert the configuration change on both
projects through a reviewed MR; retain `main` Git suppression and the manual
paired PROD staging procedure. See [Vercel Git configuration](https://vercel.com/docs/project-configuration/git-configuration).
