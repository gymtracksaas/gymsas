# Git, CI and shipping

## Application validation and review

CircleCI is the application repository's only CI runner. `pilot-validation` selects GitLab pushes to branches other than `develop`, `main` and the reserved `ops/delivery-policy` and `ops/delivery-state` branches; `protected-branch-validation` selects pushes to `develop` and `main` only. The two `ops/` branches are reserved for controlled policy installation and controller writes, so an ordinary application workflow never runs there. `scripts/tests/ci-config.test.mjs` reads those names from the policy-installation manifest and asserts that neither workflow selects them, so the exclusion cannot drift from the declared policy. Feature branches run whether or not an MR is open. MR events, tags and other events select neither workflow, avoiding a second validation from a separate MR event. A matching push must still reach CircleCI: complete the [service checks](circleci-cutover.md). MR-only trigger filtering is deferred because the observed account delivers branch pushes; a trigger preset's name does not establish the runtime event type. Native GitLab runner pipelines are suppressed on every branch once this configuration reaches that branch.

Both workflows run web, API unit, API e2e, delivery, database and Member browser validation in parallel, then finish with the no-op `validation-gate`; feature branches also run the independent candidate catalog generator. Each job that checks out code verifies `CIRCLE_SHA1`, uses Node 24.18.0 / pnpm 11.15.0 and installs from the frozen lockfile. `database-validation` remains the measured critical path and runs on `small`; Batch 3's `medium` benchmark was slower (database job 220.6 s against 216.2-226.3 s on `small`) and doubled the credit rate, so it was reverted. Member browser validation uses `medium` for build memory headroom after its production-mode web build exited 137 on `small`. `web-validation` runs web lint/typecheck/test/build, `api-unit-validation` runs API lint, `tsc --noEmit`, unit tests and build, `api-e2e-validation` runs the API HTTP suite, `delivery-validation` runs the contract check, delivery scripts and the historical SQL/catalog check against `develop` and `main`, and `database-validation` runs isolated PostgreSQL 17.11 acceptance, and `member-browser-validation` installs the pinned Chromium runtime and PostgreSQL prerequisites, runs `lint:e2e`/`typecheck:e2e` and then the existing disposable Member browser runner, failing on a missing prerequisite or nonzero runner exit. No job connects to shared DEV or PROD. Declaring the browser job adds CI coverage but does not prove the journey ran or passed in CircleCI. `validation-gate` is a no-op job requiring all six validation jobs; the workflow also fails if the candidate generator fails. Do not add selective test routing without measured savings and equivalent candidate coverage.

