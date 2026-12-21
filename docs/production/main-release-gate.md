# Main release gate

Use the [production rollout runbook](rollout.md) for execution and the
[standing authorization](../../AGENTS.md#standing-authorization) for approval.
Require validation-gate and review on main. Keep production disabled until all release prerequisites are verified.

## 1. Preconditions

- Resolve the reviewed candidate from `develop` and record its exact SHA. Record
  independent review or explicit owner sign-off for that SHA before merging.
  Repeat validation and obtain sign-off again when the candidate changes.
- Confirm protected branch and tag rules, and verify Vercel automatic domain
  assignment and competing deploy hooks are disabled.

## 2. Exact MR CI

Run the [full GitHub Actions validation profile](../ci-cd.md#full-github-validation)
from the clean, pushed `develop` candidate. Verify the first attempt, exact
source SHA, unskipped jobs and browser receipts. Record the run URL and merge commit. A preview or earlier revision cannot certify the candidate.

## 3. Merged-main CI

Check the push run against the merged SHA. Confirm all validation jobs and browser shards passed. Verify the production job separately. A skipped job is not deployment evidence.

## 4. Protected tags and release evidence

Use one immutable `prod-v*` tag for the validated SHA. Tag events start neither
validation nor deployment. Confirm the protected tag rule and record the tag-to-SHA
mapping, candidate review, GitHub run, GitHub Actions pipeline and browser receipts.
Record PROD ledger and runtime checks, staged and live smoke, and deployment IDs
in the GitHub Release. Investigate any validation failure before resuming rollout.

Rehearse failure handling with disposable candidates. Verify a failing feature
candidate stays blocked and a failed protected validation gate prevents the
rollout jobs from running. Preserve real status and review evidence.
