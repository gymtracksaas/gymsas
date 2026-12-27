# Production rollout runbook

How a reviewed Gymtrack revision reaches production: `www.gymtrack.space`, `api.gymtrack.space` and the single PROD Supabase project.

| Path | Use it when | Who deploys |
|---|---|---|
| [Automated release](#automated-release) | Always, unless the owner asks for the other one | GitHub Actions, after a merge into `main` |
| [Emergency recovery and manual release](emergency-recovery.md) | The owner asks for a manual release by name, or authorizes one SQL step by hand | An authorized operator |

Never run a manual step while an automated release is running or unfinished. The one exception is a [separately authorized SQL step](emergency-recovery.md#apply-waiting-sql-to-a-live-build) for a stopped release. The manual path tags before it deploys. The automated path tags last.

## Automated release

**A merge into `main` can deploy production on its own.** It does so when `release-gate` passes and `PRODUCTION_ENABLED` is `true`. Obtain owner authorization before merging. There is no second approval after the merge. You verify, merge, follow the run and prove the result. The `production` job builds, migrates, promotes, checks and tags.

### Start or resume here

**What does the request allow?**

| Request | You may | You may not |
|---|---|---|
| Assess, or resume without current authority | Read, and report what you could not verify | Write anything remote: pull request, comment, label, rerun, setting or record |
| Prepare | Assemble the candidate and the pull request text. Open or change a draft only if the request includes it, because an open one runs the full CI | Turn on production, merge or deploy |
| Ship or resume, with the owner's explicit OK for this work or its release pull request ([rules](../../AGENTS.md#standing-authorization)) | Every step below for that target, reruns, comments and the release record included, without asking again | Move on to a newer SHA without checking that the OK still covers it, or bypass a CI gate |

**Where is it?** Read the state with the [read-only commands](#read-only-commands): `main`, the runs of the target and their attempts, what each domain serves, the ledger, the tag and the GitHub Release. Do this even when the newest tag already points to `main`. If the target is merged, tagged or already serving, go to [resume](#resume-an-interrupted-release). For a new release:

1. **Prepare the candidate.** Use the open [release pull request](../ci-cd.md#release-pull-request) and the handover comments on it. Take the version from the [repository helper](#read-only-commands) and compare it with the title. A title is neither a version check nor an authorization. List the [steps outside the job](#steps-outside-the-job).
2. **Check production.** Run the [readiness check](#readiness-check) from the candidate, and confirm that both domains serve the `main` SHA that the candidate replaces. If the ledger, the waiting migrations or the served revision differ from the pull request, or you cannot read them, the merge pauses: [compare with the live version](main-release-gate.md#compare-with-the-live-version).
3. **Prove the candidate.** `GymTrack release` must pass for this exact head and base, `release-gate` included ([what counts](main-release-gate.md#2-exact-pr-ci)). A green `validation-gate` alone proves nothing here.
4. **Merge, with authority.** If you must ask, ask once, when the gate is green: name the pull request, the SHA, the waiting migrations, the steps outside the job, and the [limits](#what-each-step-does). The owner's explicit OK to handle this work is authority. A scheduled message or an OK for other work or an earlier release is not. Fetch again. If `develop` or `main` moved, start over and confirm that the authority covers the new SHA. With that OK, add `--admin` when only the approval is missing ([rules](../ci-cd.md#record-review-or-an-owner-exception)). Note both live build IDs, mark a draft as ready and confirm that `PRODUCTION_ENABLED` is `true`, or turn it on now. Use a merge commit: a squash or rebase fails after the merge.
   `gh pr merge <pr> --repo gymtracksaas/gymsas --merge --match-head-commit <tested-sha>`
5. **Follow the `main` run** to its end: the full gate again, then `check` → `stage` → `migrate` → `promote` (API, then web) → `test-live` → `publish`. Merge nothing else into `main` meanwhile. If it stops, go to [resume](#resume-an-interrupted-release).
6. **Prove it is live** with the [completion checklist](#completion-checklist). A closed pull request or a green run is not enough.

### Steps outside the job

The job applies SQL and moves both apps in one run. It creates no storage bucket and changes no hosted Auth setting, and no check reads them. Compare the waiting migrations with this table before the merge:

| If the release contains | Do this | When |
|---|---|---|
| `20261225100557_profile_photos.sql` | Create the private photo bucket with [profile photo storage](../database-migrations.md#profile-photo-storage), steps 2 and 3. Until then photo writes answer 503 and nothing else is affected | After `migrate` passed, so once the release is live |
| `20261227133956_session_deadline_recovery.sql` | Enable the Auth hook with the [session-expiry order](../database-migrations.md#session-expiry-migration-and-hook), step 3. Until then the API still enforces both limits, but refresh keeps issuing tokens that it refuses | Last, once both apps are live. Never before the migrations: Auth would refuse every token |

Each step changes a provider, so the owner must authorize it by name for PROD. Authority for the merge does not include it. Record each step in the release record as done with its proof, or as open.

### Resume an interrupted release

Find the row that matches the live state, not the step that printed the error. The actions need authority for that SHA. Without it, report the row and the next action.

| What you see | Do this | Never |
|---|---|---|
| Pull request open, `release-gate` missing or running | Wait for the run of the exact head | Merge on a green `validation-gate` |
| Merged, `main` run queued or running | Follow that run | Start a second run, merge again or deploy by hand |
| Merged, `release-gate` failed, so `production` was skipped | Production did not start. A code problem goes through `develop` and a new release pull request. A rerun after a proven runner fault needs the [owner's decision](main-release-gate.md#attempts-and-skips) | Skip the gate or push to `main` |
| Merged, gate passed, `production` skipped | Find the reason first. The job needs all of these: repository `gymtracksaas/gymsas`, event `push`, branch `main`, an actor other than `dependabot[bot]`, and the switch on. Only if the switch was the reason, turn it on, [rerun](#before-any-rerun) all jobs and confirm that `production` starts. GitHub does not document whether a rerun reads a changed variable. If it is skipped again, report that | Change a setting before you know the reason, or run `release.mjs` on your machine |
| Merged, no run for the `main` SHA | Check that Actions and the workflow are enabled, then report it to the owner | Push an empty commit to `main` |
| `production` failed before `check` | Nothing changed. Read the log: the `production` environment may refuse the branch, or a setup step failed | Loosen the environment |
| `check` failed | This attempt changed nothing, but an earlier one may have. Find the matching row below, or fix the named problem and [rerun](#before-any-rerun) | Rerun a SHA that is no longer `main` |
| `stage` failed | This attempt moved nothing. Read the build log in Vercel. [Rerun](#before-any-rerun) after a provider problem, or fix the code through `develop` | Run the migrations by hand |
| `migrate` failed or its result is unknown | Do not rerun yet. Compare the live ledger and schema with the manifest and follow [recover safely](database-release.md#5-recover-safely). Rerun only when both agree on one version: the job applies only what is missing | Replay, reverse or mark SQL as applied by guessing |
| `promote` failed, both domains serve the previous builds | Confirm auto-assign is OFF on both projects, then [rerun](#before-any-rerun) | Assume that nothing moved |
| Only one domain moved | [Bring back the previous pair](#bring-back-the-previous-pair), then [rerun](#before-any-rerun). `check` refuses a mixed pair | Promote the second app by hand |
| Both domains serve the new builds, but `promote` or `test-live` failed | Users have the new version. The step may have stopped before it turned auto-assign OFF, and without printing the promoted IDs. Read each domain and both projects separately. If they are healthy, turn auto-assign OFF where it is ON and pass the [already-live check](#already-live-check). Then [rerun](#before-any-rerun): it only checks and publishes. If anything is unhealthy or unclear, follow [failure and containment](#failure-and-containment) | Publish or tag by hand to get past it, or accept a build because its SHA matches |
| Both domains serve this SHA, but a migration is waiting, or the ledger, schema, runtime role or clock is wrong or unread | Report "serving, not fully verified" and pause publication. A rerun cannot apply SQL any more, because `check` skips `migrate` for a live SHA. Follow [failure and containment](#failure-and-containment) and [recover safely](database-release.md#5-recover-safely). Applying SQL by hand needs the owner's explicit authorization for that step, whatever authority the release already has ([procedure](emergency-recovery.md#apply-waiting-sql-to-a-live-build)) | Rerun, publish, replay SQL or deploy again, even if the readiness check is green |
| Both domains live, tag or GitHub Release missing | Pass the [already-live check](#already-live-check), also after a green or expired run. Then publish for this same SHA, with no new version and no deployment: see [publish only](#before-any-rerun) | Move or delete a tag, or deploy again |
| The expected tag points to another commit | Stop. The job treats that number as used and would continue with the next one. Tell the owner that the version would change | Move, delete or reuse the tag |
| Everything matches the checklist | Report LIVE | Repeat any step |

#### Before any rerun

This also applies before you create a record by hand. Confirm that the SHA is still the newest `main`, your authority covers it, no other release run is queued or running, and you know what both domains and the ledger hold now. `check` refuses a SHA that `main` has left. A newer `main` needs its own authority. If both domains already serve the SHA, pass the [already-live check](#already-live-check) first.

- **A failed job:** **Re-run failed jobs** on the same `main` run. It keeps the commit. If the domains have not moved, it stages new builds.
- **Publish only:** when both domains already serve this SHA, a rerun repeats the public checks and creates only what is missing. If the run was green and the record is missing or was deleted, no job has failed: rerun the `production` job on its own, or create the record for the existing tag with `gh release create <tag> --verify-tag`.
- **No rerun possible:** GitHub allows reruns for 30 days and 50 times. With the already-live check passed and the tag on this SHA, create only the record. In any other state, report the blocker to the owner.

Afterwards, [correct the record](release-record.md#automated-release): a retry does not know what earlier attempts did.

##### Already-live check

When both domains already serve the SHA, the job reads no ledger, schema or runtime role, and would tag a release whose database is behind. Prove all of this yourself, after the last change to production. An earlier green check does not count.

1. **Checkout.** Work in a clean checkout of the merged `main` SHA, even if `develop` has moved on: `git worktree add --detach <folder> <merged-sha>`, then `pnpm install --frozen-lockfile --filter gymsas --filter api...` inside it. Another commit has another manifest.
2. **Builds.** With the [live-state command](#read-only-commands), both domains serve the exact [staged builds](#prove-the-live-builds): own project, target `production`, `READY`, the merged SHA. On both projects auto-assign is `false` and there are no deploy hooks. If auto-assign is ON, turn it OFF if your authority covers it, then start this check again.
3. **Database.** Every row of the [readiness check](#readiness-check) is `OK`, its version equals the last one in the manifest of that SHA, and it says `0 migrations waiting`. Print that version from the checkout: `node -p 'Object.keys(require("./supabase/migrations/manifest.json")).sort().at(-1).slice(0, 14)'`. A green result with migrations waiting is a stop here. Confirm the [clock line](#clock-data-checks) too.
4. **Version.** If the tag exists on the remote, it points to the merged SHA. If not, the [version command](#read-only-commands) gives the version that the first attempt printed in `check`. If the job would choose another number, stop and tell the owner.

If SQL is waiting, the schema differs, or any proof is missing or uncertain, do not rerun or publish. Use the matching row of the [resume table](#resume-an-interrupted-release).

##### Prove the live builds

The `promote` line with both IDs appears only when both promotions, both domain checks and both setting updates passed. When a domain moved but the step failed, there is no such line. Then:

- **IDs:** use the `stage` line ("Both builds are ready") of the attempt whose IDs the domains serve now. Every attempt that stages makes new builds from the same SHA, so a matching SHA is not proof. An already-live retry is not proof either: it compares the live IDs with themselves. If the logs leave a doubt, use the deployment history of each project in Vercel.
- **Previous builds:** use the `check` line from before any domain moved, never the baseline of an already-live retry.
- **Record** the attempt and the source for each ID, the step that failed and how you recovered. Do not write that the failed step passed.

If you cannot match both IDs, the completion checklist stays open.

### Completion checklist

| Proof | Expected |
|---|---|
| `main` | Two parents: the previous `main` and the tested `develop` SHA. Same files as that `develop` SHA |
| Run | `GymTrack release`, event `push`, that `main` SHA. `release-gate` passed, and the last attempt of `production` passed |
| Domains | Both serve the build IDs from the `promote` line of the attempt that moved them, which can be earlier than the last one. If that step failed after the move, [prove the builds](#prove-the-live-builds) from the `stage` line instead. Both are ready production builds of the `main` SHA in their own project. Auto-assign is OFF on both projects |
| Database | Ledger at the last version in the manifest of the `main` SHA, 0 waiting, runtime role and clock pass, read after the last change |
| `https://www.gymtrack.space/login` | `200` with a password field |
| `https://www.gymtrack.space/dashboard/members`, signed out | `307` to `/login` |
| `https://api.gymtrack.space/health` | `200`, `{"status":"ok"}` |
| `https://api.gymtrack.space/health/database` | `200`, `"status":"ok"` |
| `https://api.gymtrack.space/v1/me/context`, no login | `401` |
| Hosted Node.js | [Versions in the start-up logs](#clock-data-checks) |
| Tag | The remote `prod-v*` tag points to the `main` SHA |
| Steps outside the job | Each [one that applies](#steps-outside-the-job) is done and proven, or recorded as open with its effect |
| Record | The GitHub Release is published, [correct](release-record.md#automated-release) and linked from the pull request |

**Serving is not the same as complete.** If the domains serve the new version but a row is open, say "serving, not fully verified" and name the row. Report LIVE only when every row is proven. If only a recorded step outside the job is open, say "live, `<step>` pending". These checks do not sign in, record a payment or send an email: say so, and ask the owner to try the areas the release changed.

### Read-only commands

```bash
R=gymtracksaas/gymsas
git fetch origin --tags
gh pr list --repo $R --base main --head develop --json number,title,isDraft,headRefOid,baseRefOid,reviewDecision
gh run list --repo $R --workflow release.yml --event pull_request --branch develop --limit 3 --json databaseId,attempt,headSha,status,conclusion
gh run list --repo $R --workflow release.yml --event push --branch main --limit 3 --json databaseId,attempt,headSha,status,conclusion
gh run view <run> --repo $R --json attempt,event,headSha,jobs --jq '.event, .headSha, .attempt, (.jobs[] | "\(.name): \(.status) \(.conclusion)")'
gh variable get PRODUCTION_ENABLED --repo $R
gh api repos/$R/environments/production/deployment-branch-policies --jq '.branch_policies[].name'
git show -s --format='%H parents %P' origin/main
git diff --stat <tested-develop-sha> origin/main
git ls-remote origin 'refs/tags/prod-v*'
gh release view <tag> --repo $R
```

A pull request run lists the `develop` SHA and event `pull_request`. The production run lists the merge SHA and event `push`. The `git diff` prints nothing when the files match. An annotated tag from a manual release shows its commit on the line ending in `^{}`.

**Version.** A release keeps the tag that already points to its SHA. Only a new SHA gets the next number. The first command shows a tag on `main`. If it prints nothing, the second gives the version that the job will use:

```bash
git tag --list 'prod-v*' --points-at origin/main
git tag --list 'prod-v*' | node --input-type=module -e '
import { readFileSync } from "node:fs";
import { computeNextProdTag } from "./scripts/delivery/prod-rollout.mjs";
const tags = readFileSync(0, "utf8").split("\n").filter(Boolean).map((name) => ({ name }));
console.log(computeNextProdTag(tags, process.argv[1]).tag);' "$(git rev-parse origin/develop)"
```

**What a run did.** Read every attempt, because a retry prints only its own work:
`gh run view <run> --repo $R --attempt <n> --log | grep -E "prod-v[0-9.]+ (can start|is already live|is tagged)|Both (builds|domains)|migrations applied|domain may have moved"`

**What is live now.** In Vercel, open each project: **Deployments** → **Current** for the build and its commit, **Settings** for automatic production domains. Or run this from the repository root with the [readiness](#readiness-check) env file. It reads each value on its own, so it also works in a state that `check` refuses:

```bash
node --env-file="$READINESS_ENV_FILE" --input-type=module -e '
import { resolveVercelDeployment } from "./scripts/delivery/prod-rollout.mjs";
const { VERCEL_TOKEN, VERCEL_ORG_ID, VERCEL_WEB_PROJECT_ID, VERCEL_API_PROJECT_ID } = process.env;
const show = async (name, read) => console.log(name, await read().catch((error) => `NOT READ: ${error.message}`));
const get = async (path) => {
  const response = await fetch(`https://api.vercel.com${path}?teamId=${VERCEL_ORG_ID}`, { headers: { Authorization: `Bearer ${VERCEL_TOKEN}` } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
};
for (const [domain, project] of [["www.gymtrack.space", VERCEL_WEB_PROJECT_ID], ["api.gymtrack.space", VERCEL_API_PROJECT_ID]]) {
  await show(domain, async () => {
    const { deploymentId, projectId } = await get(`/v4/aliases/${domain}`);
    return { ...await resolveVercelDeployment({ id: deploymentId }), ownProject: Boolean(project) && projectId === project };
  });
  await show(`${domain} project`, async () => {
    const { autoAssignCustomDomains, link } = await get(`/v9/projects/${project}`);
    return { autoAssignCustomDomains, deployHooks: link?.deployHooks?.length ?? 0 };
  });
}'
```

### Hand over an unfinished release

With authority for the release, leave this as a comment on its pull request. Otherwise put it in your reply. The description is generated between the `release` markers, so text inside them is lost. Write `unknown` instead of guessing, and never include credentials.

```text
Authorized by / scope (review exception, if any):
develop SHA / base main SHA / merged main SHA:
Pull request run and attempt / main run and every attempt:
Last confirmed step:
Ledger version / waiting migrations:
Previous builds (web, API) / serving now (web, API) / auto-assign (web, API):
Live checks / tag / GitHub Release:
Not verified:
Next safe action:
```

### What each step does

The [release workflow](../../.github/workflows/release.yml) runs [release.mjs](../../scripts/delivery/release.mjs). Each row is a visible step, and a failed step stops every step after it, so nothing is tagged before the live checks pass.

| Step | What it does | If it fails |
|---|---|---|
| `check` | Main has not moved, then every [readiness check](#readiness-check). Prints the build IDs that are live now. When both already serve this SHA, it skips readiness and every step up to `test-live` | This attempt changed nothing |
| `stage` | Builds API and web as production builds without a domain | Domains and database are as before this attempt |
| `migrate` | Applies [reviewed SQL](database-release.md#review-risky-sql), checks the runtime role and clock, then checks that the version users still have answers | Users keep the previous version. SQL stays |
| `promote` | For the API, then the web: promotes, waits until the domain serves the build, then turns auto-assign OFF | None, one or both domains may have moved, and auto-assign may be ON |
| `test-live` | The public checks of the [completion checklist](#completion-checklist), by status code. Both domains must serve the new builds | Both domains moved |
| `publish` | Creates the `prod-v*` tag, then the GitHub Release | The release is live. The tag may exist without its record |

- **Limits:** the job takes no database backup, does not sign in, cannot roll back by itself and sends no alert. The owner accepted this for v1.8.0, while GymTrack had no customers. It is not a standing approval. Name these limits when you ask for authorization, and stop for the owner's decision once production holds real customer data. An earlier backup implementation is in the history of `develop` (#696).
- **SQL is never reversed.** The previous version must work with the new schema. `previous-app` proves that before the merge, for the `main` SHA being replaced.
- **Public logs:** the repository is public. Steps print fixed messages without command output. Vercel build logs stay in Vercel.
- Vercel can turn auto-assign back ON when it promotes. Each promotion turns it OFF again, but only after the domain check passed.

### Bring back the previous pair

This changes production and needs authority for this release. First establish the pair:

- **Which builds:** take the IDs from the `check` step of the first attempt, before any domain moved, or from the previous GitHub Release. A later attempt can list the new builds as its baseline.
- **Do they still work:** both must be ready, come from one commit that served production, and work with the current schema. `previous-app` proves the schema part only when that commit is the `main` SHA that this release replaced. Without that proof, keep writes contained and ask the owner.

**Undo hosted settings first.** If this release's Auth hook is ON, turn it OFF before either app goes back, with the owner's authority for that change ([session-expiry rollback](../database-migrations.md#session-expiry-migration-and-hook)). The previous API cannot renew the activity that the hook enforces.

Then, in Vercel, open each project, then **Deployments**, find that ID and select **Promote** (or run `vercel promote <id>` for each project). Web first, then API. In a project where the Promote action is missing, use [Instant Rollback](https://vercel.com/docs/instant-rollback). Then:

1. Check that both domains serve the two previous IDs. Turn auto-assign OFF on both projects if it is ON.
2. Check `/login`, `/health` and `/health/database`.
3. Leave the database as it is.

### Readiness check

[release-readiness.mjs](../../scripts/delivery/release-readiness.mjs) lists every problem at once and only reads. The job runs it inside `check`, after it has confirmed that `main` has not moved, the version and the live pair. If both domains already serve the SHA, the job does not run it.

Green does not mean that nothing is waiting. Before a merge, reviewed migrations are expected to wait. Once the release is live, there must be none ([already-live check](#already-live-check)).

| Check | Passes when |
|---|---|
| Vercel projects | Auto-assign is OFF, no deploy hook exists, the live web and API come from one commit |
| Vercel settings | Every required variable name, email included, exists for production. Values are never read |
| Live app | The same checks as `test-live` pass on the current version |
| Database and migrations | TLS is verified, the schema matches its reviewed version, waiting migrations are known and all risky SQL is reviewed |
| API database role and clock | The API connects with its limited role, and the database uses current Morocco time |

To run it by hand, put the same names as the [GitHub secrets](../ci-cd.md#github-production-environment-secrets) in a private env file. `VERCEL_ORG_ID` is the team ID from the Vercel team settings, and an app env file may not hold it. Install the packages of this checkout first:

```bash
pnpm install --frozen-lockfile --filter gymsas --filter api...
node --env-file="$READINESS_ENV_FILE" scripts/delivery/release-readiness.mjs
```

## Hard gates and operating policy

| Gate | Rule |
|---|---|
| Exact candidate and CI | **Hard gate, both paths.** The `develop` → `main` pull request passes the full `GymTrack release` workflow for its exact head, and the merged `main` SHA passes it again, both through `release-gate` |
| Immutable `prod-v*` tag | **Hard gate, both paths.** One protected tag on the exact merged `main` SHA. Never move or reuse a tag. The automated release creates it after the live checks, a manual release before it deploys |
| Vercel auto-assign OFF | **Hard gate before merge, both paths.** On both the web and API projects |
| Target, creator and checksums | **Hard gate, both paths.** Verified PROD Supabase target, creator contract, live baseline match and registered SQL checksums before any database write |
| Runtime privilege contract | **Hard gate, both paths.** `verify-api-runtime.mjs --catalog-version=<boundary>` passes after the SQL |
| Staged web → staged API | **Hard gate, manual only.** Prove that the staged web build talks to the staged API build. The automated release checks both build IDs and their commit instead |
| Live checks | **Hard gate for completion, both paths.** Both served deployment IDs plus the public health and access checks. A manual release also runs one signed-in synthetic member journey |
| Release sign-off | **Operating policy.** The owner's explicit authorization in the conversation is the release sign-off. Record it, and never invent a human reviewer. With it, an admin merge may stand in for the missing approval, never for `release-gate` |
| Backup | **Operating policy.** PROD runs on the Supabase Free Tier without managed PITR. The automated release takes no backup ([limits](#what-each-step-does)). A manual release takes a local `pg_dump` to a private operator directory before destructive, locking or high-risk SQL |
| Public custom domains | **Operating policy.** `www.gymtrack.space` and `api.gymtrack.space` are public on purpose. Staged URLs stay protected |

## Failure and containment

Applies to both paths, and it is where the job's failure message sends you. **For an automated release, find the matching row of the [resume table](#resume-an-interrupted-release) first.** Stop further mutation on any unexpected result.

To stop a new merge or rerun from starting while you investigate, set `PRODUCTION_ENABLED` to `false`. This changes a setting, so it needs authority, and it does not stop a running job. Neither path moves a domain back by itself.


| Failure | Required action |
|---|---|
| CI, build, or staged smoke fails | Stop before promotion. Confirm both live domains still serve their baseline IDs. If SQL already ran, confirm the still-served API works against the new schema. |
| Only one domain moved or live smoke fails | Pause immediately. Record which deployment IDs actually serve traffic. Roll back only through Vercel ([instant rollback](https://vercel.com/docs/instant-rollback) or `vercel promote` to a prior deployment ID, in the order of [bring back the previous pair](#bring-back-the-previous-pair)) to a prior pair that served production and whose baked config and code remain compatible with the current schema and credentials; Vercel rollback does **not** undo SQL or reverse Supabase migrations. After any rollback, recheck that auto-assign stayed OFF on both projects, confirm `/health/database` and `verify-api-runtime.mjs` still match the live ledger, and record the decision in the GitHub Release. |
| SQL failed, or its result is unknown | **Never replay SQL blindly.** Follow [recover safely](database-release.md#5-recover-safely). |
| Data corruption or tenant isolation failure | Restrict access, stop writes, preserve evidence, and escalate to the owner before any repair or restore. |

## Clock data checks

Run both checks during each release, and after a DEV deployment or database upgrade.

- **Database:** `verify-api-runtime.mjs` compares the [shared clock table](../../scripts/db/morocco-clock.json) inside its read-only transaction and prints one `Morocco clock check` line, also added to the GitHub job summary. Before PostgreSQL 17.11 a difference is only reported. From `server_version_num` 170011 it fails the command. Upgrading an environment therefore makes the check blocking there without a setting to change. The automated release runs it twice:
  - In `check`, before the builds. A blocking failure means that this attempt built and changed nothing.
  - In `migrate`, after the SQL. A blocking failure stops the release before promotion, but both builds exist and SQL may be applied: follow the `migrate` row of the [resume table](#resume-an-interrupted-release).

  A readiness check that you run by hand hides the line. Before 17.11 its `OK` does not prove the clock, so run `verify-api-runtime.mjs` itself, as in [Phase 3](emergency-recovery.md#phase-3--prod-sql-migrations-before-promotion), step 5.
- **Hosted Node.js:** each web and API server logs its versions once at start-up, as `gymtrack.web.runtime.versions` and `gymtrack.api.runtime.versions` in the Vercel runtime logs. Require `node` 24.20.0 or later and `tz` 2026c or later on both, and record them in the release record. Nothing is exposed on a public address. No script reads these logs, so this is an operator check:
  - Manual release: read the staged deployments' logs after the staged smoke and do not promote an older version.
  - Automated release: the [automated release](#automated-release) promotes without pausing. Read the logs right after deployment and, on an older version, roll back as in [bring back the previous pair](#bring-back-the-previous-pair). That restores the previous release; it does not correct its times.
  - Vercel chooses the minor version: redeploy once it offers a corrected one.

## Manual release

<a id="phase-0--state-first-reconciliation-mandatory-before-any-write"></a><a id="phase-1--pre-merge-gate-and-merge-develop--main"></a><a id="phase-2--post-merge-main-ci-and-protected-tag"></a><a id="phase-3--prod-sql-migrations-before-promotion"></a><a id="phase-4--stage-and-verify-the-webapi-pair"></a><a id="phase-5--promote-and-run-live-smoke"></a><a id="phase-6--github-only-release-record"></a>

Moved to [emergency recovery and manual release](emergency-recovery.md#manual-release), with every phase. Only for a release that the owner asks for as manual, by name.

## Detailed companion guides

- [Emergency recovery and manual release](emergency-recovery.md) — SQL by hand for a stopped release, and the manual phases
- [Main release gate](main-release-gate.md) — CI workflow and tag rules
- [Database release](database-release.md) — rehearsal, risky SQL review, credential separation and SQL recovery
- [Vercel controls](vercel-controls.md) — project identity, settings and access
- [Release record](release-record.md) — corrections to the generated record, and the manual template