`next build` type-checks the whole project, so `web-validation` runs `pnpm --filter web typecheck` (`next typegen && tsc --noEmit`) and then builds with `GYMTRACK_SKIP_BUILD_TYPECHECK=1` set on the `Build web` step only. `apps/web/next.config.mts` maps that explicit opt-out to `typescript.ignoreBuildErrors`; the default `pnpm build:web` and a Vercel build keep full type checking. Each install stays scoped to the workspace subset its commands use: `api-unit-validation` and `api-e2e-validation` install `--filter 'api...'`, `delivery-validation` installs `--filter gymsas --filter 'api...'` (root `@playwright/test` plus `apps/api`'s `vitest`/`typescript`/`postgres`, skipping `apps/web`), and `web-validation`, `database-validation`, `member-browser-validation` and `candidate-catalog` install the full workspace. Every install still reads its packages from the same shared store, so a narrower install cannot lose cache coverage.

Both the split jobs and the database job restore only the pnpm download store, keyed by scope, branch, platform, toolchain, `package.json`, `pnpm-lock.yaml` and `pnpm-workspace.yaml`; the workspace file carries the install policy, so changing it invalidates the store. Only `web-validation` saves it; the other jobs restore without writing, and only that writer declares a 7-day job-level cache retention. A first parallel run can miss the cache; do not serialize validation just to warm it. An untrusted (feature-branch) job first tries `pnpm-v2-untrusted-<branch>-...` and then falls back read-only to the trusted `pnpm-v2-protected-develop-...` store, which the `develop` writer fills with the full workspace, so a new branch does not start cold and every narrower install still finds its packages. A protected (`develop`/`main`) job keeps exactly its own branch-scoped key: it never reads an `untrusted` store and never inherits the develop fallback. Writes stay branch-scoped, so an untrusted branch cannot seed a protected key. `member-browser-validation` applies the same rule to its Chromium cache: `chromium-v1-untrusted-<branch>-...` may fall back to `chromium-v1-protected-develop-...`, while a protected branch restores only its own key. These keys avoid accidental mixing and keep protected jobs out of untrusted stores; they are not an access-control boundary against malicious pipeline configuration. Validation receives no migration, runtime, SOPS, deployment or GitLab API credentials.

For each MR, verify the current source SHA, CircleCI workflow/config revision, the complete successful job set and every checkout SHA. The evidence contract requires each split validation job, `database-validation`, `member-browser-validation` and the gate exactly once, all terminal-success and from the evidence pipeline and project; pilot evidence also requires `candidate-catalog` and protected evidence rejects it. A green gate alone does not satisfy the set. Verify CircleCI's external status belongs to the MR's selected current-head pipeline and ref. Keep GitLab's **Pipelines must succeed** enabled and skipped pipelines disallowed. A successful Vercel status alone does not establish validation. Missing, failed, canceled, skipped, pending, stale or incorrectly associated CircleCI evidence blocks the team's merge decision, even if the UI appears green.

The evidence contract is implemented by existing read-only checks. `scripts/ci/circleci-evidence.mjs` validates a candidate's job set, per-job checkout SHA, workflow/config revision and pipeline/ref association; `scripts/ci/circleci-evidence.test.mjs` and `scripts/tests/ci-config.test.mjs` keep that validator and the declared workflow names honest. Run the validator against the exact MR head; a pass on a different SHA is not evidence. The validator is an executable check, not a GitLab external status check or server-side gate: it cannot itself stop a merge.

Follow [the review and approval rules](#record-review-or-an-owner-exception) for the exact final SHA. MR validation covers the source revision. Verify the protected workflow on the merged SHA before releasing the integrated revision.

Record that evidence in the [MR template](../../.gitlab/merge_request_templates/Default.md) fields rather than in free-form prose: `Final source SHA` is the current MR head (recheck after every push); `CircleCI workflow/config revision and application/database job links` names the executed workflow and every canonical job; `GitLab current-head pipeline/ref association` records the head pipeline, its SHA and source ref, and the `CircleCI: Workflow ...` status at that SHA; `Independent reviewer and reviewed SHA` records the reviewer and reviewed revision or the owner exception for that exact revision. Missing or stale field values block the merge decision just like missing CI.

Do not assume GitLab enforces the human half of this gate. Verify project settings read-only before relying on them: `glab api projects/trackgym101%2Fgymsas/approvals` reports the required approval count and rules, and the project payload reports `only_allow_merge_if_pipeline_succeeds` and `allow_merge_on_skipped_pipeline`. Zero required approvals means an MR can appear `approved: true` with no reviewer, so the template's reviewer field is the evidence. Enabling a non-author approval rule, resetting approvals on push and keeping the pipeline gate are a separate owner project-settings action; an application MR does not change project-wide settings. Re-check live values when resuming, because settings can change after any review.

## Migrations and delivery

Current state: the guarded manual premerge DEV migration procedure remains authoritative. The proposed postmerge protected-CI publisher is not implemented or active and requires a supervised cutover; CI does not apply hosted SQL. Independent exact-revision review follows [REVIEW.md](../../REVIEW.md). GitLab task conventions are documented in [gitlab-tasks.md](gitlab-tasks.md); they do not replace this merge gate or activate delivery. Tracker migration from Linear remains pending verification, so Linear stays the usable coordination mechanism until an explicit GitLab handoff records the same owner, slot and candidate state.

Use the standard [MR template](../../.gitlab/merge_request_templates/Default.md). Schema changes record an owner, reviewed risk, ordered versions/checksums, applied commit/receipt, compatibility proof and whether DEV is ahead of `develop`. Follow [database migrations](../database-migrations.md); risky SQL needs successful isolated database CI before manual application. No CI or preview applies hosted SQL.

No migration, preparation or deployment jobs remain in active GitLab YAML. The guarded scripts remain available for reviewed recovery, not an active release path. GitHub Actions owns the separate [config repository](https://github.com/trackgym101/-gymsas-config); its DEV config-delivery workflow requires the repository variable `CONFIG_DEV_DELIVERY_ENABLED` to be exactly `true`. Verify its live setting separately; GYM-48 is not a delivery prerequisite. This application workflow does not activate config delivery or production.

Provider Git deployments, including automatic previews, are separate from CircleCI and may run independently. Agents do not manage them or use hosted acceptance endpoints; a provider deployment is not established by local checks. Provider operations and hosted acceptance remain owner responsibilities, described in [delivery](../simple-delivery.md#dev-release-ordering).

## Evidence and recovery

Attach current CI/job links, pipeline/ref/SHA association and reviewer identity to the MR using the template fields named above. Agents record local acceptance separately; the owner records provider deployment SHA and hosted smoke evidence. No old pilot result certifies a new revision. Disposable automated acceptance, local shared-DEV checks and owner-hosted verification are separate claims; see [domain context](../../CONTEXT.md).

For this optimization's rollback, restore `.circleci/config.yml`, `.gitlab-ci.yml` and the matching CI test expectations from `14d712893f8525d7933659e5248ef84ab607d37f`, then restore the previous CircleCI trigger settings. Rewrite only the CI-specific parts of the runbooks to describe that restored behavior. Preserve the agent/context/design guides merged in MR !81; do not restore older documentation wholesale. That baseline restores branch-push CircleCI validation and native main validators; it does not restore native MR approval enforcement. Keep hosted migrations and app delivery disabled. Never disable merge checks to work around missing CI.

## Verify CircleCI from a local checkout

1. Get the MR source SHA, source branch and selected head pipeline from GitLab. Use `GET /projects/:id/merge_requests/:iid` and `GET /projects/:id/repository/commits/:sha/statuses`. Find the successful `CircleCI: Workflow pilot-validation` entry tied to that pipeline ID. Its target URL contains the CircleCI workflow ID. GitLab can show an overall green CircleCI status and return an empty job list for the external pipeline. Read the individual jobs from CircleCI.
2. Read `CIRCLE_TOKEN` from the ignored root `.env.dev` with Node's `parseEnv` and send it only in the `Circle-Token` header to `https://circleci.com/api/v2/`. From a linked worktree, use the absolute path to the primary checkout's env file. If the process environment has no token, check that file before reporting an access blocker. Follow the [local credential handling rules](../../AGENTS.md#standing-authorization-for-project-work).
3. Fetch `GET /workflow/{id}`, `GET /workflow/{id}/job` and `GET /pipeline/{pipeline-id}`. Read every job page. Require the successful workflow and all jobs in the [canonical job set](../../scripts/ci/circleci-evidence.mjs) exactly once from the same project and workflow. `pilot-validation` has eight jobs. `protected-branch-validation` has seven because it omits `candidate-catalog`.
4. Match `trigger_parameters.gitlab.checkout_sha` and `trigger_parameters.gitlab.ref` to the GitLab source SHA and full branch ref. CircleCI may expose those fields even when its v2 pipeline response has no `vcs` object. Fetch `GET /pipeline/{pipeline-id}/config` and check that its source matches `.circleci/config.yml` at that SHA. The compiled config shows which executable jobs run the checkout guard. Each passing guard checks the actual checkout against `CIRCLE_SHA1`. Use the job log to confirm the checkout SHA if the compiled config and job status cannot establish it. Verify the no-op `validation-gate` in the workflow job list. Record the workflow link, CI job results, SHA and GitLab pipeline ID in the MR evidence.

The Bash example below retrieves the workflow, pipeline identity and all job pages. Run it from a checkout and pass the workflow UUID and the path to the ignored env file. Compare its output and the pipeline config with the GitLab MR as described above.

```bash
node --input-type=module - WORKFLOW_UUID "/path/to/.env.dev" <<'JS'
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';

const [, , workflowId, envPath] = process.argv;
if (!/^[a-f0-9-]{36}$/i.test(workflowId ?? '')) throw new Error('Enter the CircleCI workflow UUID.');
const token = parseEnv(await readFile(envPath, 'utf8')).CIRCLE_TOKEN;
if (!token) throw new Error('CIRCLE_TOKEN is missing from the env file.');

async function get(path) {
  const response = await fetch(new URL(path, 'https://circleci.com/api/v2/'), {
    headers: { 'Circle-Token': token },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`CircleCI API returned HTTP ${response.status}.`);
  return response.json();
}

const workflow = await get(`workflow/${workflowId}`);
const pipeline = await get(`pipeline/${workflow.pipeline_id}`);
const gitlab = pipeline.trigger_parameters?.gitlab;
console.log({ workflow: workflow.name, status: workflow.status, pipeline: pipeline.id,
  project: pipeline.project_slug, sha: gitlab?.checkout_sha, ref: gitlab?.ref });
let pageToken;
do {
  const query = pageToken ? `?page-token=${encodeURIComponent(pageToken)}` : '';
  const page = await get(`workflow/${workflowId}/job${query}`);
  console.table(page.items.map(({ name, status, job_number, project_slug }) =>
    ({ name, status, job_number, project_slug })));
  pageToken = page.next_page_token;
} while (pageToken);
JS
```

[CircleCI v2 API reference](https://circleci.com/docs/api/v2/) · [GitLab pipeline trigger parameters](https://circleci.com/docs/guides/orchestrate/pipeline-variables/#trigger-and-event-information) · [CircleCI checkout SHA variable](https://circleci.com/docs/reference/variables/)

## Record review or an owner exception

Independent human review of the exact source SHA is the default team requirement. Record the non-author reviewer and reviewed SHA in the MR. Check that evidence even when GitLab requires zero approvals. A later push requires fresh CI and review of the new SHA.

For an MR into `develop`, the project owner can explicitly waive independent approval for that MR. Record the MR number, exact source SHA and owner decision in the review evidence. General permission to merge still follows the default review rule. An exception covers the stated MR and SHA only. Complete the full CircleCI check before merging and check protected CI on the merged revision.
