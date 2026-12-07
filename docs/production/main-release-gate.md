# Main release gate

Use the [production rollout runbook](rollout.md) for execution and the
[standing authorization](../../AGENTS.md#standing-authorization) for approval.
GitLab native execution is disabled. Keep **Pipelines must succeed** enabled and
skipped pipelines disallowed.

## 1. Preconditions

- Resolve the reviewed candidate from `develop` and record its exact SHA. Record
  independent review or explicit owner sign-off for that SHA before merging.
  Repeat validation and obtain sign-off again when the candidate changes.
- Confirm protected branch and tag rules, and verify Vercel automatic domain
  assignment and competing deploy hooks are disabled.

## 2. Exact MR CI

Run the [full GitHub Actions + Blacksmith profile](../ci-cd.md#full-github-validation)
from the clean, pushed `develop` candidate. Verify the pinned workflow revision,
first attempt, exact source SHA, unskipped jobs and browser receipts. Protected
`develop` dispatch defaults to `report_status=false`, so record the GitHub run
directly. A preview or earlier revision cannot certify the candidate.

## 3. Merged-main CI

The `main`-only GitLab push webhook starts CircleCI
[`protected-branch-validation`](../../.circleci/config.yml). Verify its exact
merged SHA, pipeline and GitLab status, and success for `web-validation`,
`api-unit-validation`, `api-e2e-validation`, `delivery-validation`,
`database-validation`, all four `member-browser-validation` shards and
`validation-gate`. Record the job URLs and browser receipts.

After the gate passes, CircleCI runs `prod-tag-and-sql`, `prod-stage-and-smoke`,
and `prod-promote-and-record` with the production context. A standalone GitHub
dispatch on `main` provides diagnostic evidence only. Follow the rollout runbook
for authorized manual recovery after the automated jobs have stopped.

## 4. Protected tags and release evidence

Use one immutable `prod-v*` tag for the validated SHA. Tag events start neither
validation nor deployment. Confirm the protected tag rule and record the tag-to-SHA
mapping, candidate review, GitHub run, CircleCI pipeline and browser receipts.
Record PROD ledger and runtime checks, staged and live smoke, and deployment IDs
in the GitLab Release. Investigate any validation failure before resuming rollout.

Rehearse failure handling with disposable candidates. Verify a failing feature
candidate stays blocked and a failed protected validation gate prevents the
rollout jobs from running. Preserve real status and review evidence.
