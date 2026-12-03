# CI/CD, Git and shipping

**CircleCI runs application validation and owns the required GitLab pipeline
status.** GitLab hosts `trackgym101/gymsas` with **Pipelines must succeed**
enabled (skipped pipelines disallowed) and native GitLab runner jobs suppressed
([.gitlab-ci.yml](../.gitlab-ci.yml)).

## Application CI workflows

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
the job list up to 5 times at 3-second intervals only while `report-finish` is
missing or a required job is still pending/queued/in-progress with a `null`
conclusion.

- Coordinate any change to GitHub `main` with an updated `workflowSha` pin and
  a fresh `develop` verification run.
- Member shard 3 also runs the anonymous-access smoke (63 distinct IDs: 16
  desktop auth, 16 mobile auth, 31 API authz) using disposable fixture Auth.
  See [agents/testing.md](agents/testing.md#focused-authentication-and-authorization-smoke)
  for local invocation.

## Verify CircleCI from a local checkout

Use the built-in helpers (`scripts/ci/circleci-inspect.mjs`) — they handle
`CIRCLE_TOKEN` discovery from `.env.dev`, SHA matching, and evidence formatting:

```sh
pnpm ci:status
pnpm ci:logs
pnpm ci:evidence
```

What the merge gate requires for the exact MR source SHA:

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
  1. Complete exact-head CircleCI validation (`pnpm ci:status` / `pnpm ci:evidence`) passes.
  2. Fail-closed pre-MR self-review ([agents/workflow.md](agents/workflow.md#4-self-review-docs-impact-and-merge-readiness)) passes with zero blocking defects.
  3. SHA-protected merge into `develop` via GitLab API/UI (never `main`, never force merge).
  4. Record `Owner-authorized autonomous develop merge (self-review only, no external reviewer) at SHA <sha>` in the MR review field.
  5. Verify post-merge `develop-shared-validation` on the merged `develop` SHA.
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

## CircleCI service checks and feature pilot prerequisites

- Keep CircleCI branch-push delivery active (**Build Push and Merge Requests**;
  do not enable MR-only filtering if it drops protected push coverage).
- Keep **Auto-cancel redundant workflows** disabled so exact merged `develop`
  and `main` validation runs are never discarded.
- The feature split pilot (dispatching feature MRs to GitHub/Blacksmith) stays
  inactive until dispatched from protected configuration independent of
  feature-controlled YAML/caches, keeping the dispatch token strictly scoped
  outside feature jobs and preserving [release gate #22](https://gitlab.com/trackgym101/gymsas/-/issues/22).

## Deployments, configuration, and SQL

| Path | Current owner |
| --- | --- |
| DEV previews | Vercel Git integration (independent of CircleCI) |
| PROD rollout | [production/rollout.md](production/rollout.md) and [production/database-release.md](production/database-release.md) |
| Environment config | [`trackgym101/-gymsas-config`](https://github.com/trackgym101/-gymsas-config) (`main`, GitHub Actions) |
| SQL migrations | [database-migrations.md](database-migrations.md) |
| Delivery routes & internals | [delivery.md](delivery.md) |

## Vercel GitLab preview policy (#85, PERF-15)

Gymtrack uses one fail-open ignored-build-step policy for GitLab previews on both Vercel projects. The policy is implemented only by scripts/ci/vercel-preview-filter.mjs. It never changes CircleCI gates, develop aliases/smoke tests, main suppression, or paired PROD staging.

Behavior:

- develop always builds (exit code 1). This includes direct pushes and merges.
- main/master returns BUILD (exit code 1): suppression is owned by Vercel Git settings (`git.deploymentEnabled.main=false`), and the filter does not cancel it.
- Feature MRs compare from the verified target merge base at repository root.
- Shared/transitive inputs (root configs, lockfiles, packages/, supabase/, scripts/, docs/) build both projects.
- Web-only changes skip the API preview; API-only changes skip the web preview.
- Missing refs, shallow clones, ambiguous merge bases, unclassified paths, non-GitLab or indistinguishable manual/provider contexts fail open and build.

Exit codes follow Vercel Ignored Build Step contract: 0 cancels the build, 1 proceeds with the build.

Trusted preview binding schema (exact, flat JSON in `VERCEL_GITLAB_PREVIEW_BINDING` only):

- `event`: must be exactly `gitlab-merge-request-preview`
- `project`: must equal the CLI `--project` value (`web` or `api`)
- `repository`: must equal `trackgym101/gymsas`
- `mrId`: positive numeric GitLab merge request ID, equal to `VERCEL_GIT_PULL_REQUEST_ID`
- `sourceRef`: GitLab source branch, equal to `VERCEL_GIT_COMMIT_REF`
- `sourceSha`: full 40-character source commit SHA, equal to `VERCEL_GIT_COMMIT_SHA`
- `targetRef`: fully qualified target ref (`refs/heads/...` or `refs/remotes/...`), validated with `git check-ref-format`
- `targetSha`: full 40-character target commit SHA, equal to the resolved target ref

No aliases, nested objects, extra keys, or alternate environment variables are accepted. `VERCEL_ENV` must be `preview`, `VERCEL_GIT_PROVIDER` must be `gitlab`, and the native repository owner/slug must reconcile with `trackgym101/gymsas`. `develop`, `main`, and `master` always build. Missing refs, shallow clones, ambiguous merge bases, unclassified paths, mismatched metadata, or non-GitLab contexts fail open and build.

This mechanism is build-only until an owner-established trusted per-event integration supplies the binding together with a full (non-shallow) checkout. It does not claim live GitLab/Vercel integration, hosted skip proof, or deployment-slot avoidance.

Outcome accounting (record separately in the preview matrix):

- Build CPU avoided (potential): true only when the filter skips a build. This is an estimate of avoided build minutes, not a provider invoice line.
- Deployment slot avoided: always false for this mechanism. Ignored Build Step cancellations still count toward Vercel deployment/concurrency limits; true slot avoidance requires provider-level Git deployment settings and remains an owner action.

Rollback: remove the Ignored Build Step command from both Vercel projects (or revert the ci/85-gitlab_vercel_preview_filter MR). main suppression and manual paired PROD staging (vercel --prod --skip-domain) are untouched by this policy and do not require rollback.
