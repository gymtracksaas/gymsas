# Main release gate

Use the [production rollout runbook](rollout.md) for execution and the
[standing authorization](../../AGENTS.md#standing-authorization) for approval.
Require [release-gate](../ci-cd.md#required-checks) and review on main. Keep production disabled until all release prerequisites are verified.

## 1. Preconditions

- Resolve the reviewed candidate from `develop` and record its exact SHA. Record
  independent review or explicit owner sign-off for that SHA before merging.
  Repeat validation and obtain sign-off again when the candidate changes.
- Confirm protected branch and tag rules, and verify Vercel automatic domain
  assignment and competing deploy hooks are disabled.

## 2. Exact PR CI

Run the [full GitHub Actions validation profile](../ci-cd.md#full-github-validation)
on the `develop` to `main` pull request. Runs on `develop` skip the browser tests and the previous-app
check, so they cannot certify a release. Verify the first attempt, exact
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

## 5. Rollback (GitHub Actions, Vercel, Supabase)

The [automated release](rollout.md#automated-release) restores the previous deployments itself when a step fails after a domain moved. Use this procedure when it reports that the restore failed, or for a problem found later. Neither path reverses applied SQL.

1. **Stop automated rollout:** Keep repository variable `PRODUCTION_ENABLED` unset or `false` so the GitHub Actions `production` job cannot start while operators investigate. Read the job summary and the live alias/deployment state before retrying.
2. **Contain Vercel traffic:** Record the deployment IDs serving `www.gymtrack.space` and `api.gymtrack.space`. Promote or instant-rollback each project only to a deployment that previously served production and remains compatible with the **current** PROD schema, config SHA, and credentials. Roll back API and web as a coordinated pair when possible ([vercel-controls](vercel-controls.md)).
3. **Verify database reality:** Read the live PROD migration ledger and run read-only `pnpm db:plan:prod` / `verify-api-runtime.mjs` against the catalog version at ledger head. Do not replay migrations blindly or downgrade SQL in place; forward-fix schema issues through a reviewed migration on `develop` when rollback cannot restore service safely ([database-release](database-release.md)).
4. **Record evidence:** Update the GitHub Release on the affected `prod-v*` tag with rollback deployment IDs, smoke results, SQL head, containment actions, and the operator authorization note. Retries must target the same validated `main` SHA or a newly reviewed candidate with fresh CI — never a stale checkout.
