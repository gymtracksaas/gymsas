# Main release gate

Operator procedure and evidence requirements for releasing a reviewed `develop` revision to `main`, the reviewed production release branch. Start with the [production rollout runbook](rollout.md) for the end-to-end execution sequence.

Native GitLab execution is disabled and **Pipelines must succeed** stays enabled with skipped pipelines disallowed. GitHub Actions and Blacksmith provide the required validation. CircleCI triggers remain paused. Production steps are owner-controlled by default and subject to the [production release authority](../../AGENTS.md#standing-authorization). See [CI/CD architecture](../ci-cd.md), [Git/CI shipping](../ci-cd.md), [cutover and service checks](../ci-cd.md) and [delivery](../delivery.md).

## 1. Preconditions

- The candidate is a reviewed `develop` head. Independent review of that exact SHA is recorded, or when working solo the owner's explicit rollout authorization in the conversation serves as release sign-off; a later push requires fresh CI and renewed sign-off.
- Record the candidate SHA from `git rev-parse <ref>`; never rely on a pasted or assumed SHA. No old, preview or prior-revision evidence certifies a new revision.
- Keep **Pipelines must succeed** enabled and skipped pipelines disallowed. Never disable a merge check to work around missing CI.

## 2. Exact MR CI

Use [full GitHub validation](../ci-cd.md#full-github-validation) for the exact MR source SHA. A feature MR may skip jobs only when the trusted diff plan permits it. A release MR from `develop` requires the full unskipped profile.

- Run `pnpm ci:run` from the clean, pushed source revision. Verify the approved CI workflow revision, first attempt, source SHA, expected jobs and browser receipts.
- For feature MRs targeting `develop`, confirm the selected current-head GitLab pipeline contains the successful `Blacksmith / Gymtrack validation` status for the same GitHub run. For protected `develop` and `main` runs, `pnpm ci:run` defaults `report_status=false` (keeping `GITLAB_STATUS_TOKEN` at least-privilege `Developer` role); verify the exact GitHub Actions run URL, pinned `workflowSha`, attempt 1, and zero skipped jobs. Unrelated or stale green statuses (including Vercel-only statuses) do not satisfy the gate.
- Record independent review or the applicable owner sign-off for the same source SHA.

## 3. Merged-main CI

- Run `pnpm ci:run` from the exact merged `main` revision and wait for the full unskipped profile.
- Verify the approved workflow revision, exact source SHA, complete job set, browser receipts and GitLab status association. Release only that validated `main` SHA.

## 4. Protected tags without triggers

- A release tag is an immutable anchor naming the exact merged-main SHA. Create it only after section 3 passes for that SHA. Do not move or reuse a tag; record `tag -> SHA` in the release evidence.
- Creating a tag does not dispatch GitHub validation. Use the recorded full workflow result for its exact `main` SHA as gate evidence.
- Protect the tag/ref so only authorized operators can create it. Before creating a tag, verify the live Vercel projects and any external integrations have no production deploy, promotion, or alias automation on tag creation. Record provider deployment, alias moves, and hosted smoke separately.

## 5. Failure rehearsal

Certify enforcement with disposable candidates, never on the release ref:

1. A deliberately broken feature revision stays blocked before dispatch and after failed validation.
2. A candidate whose exact `main` SHA lacks complete full GitHub validation evidence is not releasable and is not tagged.
3. Restore or remove disposable artifacts. Never forge statuses or weaken checks; a historical rehearsal does not certify a new revision.

## 6. Evidence record

Attach to the release record: candidate SHA and ref; MR head pipeline and Blacksmith status association; approved workflow revision, run ID and attempt; validation job URLs and browser receipts; merged-main SHA with its protected workflow result and SHAs from jobs that check out code; tag name mapped to SHA with protection confirmed and no trigger; independent reviewer identity and date; rehearsal result. Owner-recorded provider deployment SHA and hosted smoke are listed separately and are not claimed by CI or local checks.

## Gate status and gaps

The release owner enforces these steps manually:

- Nothing in CI prevents creating or using a protected release tag before `main` CI passes: tag creation is a manual, protected-ref operator action and the gate is documented, not automated.
- The authorized release operator performs provider deployment, alias movement and hosted acceptance manually. CI adds no deploy/publish job and no tag-triggered validation.
- Confirm the live GitLab approval rules and record independent review of the exact SHA even if GitLab cannot enforce it.
