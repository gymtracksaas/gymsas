# CI/CD, Git and shipping

## GitHub cutover

[GymTrack CI](../.github/workflows/ci.yml) validates PR merge commits and pushes to develop and main.
The scheduled run checks develop at 06:00 UTC once the workflow reaches main.
App, database and delivery start together. Four browser shards reuse the app build.
Require `validation-gate` on both protected branches after a successful run. Rerun all jobs together
because receipts and build artifacts are scoped to a run attempt. The [image publisher](../.github/workflows/ci-image.yml)
builds both architectures on main. Review and update the manifest digest in all four jobs after image changes.

Production stays off until the production environment is restricted to main, reviewers are configured,
all secrets listed under the production job are populated, and the old production trigger is disabled.
Set repository variable `PRODUCTION_ENABLED=true` last. Only a validated main push can start
[release.sh](../.github/scripts/release.sh). It tags, checks SQL, stages both services, verifies smoke
and domain state, then promotes API and web and records a GitHub release. On failure inspect the SQL
ledger, tag and both aliases before rerunning. Disabling the variable stops future releases only.

## Legacy GitLab and CircleCI operation

The following instructions apply to the old project during transition.

GitLab hosts `trackgym101/gymsas` with **Pipelines must succeed** enabled and
skipped pipelines disallowed. Native GitLab jobs are disabled
([.gitlab-ci.yml](../.gitlab-ci.yml)). Validation and release execution are split by branch:

