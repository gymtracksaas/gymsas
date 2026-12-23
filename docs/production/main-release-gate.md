# Main release gate

Which CI results allow a release, and how to read them. The [automated release](rollout.md#automated-release) owns the order of work, and [standing authorization](../../AGENTS.md#standing-authorization) owns the approval. One-time settings are in [production setup](../ci-cd.md#one-time-production-setup).

## 1. Policy and the GitHub rule

**Policy: `release-gate` must pass for the exact candidate, whatever GitHub accepts.** GitHub matches a required check by name only. The `main` rule may still name `validation-gate`, as it did for v1.8.0. The last push to `develop` reports that same name on the same commit without any browser test, so the pull request can look ready while its full run is still going.

Read the current rule before each release and report a mismatch to the owner. Do not change it as part of the release.

```bash
gh api repos/gymtracksaas/gymsas/rules/branches/main --jq '.[] | select(.type == "required_status_checks" or .type == "pull_request") | .parameters | {checks: [.required_status_checks[]?.context], reviews: .required_approving_review_count}'
```

A required review stays required. An owner exception covers only the pull request it names, only when GitHub permits it, and is recorded there as an exception, not as a human review.

## 2. Exact PR CI

| Look at | Expected |
|---|---|
| Workflow and event | `GymTrack release`, `pull_request` |
| Commit | The run lists the `develop` head. The `candidate` job names the tested merge, that head and the `main` SHA it replaces. All must still be current |
| `validation` | App, delivery and both database jobs pass. `policies` rehearses the upgrade from the migrations on `main` |
| `browser-tests` | Build, four shards and `receipts` pass. `receipts` proves that every selected test passed exactly once |
| `previous-app` | Four jobs pass: the app at the `main` SHA being replaced works on the new schema. That is the live app only if production serves that SHA |
| `release-gate` | Passes. It fails when any job above failed, was cancelled or was skipped |
| `production` | Skipped. This is the only job that may be skipped |

Runs on `develop`, the daily browser run and preview builds cannot certify a release. A new commit on `develop` or `main` needs a new run.

### Compare with the live version

The migration table and `previous-app` compare the candidate with `main`. They describe production only when both domains serve that `main` SHA and the ledger ends at its last migration. **If that is not so, or you could not read it, do not merge yet.** Telling the owner is not proof.

1. **Read the facts:** the revision each domain serves ([commands](rollout.md#read-only-commands)), and the ledger and schema against the candidate manifest ([readiness check](rollout.md#readiness-check)).
2. **Recover first?** If the last merge into `main` never finished its release, prefer to [finish it](rollout.md#resume-an-interrupted-release), with authority for that SHA. The comparison is then correct again.
3. **Otherwise prove both parts.** Every migration missing from the live ledger is listed on the pull request and reviewed, including those already on `main`. The app that serves users now works with all of them: repeat the steps of [previous-app.yml](../../.github/workflows/previous-app.yml) with that revision as `previous`, on a disposable database, and link the result. No workflow does this for you today.
4. **If a proof is missing, name it as the blocker,** for example: "compatibility of live revision `<sha>` with migration `<version>` is not proven".

**Without production credentials** you have not checked readiness, so do not report it as passed. Public run logs show what a release deployed, not what serves now. Ask someone with access to read the served revision and the ledger before the merge. Afterwards, `check` tests the project settings, live health, schema against ledger, risky SQL reviews, runtime role and clock again, and it stops before any change. It never compares the served revision with the one that `previous-app` tested, so that comparison must happen before the merge.

### Attempts and skips

- The gate counts on attempt 1. If a job needed a rerun, read the first failure, record its cause on the pull request and ask the owner before you continue.
- A rerun of the `production` job after a stopped release is different and follows the [resume table](rollout.md#resume-an-interrupted-release).
- `delivery-validation` skips the tests that need PostgreSQL. They must pass, with none skipped, in `database-validation (policies)`. Look into any other skipped test.
- The *Proof* entry in the checks list comes from an external app, not from this gate.

## 3. Merged-main CI

The merge starts a new `GymTrack release` run with event `push` and the merge SHA. It repeats every job above on that SHA, and `production` waits for its `release-gate`. Check that:

- the merge has two parents, the previous `main` and the tested `develop` SHA, and the same files as that `develop` SHA;
- `release-gate` passed in this run;
- `production` ran. A skipped `production` job is not a deployment ([why it can be skipped](rollout.md#resume-an-interrupted-release)).

Only one `production` job runs at a time, and a running one is never cancelled. `check` stops a run when `main` has moved on.

## 4. Protected tags and release evidence

Each release has one immutable `prod-v*` tag on the merged `main` SHA. A tag starts neither validation nor deployment. The automated release creates it last, so a tag on an automated release means that the live checks passed. The proof that a release is complete is the [completion checklist](rollout.md#completion-checklist), and the evidence stays in the [GitHub Release](release-record.md).

## 5. Rollback (GitHub Actions, Vercel, Supabase)

The [automated release](rollout.md#automated-release) does not move a domain back. When it fails after a domain moved, its summary names both previous builds. Neither path reverses applied SQL.

1. **Stop automated rollout:** If a new merge or rerun could start while you investigate, set repository variable `PRODUCTION_ENABLED` to `false`. It does not stop a running job. Read the job summary and the live alias/deployment state before retrying.
2. **Contain Vercel traffic:** Record the deployment IDs serving `www.gymtrack.space` and `api.gymtrack.space`. Promote or instant-rollback each project only to a deployment that previously served production and remains compatible with the **current** PROD schema, config SHA, and credentials. Roll back API and web as a coordinated pair when possible ([vercel-controls](vercel-controls.md)).
3. **Verify database reality:** Run the read-only [readiness check](rollout.md#readiness-check): it compares the live ledger and schema with the manifest and checks the runtime role. `pnpm db:plan:prod` works only once a tag exists on the live `main` SHA. Do not replay migrations blindly or downgrade SQL in place; forward-fix schema issues through a reviewed migration on `develop` when rollback cannot restore service safely ([database-release](database-release.md)).
4. **Record evidence:** Update the GitHub Release on the affected `prod-v*` tag with rollback deployment IDs, smoke results, SQL head, containment actions, and the operator authorization note. Retries must target the same validated `main` SHA or a newly reviewed candidate with fresh CI — never a stale checkout.
