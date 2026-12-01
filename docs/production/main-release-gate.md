# Main release gate

Operator procedure and evidence requirements for releasing a reviewed `develop` revision to `main`, the reviewed production release branch. Start with the [production rollout runbook](rollout.md) for the end-to-end execution sequence.

CircleCI owns the application repository's required GitLab pipeline status (`develop` uses the CircleCI + GitHub Actions/Blacksmith split; `main` runs `protected-branch-validation` on CircleCI); native GitLab execution is disabled and **Pipelines must succeed** stays enabled with skipped pipelines disallowed. Production steps are owner-controlled by default and subject to the [production release authority](../../AGENTS.md#standing-authorization). See [CI/CD architecture](../ci-cd.md), [Git/CI shipping](../agents/git-ci-shipping.md), [cutover and service checks](../agents/circleci-cutover.md) and [delivery](../simple-delivery.md).

## 1. Preconditions

- The candidate is a reviewed `develop` head. Independent review of that exact SHA is recorded, or when working solo the owner's explicit rollout authorization in the conversation serves as release sign-off; a later push requires fresh CI and renewed sign-off.
- Record the candidate SHA from `git rev-parse <ref>`; never rely on a pasted or assumed SHA. No old, preview or prior-revision evidence certifies a new revision.
- Keep **Pipelines must succeed** enabled and skipped pipelines disallowed. Never disable a merge check to work around missing CI.

## 2. Exact MR CI

The expected workflow depends on the source branch:

| MR | Workflow for the current source SHA | Required jobs |
| --- | --- | --- |
| Feature branch → `develop` | `pilot-validation` | Six CircleCI validation jobs, `candidate-catalog`, and `validation-gate` (8 jobs) |
| `develop` → `main` | `develop-shared-validation` | `github-shared-validation` (verified GitHub Actions/Blacksmith run & receipts for the exact SHA), `api-e2e-validation`, `delivery-validation`, and `validation-gate` (4 CircleCI jobs) |

For either MR:

- Verify the current MR source SHA and the CircleCI workflow/config revision. Every required job must appear exactly once, finish successfully, and belong to the same pipeline and project. For `pilot-validation` (and merged `main`'s `protected-branch-validation`), the six validation jobs are `web-validation`, `api-unit-validation`, `api-e2e-validation`, `delivery-validation`, `database-validation`, and `member-browser-validation`. For `develop-shared-validation`, also verify the linked GitHub Actions run, matrix jobs, and browser receipts referenced by `github-shared-validation`.
- For each job that checks out code, verify that its checkout SHA equals `CIRCLE_SHA1` for the candidate. Require terminal success from `validation-gate`, which has no checkout and depends on the six validation jobs. Verify the required jobs individually.
- The CircleCI external status must belong to that MR's selected current-head pipeline and ref. A Vercel-only or otherwise unrelated green status is not validation.
- Missing, failed, canceled, skipped, pending, stale or incorrectly associated CircleCI evidence blocks the merge decision even if the UI appears green. MR validation certifies the source revision, not the merge result.

## 3. Merged-main CI

- After the merge to `main`, the push to `main` selects `protected-branch-validation` for the **merged main SHA**. Wait for it to finish; do not release from pre-merge evidence.
- Verify that the six validation jobs and the no-op `validation-gate` each appear exactly once and finish successfully in the same pipeline and project. Verify that each code checkout matches the merged main SHA and that the jobs using caches use protected cache scope. `candidate-catalog` must be **absent** from this workflow.
- This is post-merge evidence for the integrated revision. Release only the exact `main` SHA whose protected workflow passed; a successful source-MR pipeline does not substitute for it.

## 4. Protected tags without triggers

- A release tag is an immutable anchor naming the exact merged-main SHA. Create it only after section 3 passes for that SHA. Do not move or reuse a tag; record `tag -> SHA` in the release evidence.
- CircleCI selects a workflow only on a `push` event with an empty `pipeline.git.tag`. A `tag_push`, or a `push` carrying a tag, selects **no** workflow (see the event matrix in `scripts/tests/ci-config.test.mjs`). A tag therefore triggers no validation and is never CI evidence: do not treat "tag pushed" or a provider build on a tag as gate proof.
- Protect the tag/ref so only authorized operators can create it. Before creating a tag, verify the live Vercel projects and any external integrations have no production deploy, promotion, or alias automation on tag creation. Record provider deployment, alias moves, and hosted smoke separately.

## 5. Failure rehearsal

Certify enforcement with disposable candidates, never on the release ref:

1. A deliberately broken feature push produces incomplete or failed `pilot-validation` evidence and is merge-negative even if the gate or another status appears green.
2. A candidate whose exact `main` SHA lacks complete `protected-branch-validation` evidence is not releasable and is not tagged.
3. Restore or remove disposable artifacts. Never forge statuses or weaken checks; a historical rehearsal does not certify a new revision.

## 6. Evidence record

Attach to the release record: candidate SHA and ref; MR head pipeline/ref with CircleCI status association; workflow/config revision and every validation job URL; the exact job set, each once and terminal-success, from one pipeline/project; merged-main SHA with its protected workflow result and SHAs from jobs that check out code; tag name mapped to SHA with protection confirmed and no trigger; independent reviewer identity and date; rehearsal result. Owner-recorded provider deployment SHA and hosted smoke are listed separately and are not claimed by CI or local checks.

## Gate status and gaps

The release owner enforces these steps manually:

- Nothing in CI prevents creating or using a protected release tag before `main` CI passes: tag creation is a manual, protected-ref operator action and the gate is documented, not automated.
- The authorized release operator performs provider deployment, alias movement and hosted acceptance manually. CI adds no deploy/publish job and no tag-triggered validation.
- Confirm the live GitLab approval rules and record independent review of the exact SHA even if GitLab cannot enforce it.