- **Feature branches & `develop`:** GitHub Actions + managed runners (Avrea or Blacksmith, [full GitHub validation](#full-github-validation)) via `pnpm ci:run`. Feature branches skip Playwright browser shards by default to conserve managed-runner minutes (pass `--with-browser` to opt in on demand); protected `develop` runs stay full and unskipped.
- **Daily `develop` browser check (06:00 UTC):** CircleCI `nightly-develop-browser-validation` ([.circleci/config.yml](../.circleci/config.yml)), triggered by a daily `ops/nightly-browser` push synced from `develop` (`member-browser-validation`, `shards: 2`).
- **`main` (production releases):** CircleCI only ([.circleci/config.yml](../.circleci/config.yml)), triggered exclusively on `main` push by a `main`-filtered GitLab webhook and CircleCI trigger filter. After `validation-gate` passes, CircleCI runs the automated production rollout (`prod-rollout` job group: `prod-tag-and-sql` → `prod-stage-and-smoke` → `prod-promote-and-record`) atomically under `serial-group: gymtrack-prod-release` using the isolated `gymtrack-prod-release` context.

## Full GitHub validation

Run `pnpm ci:run --dry-run` to inspect the dispatch for the clean, pushed
candidate. Run `pnpm ci:run --mr <iid> --watch` for a ready feature MR (default
`--provider avrea`; do not pass `--provider blacksmith` while Avrea is below 80%
of its monthly free allowance—switch at/above 80% or for failover—pass `--with-browser` to include Playwright shards on demand, and `--shards 2|4` if explicitly benchmarking). Explicit `--mr <iid>` verifies the
targeted GitLab merge request is opened, ready, targeting `develop`, and at the
exact branch and SHA before dispatch. Run `pnpm ci:run --watch` on pushed
`develop` before `develop` → `main` release candidates (or after any
non-fast-forward/direct commit on `develop`). Protected branch dispatch defaults
to `report_status=false` so `GITLAB_STATUS_TOKEN` stays at `Developer`. A
standalone GitHub dispatch on `main` is diagnostic. The
[main release gate](production/main-release-gate.md#3-merged-main-ci) uses the
CircleCI run. Use `--no-report` on feature branches only for an explicit
standalone evidence need. Draft pushes do not dispatch validation (0 runner
minutes on drafts), and **do not run iterative `--no-report` full CI loops on
Draft MRs**: validate locally first, rebase on `develop`, finish self-review,
mark the MR Ready, then run `pnpm ci:run --mr <iid> --watch` once. `pnpm ci:run`
refuses duplicate dispatch when an identical SHA run is already active. When a
full `workflow_dispatch` validation run has already passed on the exact SHA with
`--no-report` (for example, pre-DEV-apply risky SQL validation on a Draft MR)
and its trusted `plan-policy-1` artifact is still live, `pnpm ci:run --mr <iid> --watch`
automatically dispatches `.github/workflows/publish-verified-status.yml`
(`ubuntu-slim`, 0 managed-runner minutes) to re-verify the run and publish
`Blacksmith / Gymtrack validation` to GitLab without re-running full CI (use
`--publish-run <run-id>` to target a specific run or `--force-rerun` to force a
fresh validation run).

The [full GitHub workflow](https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/gymtrack-validation.yml)
uses a hybrid free-tier runner split with four consolidated validation jobs:
`ubuntu-slim` runs `plan`, `validation-gate`, and `publish-gitlab-status`;
`ubuntu-24.04-arm` runs `delivery-validation` (including conditional
`pnpm test:e2e:api` when API HTTP checks apply); and the selected managed
provider runs `app-validation` (consolidating web validation and API unit
validation) on its `2-vcpu` x64 runner (`avrea-ubuntu-24.04-2-vcpu` or
`blacksmith-2vcpu-ubuntu-2604`), `database-validation` (including the
conditional migration catalog check that absorbed `candidate-catalog`) on Avrea
`1-vcpu` (`avrea-ubuntu-24.04-1-vcpu`) or Blacksmith `2-vcpu`
(`blacksmith-2vcpu-ubuntu-2604`), and `member-browser-validation` (4 shards on
`2-vcpu` using duration-weighted file-level sharding in `scripts/qa/run-journeys.mjs`,
with E2E lint/typecheck and Auth/API smoke on Shard 3 for balanced
wall-clock). Browser shards reuse the validated `.next` and `apps/api/dist`
builds (`retention-days: 1`) from the same run. Content-addressed `pnpm-v4`
caches are keyed by architecture and lockfile hash (pruned on miss) so
unchanged lockfiles hit immediately across branches and providers, while
mutable `next-v4` build caches are written only on `develop` and restored
read-only on feature branches.

On feature branches, `plan` evaluates the complete diff against `develop` and
skips a job only when the trusted plan proves the job is outside the change
(docs-only including `.agents/**/*.md` / `.agent/**/*.md` / `.claude/**/*.md` /
`.cursor/**/*.md`, offline `scripts/delivery/**` / `scripts/observability/**` /
`scripts/ci/**` / `scripts/tests/**` excluding `run-journeys.test.mjs`, and
test-only scopes skip unneeded managed and API HTTP stages; web-only and
`tests/e2e`-only MRs also skip API HTTP checks). Workflow, package,
journey-runner, and ambiguous changes run the complete profile. Both protected
branches (`develop` and `main`) run every validation job with zero skips when
dispatched, including the 63-ID Auth/API smoke and full isolated PostgreSQL 17
RLS acceptance. Use `node scripts/ci/collect-timings.mjs --github-run <MR>:<run-id>`
for per-provider runner minutes/USD estimates (switch provider at 80% of monthly
free allowance: 2,400 min on Avrea or Blacksmith) and provider dashboards for
authoritative billing.

The final `publish-gitlab-status` job (and the standalone
`publish-verified-status.yml` republisher for already-passing `--no-report`
runs) uses the main-only `gitlab-status-publisher` environment and verifies the
run's own `GITHUB_SHA` on `refs/heads/main`, first attempt, trusted plan policy,
job inventory/conclusions, and live GitLab branch/MR revision before publishing,
ignoring skipped `[skip ci]` MR pipelines so GitLab always receives a clean
status. Candidate jobs only receive the read-only checkout credential. The
publisher checks out only `EGA-BUILDS/gymtrack-ci-cd` and does not run
application code or share its caches. A failed validation cannot publish
success.

GitLab accepts a successful pipeline even if it contains only Vercel checks.
Keep **Pipelines must succeed** and discussion merge requirements enabled.
Verify the selected pipeline on the exact SHA and the corresponding GitHub run
for each feature merge. Follow the main release gate for release merges. If the gate fails after activation, disable status publication
and follow the [CircleCI rollback procedure](#circleci-rollback-workflows-for-feature-branches-and-develop).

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
  1. Confirm exact-head `pnpm ci:run --mr <iid> --watch` passes and `Blacksmith / Gymtrack validation` is green on the selected GitLab pipeline.
  2. Fail-closed pre-MR self-review ([agents/workflow.md](agents/workflow.md#4-self-review-docs-impact-and-merge-readiness)) passes with zero blocking defects.
  3. SHA-protected merge into `develop` via GitLab API/UI (never `main`, never force merge).
  4. Record `Owner-authorized autonomous develop merge (self-review only, no external reviewer) at SHA <sha>` in the MR review field.
  5. **Post-merge `develop` CI policy:** Verify via `glab api projects/86933795` that `merge_method` is `ff` and squash-on-merge was not used — when both hold, the merged `develop` tip is the exact SHA already validated on the MR, so skip redundant post-merge `develop` CI for FF-merged feature MRs. Otherwise (non-FF, squashed, or direct commits on `develop`), and before every `develop` → `main` release candidate, run full unskipped `pnpm ci:run --watch` on `develop`.

Production releases (`main`), hosted PROD migrations, and provider operations
remain owner-controlled by default (see [production/rollout.md](production/rollout.md)
and [standing authorization](../AGENTS.md#standing-authorization)).

## Deployments, configuration, and SQL

| Path | Current owner |
| --- | --- |
| DEV previews | Vercel Git integration on `develop` (independent of CI) |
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

## CircleCI rollback workflows for feature branches and develop

The feature and `develop` CircleCI routes were paused when validation moved to
GitHub Actions + managed runners to conserve CircleCI credits. The current
[CircleCI config](../.circleci/config.yml) defines only the active protected
`main` workflow and the daily `ops/nightly-browser` Playwright check. Restoring the historical routes requires restoring their reviewed
workflow definitions and configuring their triggers alongside the protected route.

| Push target | CircleCI workflow | Required jobs |
| --- | --- | --- |
| Feature branch | `pilot-validation` | `web-validation`, `api-unit-validation`, `api-e2e-validation`, `delivery-validation`, `database-validation`, `member-browser-validation`, `candidate-catalog`, `validation-gate` (**8 jobs**) |
| `develop` | `develop-shared-validation` | `github-shared-validation` (dispatches exact GitLab SHA to [gymtrack-validation.yml](https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/gymtrack-validation.yml) on GitHub Actions + managed runners), `api-e2e-validation`, `delivery-validation`, `validation-gate` (**4 CircleCI jobs** + verified Actions run & receipts) |

### Verify CircleCI after rollback

Use the inspection helpers for protected `main` or for the historical routes
if restored:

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
2. **MR evidence:** Populate all fields in the
   [MR template](../.gitlab/merge_request_templates/Default.md) (`Final source SHA`,
   `GitHub Actions (Avrea or Blacksmith) run URL, pinned workflow SHA, and GitLab status association`,
   `GitLab current-head pipeline/ref association`, and
   `Independent reviewer and reviewed SHA`).
3. **Rollback prerequisites:** When restoring CircleCI, enable branch-push
   delivery for the restored targets while preserving protected `main` routing,
   and keep **Auto-cancel redundant
   workflows** disabled so exact merged `develop` and `main` validation runs are
   never discarded.
