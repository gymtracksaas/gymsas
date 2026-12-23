# Production rollout runbook

How a reviewed Gymtrack revision reaches production: `www.gymtrack.space`, `api.gymtrack.space` and the single PROD Supabase project.

| Path | Use it when | Who deploys |
|---|---|---|
| [Automated release](#automated-release) | Always, unless the owner asks for the other one | GitHub Actions, after a merge into `main` |
| [Manual release](#manual-release) | The owner explicitly authorizes a manual release and `PRODUCTION_ENABLED` is off | An authorized operator |

Never run a manual step while an automated release is running or unfinished. The manual path tags before it deploys. The automated path tags last.

## Automated release

**A merge into `main` deploys production.** Nobody approves again after it, even though the generated pull request checklist mentions an approval. You verify, merge, follow the run and prove the result. The `production` job builds, migrates, promotes, checks and tags.

### Start or resume here

1. **Authority.** The owner must authorize this release and name its pull request or SHA ([rules](../../AGENTS.md#standing-authorization)). Asked only to assess or prepare? Report and stop before step 6.
2. **Find the current state** with the [read-only commands](#read-only-commands): the open `develop` → `main` pull request, runs for that pull request and for `main`, the newest `prod-v*` tag and its GitHub Release. If `main` is ahead of the newest tag, a release may be unfinished: go to [resume](#resume-an-interrupted-release).
3. **Prepare.** Reuse the [release pull request](../ci-cd.md#release-pull-request), or open it as described there. Its title holds the version: the newest `prod-v*` tag with the minor number raised by one. Read its risks, its migrations and your notes from earlier sessions.
4. **Check production.** Run the [readiness check](#readiness-check) from the candidate, with its dependencies installed. Every row must pass. Its ledger version and waiting count must match the migration table in the pull request. If they differ, stop: the live ledger decides, not the diff. Without those credentials, say so: the `check` step repeats it before anything changes. Note both [live build IDs](#read-only-commands). The `production` environment must accept only `main`, and nothing else may deploy it. `PRODUCTION_ENABLED` must be `true`: turning it on belongs to an authorized release, right before the merge.
5. **Prove the candidate.** The `GymTrack release` run for this exact head and base must pass, `release-gate` included ([what counts](main-release-gate.md#2-exact-pr-ci)). A green `validation-gate` alone proves nothing here. A missing review blocks the merge unless the owner grants an exception for this pull request.
6. **Merge.** Fetch again. If `develop` or `main` moved, go back to step 3 and confirm that the authorization covers the new SHA. Mark a draft as ready. Then use a merge commit pinned to the tested head. A squash or rebase is refused after the merge.
   `gh pr merge <pr> --repo gymtracksaas/gymsas --merge --match-head-commit <tested-sha>`
7. **Follow the `main` run** to its end. It repeats the full gate, then runs the `production` job: `check` → `stage` → `migrate` → `promote` (API, then web) → `test-live` → `publish`. Merge nothing else into `main` meanwhile. If it stops, go to [resume](#resume-an-interrupted-release).
8. **Prove it is live** with the [completion checklist](#completion-checklist). A closed pull request or a green run is not enough.

### Resume an interrupted release

First establish four facts: the `main` SHA, the build each domain serves, the migration ledger, and the tag with its GitHub Release. Then find the row that matches.

| What you see | Do this | Never |
|---|---|---|
| Pull request open, `release-gate` missing or running | Wait for the run of the exact head | Merge on a green `validation-gate` |
| Merged, `main` run queued or running | Follow that run | Start a second run, merge again or deploy by hand |
| Merged, `release-gate` failed | Production did not start. A code problem goes through `develop` and a new release pull request. A rerun after a proven runner fault needs the [owner's decision](main-release-gate.md#attempts-and-skips) | Skip the gate or push to `main` |
| Merged, `production` skipped | Read the switch. With authority to release, set it to `true`, select **Re-run all jobs** on the same run and confirm that `production` starts. GitHub does not document whether a rerun reads the new value. If the job is skipped again, ask the owner | Run `release.mjs` on your machine |
| Merged, no run for the `main` SHA | Check that Actions and the workflow are enabled, then report it to the owner | Push an empty commit to `main` |
| `check` failed | Nothing changed. Fix the named row, then rerun. If `main` moved, follow the run of the newest commit instead | Rerun an old commit |
| `stage` failed | Database and domains are unchanged. Read the build log in Vercel. Rerun after a provider problem, or fix the code through `develop` | Run the migrations by hand |
| `migrate` failed or its result is unknown | Do not rerun yet. Compare the live ledger and schema with the manifest and follow [recover safely](database-release.md#5-recover-safely). Rerun only when both agree on one version: the job applies only what is missing | Replay, reverse or mark SQL as applied by guessing |
| `promote` failed, no domain moved | Confirm that both domains serve the previous builds and auto-assign is OFF on both projects, then rerun | Assume that nothing moved |
| Only one domain moved | [Bring back the previous pair](#bring-back-the-previous-pair), then rerun. `check` refuses a mixed pair | Promote the second app by hand |
| Both domains moved, `test-live` failed | Users have the new version. If the checks pass now, rerun: it repeats only the live checks and publishes. If not, bring back the previous pair and tell the owner | Tag by hand |
| Both domains live, tag or GitHub Release missing | Check that an existing tag points to the `main` SHA, then rerun: it creates only what is missing. [Complete the record](release-record.md#automated-release) afterwards | Move or delete the tag, or deploy again |
| Everything matches the checklist | Report LIVE | Repeat any step |

**Rerun** means **Re-run failed jobs** on the same `main` run, which GitHub allows for 30 days. It keeps the commit and the version, and stages new builds if the domains have not moved.

**After a merge that never reached production,** the next release pull request compares with `main`, not with the live version. Its migration table leaves out the SQL that still waits, and `previous-app` tests a version nobody uses. Take the waiting migrations from the readiness check, and tell the owner that compatibility with the live version is not proven before you merge.

### Completion checklist

| Proof | Expected |
|---|---|
| `main` | Two parents: the previous `main` and the tested `develop` SHA. Same files as that `develop` SHA |
| Run | `GymTrack release`, event `push`, that `main` SHA, one `production` job, passed |
| Domains | Both serve the build IDs from the `promote` step. Both builds carry the `main` SHA |
| Database | Ledger at the last manifest version, 0 waiting, runtime role and clock pass |
| `https://www.gymtrack.space/login` | `200` with a password field |
| `https://www.gymtrack.space/dashboard/members`, signed out | `307` to `/login` |
| `https://api.gymtrack.space/health` | `200`, `{"status":"ok"}` |
| `https://api.gymtrack.space/health/database` | `200`, `"status":"ok"` |
| `https://api.gymtrack.space/v1/me/context`, no login | `401` |
| Hosted Node.js | [Versions in the start-up logs](#clock-data-checks) |
| Tag | The remote `prod-v*` tag points to the `main` SHA |
| Record | The GitHub Release is published, [complete](release-record.md#automated-release) and linked from the pull request |

These checks are public. They do not sign in, record a payment or send an email. Say so in the report, and ask the owner to try the areas the release changed.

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

A pull request run lists the `develop` SHA and event `pull_request`. The production run lists the merge SHA and event `push`. The last `git diff` prints nothing when the files match. An annotated tag from a manual release shows its commit on the line ending in `^{}`.

The job log names every build ID and the ledger: `gh run view <run> --repo $R --attempt <n> --log | grep -E "prod-v[0-9.]+ (can start|is tagged)|Both (builds|domains)|migrations applied"`. To read what the domains serve now, open each project in Vercel under **Deployments** and find **Current**, or run this from the repository root with the [readiness](#readiness-check) env file:

```bash
node --env-file="$READINESS_ENV_FILE" --input-type=module -e '
import { readVercelBaseline, resolveVercelDeployment } from "./scripts/delivery/prod-rollout.mjs";
const { webBaselineId, apiBaselineId } = await readVercelBaseline({});
for (const id of [webBaselineId, apiBaselineId]) console.log(await resolveVercelDeployment({ id }));'
```

### Hand over an unfinished release

Leave this as a comment on the release pull request. Its description is generated between the `release` markers, so text inside them is lost. Write `unknown` instead of guessing, and never include credentials.

```text
Authorized by / scope (review exception, if any):
develop SHA / base main SHA / merged main SHA:
Pull request run and attempt / main run and attempt:
Last confirmed step:
Ledger version / waiting migrations:
Previous builds (web, API) / serving now (web, API):
Live checks / tag / GitHub Release:
Next safe action:
```

### What each step does

The [release workflow](../../.github/workflows/release.yml) runs [release.mjs](../../scripts/delivery/release.mjs). Each row is a visible step, and a failed step stops every step after it, so nothing is tagged before the live checks pass.

| Step | What it does | If it fails |
|---|---|---|
| `check` | Main has not moved, then every [readiness check](#readiness-check). Prints the build IDs that are live now | Nothing changed |
| `stage` | Builds API and web as production builds without a domain | Nothing changed |
| `migrate` | Applies [reviewed SQL](database-release.md#review-risky-sql), checks the runtime role and clock, then checks that the version users still have answers | Users keep the previous version. SQL stays |
| `promote` | Moves the API domain, then the web domain | One or both domains may have moved |
| `test-live` | The public checks of the [completion checklist](#completion-checklist), by status code. Both domains must serve the new builds | Both domains moved |
| `publish` | Creates the `prod-v*` tag, then the GitHub Release | The release is live. The tag may exist without its record |

- **Limits:** the job takes no database backup, does not sign in, cannot roll back by itself and sends no alert. The owner accepted this for v1.8.0, while GymTrack had no customers. It is not a standing approval. Name these limits when you ask for authorization, and stop for the owner's decision once production holds real customer data. An earlier backup implementation is in the history of `develop` (#696).
- **SQL is never reversed.** The previous version must work with the new schema. `previous-app` proves that before the merge.
- **Public logs:** the repository is public. Steps print fixed messages without command output. Vercel build logs stay in Vercel.
- Vercel can turn auto-assign back ON when it promotes. Each promotion turns it OFF again.

### Bring back the previous pair

The `check` step and the job summary name both previous build IDs. In Vercel, open each project, then **Deployments**, find that ID and select **Promote** (or run `vercel promote <id>` for each project). Web first, then API. In a project where the Promote action is missing, use [Instant Rollback](https://vercel.com/docs/instant-rollback). Then:

1. Check that both domains serve the two previous IDs, and that auto-assign is OFF on both projects.
2. Check `/login`, `/health` and `/health/database`.
3. Leave the database as it is.

### Readiness check

[release-readiness.mjs](../../scripts/delivery/release-readiness.mjs) is the first thing the job runs. It lists every problem at once and only reads.

| Check | Passes when |
|---|---|
| Vercel projects | Auto-assign is OFF, no deploy hook exists, the live web and API come from one commit |
| Vercel settings | Every required variable name, email included, exists for production. Values are never read |
| Live app | The same checks as `test-live` pass on the current version |
| Database and migrations | TLS is verified, the schema matches its reviewed version, waiting migrations are known and all risky SQL is reviewed |
| API database role and clock | The API connects with its limited role, and the database uses current Morocco time |

To run it by hand, put the same names as the [GitHub secrets](../ci-cd.md#github-production-environment-secrets) in a private env file: `node --env-file="$READINESS_ENV_FILE" scripts/delivery/release-readiness.mjs`.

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
| Release sign-off | **Operating policy.** The owner's explicit authorization in the conversation is the release sign-off. Record it, and never invent a human reviewer. It does not replace a review that GitHub requires |
| Backup | **Operating policy.** PROD runs on the Supabase Free Tier without managed PITR. The automated release takes no backup ([limits](#what-each-step-does)). A manual release takes a local `pg_dump` to a private operator directory before destructive, locking or high-risk SQL |
| Public custom domains | **Operating policy.** `www.gymtrack.space` and `api.gymtrack.space` are public on purpose. Staged URLs stay protected |

## Failure and containment

Applies to both paths. For an automated release, start with [resume](#resume-an-interrupted-release). Stop further mutation on any unexpected result:

| Failure | Required action |
|---|---|
| CI, build, or staged smoke fails | Stop before promotion. Confirm both live domains still serve their baseline IDs. If SQL already ran, confirm the still-served API works against the new schema. |
| Only one domain moved or live smoke fails | Pause immediately. Record which deployment IDs actually serve traffic. Roll back only through Vercel ([instant rollback](https://vercel.com/docs/instant-rollback) or `vercel promote` to a prior deployment ID) to a prior pair whose baked config and code remain compatible with the current schema and credentials; Vercel rollback does **not** undo SQL or reverse Supabase migrations. After any rollback, recheck that auto-assign stayed OFF on both projects, confirm `/health/database` and `verify-api-runtime.mjs` still match the live ledger, and record the decision in the GitHub Release. |
| SQL fails before execution | Baseline is unchanged. Fix the cause, re-read baseline, and retry the reviewed candidate. |
| Uncertain SQL history recording | **Never replay SQL blindly.** Inspect live ledger, schema, and last committed step. Reconcile before marking history or authoring a forward fix. |
| Data corruption or tenant isolation failure | Restrict access, stop writes, preserve evidence, and escalate to the owner before any repair or restore. |

## Clock data checks

Run both checks during each release, and after a DEV deployment or database upgrade.

- **Database:** `verify-api-runtime.mjs` compares the [shared clock table](../../scripts/db/morocco-clock.json) inside its read-only transaction and prints one `Morocco clock check` line, also added to the GitHub job summary. Before PostgreSQL 17.11 a difference is only reported. From `server_version_num` 170011 it fails the command, which stops the release before any Vercel deployment. Upgrading an environment therefore makes the check blocking there without a setting to change.
- **Hosted Node.js:** each web and API server logs its versions once at start-up, as `gymtrack.web.runtime.versions` and `gymtrack.api.runtime.versions` in the Vercel runtime logs. Require `node` 24.20.0 or later and `tz` 2026c or later on both, and record them in the release record. Nothing is exposed on a public address. No script reads these logs, so this is an operator check:
  - Manual release: read the staged deployments' logs after the staged smoke and do not promote an older version.
  - Automated release: the [automated release](#automated-release) promotes without pausing. Read the logs right after deployment and, on an older version, roll back as in [bring back the previous pair](#bring-back-the-previous-pair). That restores the previous release; it does not correct its times.
  - Vercel chooses the minor version: redeploy once it offers a corrected one.

## Manual release

Only for a release that the owner explicitly authorizes as manual. Turn `PRODUCTION_ENABLED` off before the merge, or the merge starts the automated release as well. An authorized operator then works through every phase in order without asking again, reads the PROD env file as data (never sources, prints, logs or commits it), and stops on a failure, an unexplained state or a change to the approved candidate, config or SQL.

### Phase 0 — State-first reconciliation (mandatory before any write)

Before mutating Git, SQL, or Vercel, observe and record the live state:

1. **Git refs & CI:** Record live `origin/develop` SHA, `origin/main` SHA, latest `prod-v*` tag, and the `develop` → `main` release PR state.
2. **Vercel state:** Query both Vercel projects (web and API) to confirm:
   - Automatic production domain assignment is **OFF** on `main`.
   - Currently serving deployment IDs on `www.gymtrack.space` and `api.gymtrack.space` (these are the rollback baseline).
3. **Live PROD SQL baseline:** Read the live migration ledger on PROD and diff it against the candidate's `supabase/migrations/manifest.json`. **Always compute pending SQL from the live PROD ledger vs. the tagged manifest — never from the latest MR diff alone.**
4. **Select the entry path:**
   - **Path A (Normal release):** `develop` is ahead of `main` and domains serve the previous release → proceed from Phase 1.
   - **Path B (Already merged on `main`, no automated release running):** `main` already has the approved SHA and domains still serve the previous release → skip Phase 1 and start at Phase 2.
   - **Path C (Incomplete / partial rollout):** One or both domains already serve the new SHA while SQL is pending, or only one domain moved → **do not run blind retries**. If SQL is pending for an already-serving build, immediately complete Phase 3 (SQL apply + runtime verification), then verify both domains and complete Phase 5 (live smoke) and Phase 6 (release record). If only one domain moved, follow [failure and containment](#failure-and-containment) before promoting the second.

### Phase 1 — Pre-merge gate and merge (`develop` → `main`)

1. Use the [prepared release pull request](../ci-cd.md#release-pull-request) from `develop` to `main` and verify that unskipped full GitHub Actions validation succeeded on it for the exact `develop` source SHA (`release-gate`), including `browser-tests`, confirming attempt 1. Only the `production` job may be skipped.
2. Confirm Vercel auto-assign is OFF on both web and API projects and no competing deploy hook or branch trigger will auto-publish `main`.
3. Record in the release PR the source SHA, config SHA (pending [Phase 5 config-repo migration](../../AGENTS.md) on `trackgym101/-gymsas-config`), and pending SQL list, and merge into `main`.
4. Confirm both production domains still serve their recorded baseline deployment IDs after the merge.

### Phase 2 — Post-merge `main` CI and protected tag

1. Verify the completed GitHub Actions `release-gate` and its required jobs for the **exact merged `main` SHA** using the [main release gate](main-release-gate.md#3-merged-main-ci). With the switch off, the `production` job stays skipped.
2. Confirm the `prod-v*` protected tag rule is active on GitHub and triggers no CI or Vercel deployment.
3. If a tag for this release exists, verify that it points to the exact merged `main` SHA. Otherwise create and push the next immutable annotated tag (`prod-vX.Y.Z`) on that SHA.

### Phase 3 — PROD SQL migrations (before promotion)

Skip apply only when the live PROD ledger already equals the tagged manifest head (still run the read-only runtime contract check below).

1. Re-read the live PROD migration ledger immediately before writing; if it drifted from Phase 0, pause and reconcile.
2. For destructive or locking SQL, take a local `pg_dump` backup to a private operator directory before applying.
3. From a clean checkout of the tagged `main` SHA, run the supervised migration command using the local PROD env file as data:
   ```bash
   node --env-file="$MIGRATION_ENV_FILE" scripts/db/manual-prod.mjs \
     --release "$RELEASE_TAG" --sha "$RELEASE_SHA" \
     --from "$APPROVED_BASELINE" --through "$APPROVED_BOUNDARY"
   ```
   Wait for completion and capture the secret-free receipt summary (applied versions, checksums, boundary, completion timestamp).
4. Run a fresh read-only plan to confirm ledger head equals `$APPROVED_BOUNDARY` with zero pending migrations.
5. Verify the restricted API runtime role against the exact applied catalog version:
   ```bash
   node --env-file="$RUNTIME_ENV_FILE" scripts/db/verify-api-runtime.mjs \
     --catalog-version="$APPROVED_BOUNDARY"
   ```
   Confirm non-superuser, no `BYPASSRLS`, forced/effective RLS across all business/private tables, and exact column-scoped `SELECT` contract. The same command reports the [database clock data](#clock-data-checks).

### Phase 4 — Stage and verify the web/API pair

1. Stage both Vercel Production builds from the exact tagged `main` SHA with domains unassigned (`vercel --prod --skip-domain` for API and web). Record both Vercel project IDs and staged deployment IDs, the app SHA, config revision, PROD Supabase identity and verified migration state.
2. In a fresh browser without a Vercel session, verify both staged candidate URLs require Vercel protection (unauthenticated requests are denied).
3. Verify the staged API responds `200` on `GET /health` and `GET /health/database`, and `401` on unauthenticated `GET /v1/me/context`.
4. Verify the **exact staged web build reaches the exact staged API build** (not the previous live API) using its release configuration (`NEXT_PUBLIC_API_URL` and server-only bypass): correlate the synthetic browser action with a request in the intended API deployment's logs without collecting credentials or request bodies.
5. Run one synthetic owner sign-in and member create/reload check on the staged pair using owned test fixtures; inspect web and API logs for errors.

For every staged and live smoke in a manual release: confirm the signed-in Owner sees the expected organization and site, use a unique synthetic label with no real personal or financial data, never trigger a real settlement or outbound customer communication, keep provider credentials and app tokens out of evidence, and record deployment IDs, fixture IDs and pass/fail results in the GitHub Release description. Stop on an unexpected target, access failure, missing or duplicate write, wrong organization or unexplained service error.

### Phase 5 — Promote and run live smoke

1. Re-verify that both production domains still serve the recorded baseline deployment IDs immediately before promotion.
2. Promote the recorded staged deployment IDs separately (`vercel promote <deployment-id>`):
   - Promote **API first** when the currently served web works with the new API; otherwise use the maintenance path.
   - Verify `api.gymtrack.space` serves the exact approved API deployment ID, then promote **web** and verify `www.gymtrack.space` serves the exact approved web deployment ID.
3. Run live **public** checks on the official domains:
   - `https://www.gymtrack.space/` → `200`
   - `https://www.gymtrack.space/dashboard/members` (signed out) → `307` redirect to `/login`
   - `https://api.gymtrack.space/health` → `200`
   - `https://api.gymtrack.space/health/database` → `200`
   - `https://api.gymtrack.space/v1/me/context` (no bearer) → `401`
4. Run live **authenticated** smoke on `https://www.gymtrack.space/`:
   - Sign in with the pre-provisioned team test Owner account.
   - Create one synthetic member (distinct label from staged smoke), reload the detail page, confirm persistence, and confirm it appears in the list.
   - If the release changed memberships or payments, smoke the affected path with owned test fixtures.
   - Inspect web and API runtime logs for unexpected errors, then verify both served deployment IDs again.

### Phase 6 — GitHub-only release record

Write one secret-free release record per release directly into the **GitHub Release description** on the `prod-v*` tag (using the [release record template](release-record.md#manual-release-template)) and post a link to it on the release PR.

- **GitHub only:** Do not create or maintain a parallel `.factory/` rollout ledger or commit operational receipts into the repository.
- Include: owner authorization note, release PR link, source `develop` SHA + CI link, merged `main` SHA + protected CI link, `prod-v*` tag, config SHA, starting and ending SQL versions with checksums and receipt timestamp, before/after web & API deployment IDs, staged smoke result, live public + authenticated smoke results, and any stop/recovery actions.

## Detailed companion guides

- [Main release gate](main-release-gate.md) — CI workflow and tag rules
- [Database release](database-release.md) — credential separation, target/creator guards, and SQL recovery
- [Vercel controls](vercel-controls.md) — project settings, staging, and rollback semantics
- [Release record template](release-record.md) — fillable template for the GitHub Release description
