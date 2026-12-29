# Emergency recovery and manual release

**This is not the normal path.** A production release uses the [automated release](rollout.md#automated-release), and a stopped one uses its [resume table](rollout.md#resume-an-interrupted-release). Come here only when that table, or the owner, sends you.

## Choose the procedure

| Situation | Go to |
|---|---|
| An automated release stopped, or its state is unclear | [Resume table](rollout.md#resume-an-interrupted-release) |
| Users see errors, or only one domain moved | [Bring back the previous pair](rollout.md#bring-back-the-previous-pair) |
| SQL failed, or its result is unknown | [Recover safely](database-release.md#5-recover-safely) |
| Both domains serve the `main` SHA and its SQL is still waiting | [Apply waiting SQL to a live build](#apply-waiting-sql-to-a-live-build) |
| The owner asks for a manual release by name | [Manual release](#manual-release) |

An urgent fix is not a reason for a manual release. It goes through `develop` and the automated release, with the same gates.

## What each authorization covers

[Standing authorization](../../AGENTS.md#standing-authorization) owns the rules. An emergency widens none of them. Without the authority in this table, stay read-only and report the state and the next action.

| Action | Authority it needs from the owner |
|---|---|
| Rerun or finish an automated release, or bring back its previous pair | Current authority for that pull request or SHA |
| Apply PROD SQL by hand to repair a stopped release | **A separate authorization for that step.** It names the PROD project, the SHA and the exact migrations. Authority for the release does not include it |
| Repair the ledger, restore data or reset a password | A separate authorization for that repair, after a review of its plan |
| Change `PRODUCTION_ENABLED` or auto-assign | Current release authority where the [runbook](rollout.md#start-or-resume-here) or the manual phases call for it. Otherwise an authorization that names the change |
| Change a hosted Auth setting or a bucket | An authorization that names the change and PROD |
| Manual release | An authorization that names the release as manual. It covers the phases below in order, for the approved candidate and its reviewed SQL list. It does not cover [path C](#phase-0--state-first-reconciliation-mandatory-before-any-write) |

## Apply waiting SQL to a live build

A rerun of the automated release cannot do this: `check` skips `migrate` when both domains already serve the SHA. Never replay SQL that may have run. If the ledger and the schema disagree, use [recover safely](database-release.md#5-recover-safely) instead.

1. **Read the state, and write nothing.** Both domains serve the current `main` SHA. Compare the live ledger with the manifest of that SHA in a [clean checkout](rollout.md#already-live-check). Every waiting migration is registered, reviewed and passed `release-gate` in that SHA. No release run is queued or running.
2. **Contain first if users are affected.** If the previous pair works with the current schema, [bringing it back](rollout.md#bring-back-the-previous-pair) is safer than SQL under pressure.
3. **Get the separate authorization.** Report the PROD project, the SHA, the ledger version, each waiting migration with its checksum and risk, whether a `pg_dump` is needed, and what users see now. The command refuses to run without a `prod-v*` tag on the live `main` SHA, and an automated release tags last. If the tag is missing, ask for it in the same request, with the version that `check` printed. The tag then proves only the commit, not a finished release. Ask also to turn `PRODUCTION_ENABLED` off during the step.
4. **Apply.** With the switch off, complete [Phase 3](#phase-3--prod-sql-migrations-before-promotion), every step. Stop on any difference from what the owner approved.
5. **Verify.** Pass the [already-live check](rollout.md#already-live-check) and the public checks, then restore `PRODUCTION_ENABLED` to its earlier value under the same authority.
6. **Publish** with [publish only](rollout.md#before-any-rerun), pass the [completion checklist](rollout.md#completion-checklist) and record the manual step, its authorization and its receipt.

## Manual release

Only for a release that the owner explicitly authorizes as manual, by name. Confirm that no `GymTrack release` run for `main` is queued or running. Turn `PRODUCTION_ENABLED` off before the merge, or the merge starts the automated release as well. An authorized operator then works through every phase in order without asking again, reads the PROD env file as data (never sources, prints, logs or commits it), and stops on a failure, an unexplained state or a change to the approved candidate, config or SQL.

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
   - **Path C (Incomplete / partial rollout):** One or both domains already serve the new SHA while SQL is pending, or only one domain moved → **do not run blind retries**, and do not continue to another phase. If SQL is pending for an already-serving build, stop and follow [apply waiting SQL to a live build](#apply-waiting-sql-to-a-live-build), which needs its own owner authorization. If only one domain moved, follow [failure and containment](rollout.md#failure-and-containment) before promoting the second.

### Phase 1 — Pre-merge gate and merge (`develop` → `main`)

1. Use the [prepared release pull request](../ci-cd.md#release-pull-request) from `develop` to `main` and verify that unskipped full GitHub Actions validation succeeded on it for the exact `develop` source SHA (`release-gate`), including `browser-tests`, confirming attempt 1. Only the `production` job may be skipped.
2. Confirm Vercel auto-assign is OFF on both web and API projects and no competing deploy hook or branch trigger will auto-publish `main`.
3. Record in the release PR the source SHA, config SHA, and pending SQL list, and merge into `main`.
4. Confirm both production domains still serve their recorded baseline deployment IDs after the merge.

### Phase 2 — Post-merge `main` CI and protected tag

1. Verify the completed GitHub Actions `release-gate` and its required jobs for the **exact merged `main` SHA** using the [main release gate](main-release-gate.md#3-merged-main-ci). With the switch off, the `production` job stays skipped.
2. Confirm that the `prod-v*` [tag rule](main-release-gate.md#4-protected-tags-and-release-evidence) is active on GitHub and that a tag triggers no CI or Vercel deployment.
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
   Replace each variable with the reviewed value from the release record. Set `APPROVED_BASELINE` to `empty` only when the catalog and history observations confirm a clean bootstrap. The command needs an interactive terminal and the exact confirmation. It checks that live GitHub `main` and the release tag both equal the SHA, then confirms the baseline and creator under the database lock. A migration with its own commit can leave schema changes before its ledger row is written, so an uncertain outcome goes to [recover safely](database-release.md#5-recover-safely). For a first install, verify the restricted runtime role before the owner enables its login with a fresh password.

   Wait for completion and capture the secret-free receipt summary (applied versions, checksums, boundary, completion timestamp).
4. Run a fresh read-only plan to confirm ledger head equals `$APPROVED_BOUNDARY` with zero pending migrations.
5. Verify the restricted API runtime role against the exact applied catalog version:
   ```bash
   node --env-file="$RUNTIME_ENV_FILE" scripts/db/verify-api-runtime.mjs \
     --catalog-version="$APPROVED_BOUNDARY"
   ```
   Confirm non-superuser, no `BYPASSRLS`, forced/effective RLS across all business/private tables, and exact column-scoped `SELECT` contract. The same command reports the [database clock data](rollout.md#clock-data-checks).

### Phase 4 — Stage and verify the web/API pair

1. Stage both Vercel Production builds from the exact tagged `main` SHA, never from a branch head, with domains unassigned (`vercel --prod --skip-domain` for API and web, [CLI staging](https://vercel.com/docs/cli/deploying-from-cli#deploying-a-staged-production-build)). Record both Vercel project IDs and staged deployment IDs, the app SHA, config revision, PROD Supabase identity and verified migration state.
2. In a fresh browser without a Vercel session, verify both staged candidate URLs require Vercel protection (unauthenticated requests are denied).
3. Verify the staged API responds `200` on `GET /health` and `GET /health/database`, and `401` on unauthenticated `GET /v1/me/context`.
4. Verify the **exact staged web build reaches the exact staged API build** (not the previous live API) using its release configuration (`NEXT_PUBLIC_API_URL` and server-only bypass): correlate the synthetic browser action with a request in the intended API deployment's logs without collecting credentials or request bodies.
5. Run one synthetic owner sign-in and member create/reload check on the staged pair using owned test fixtures; inspect web and API logs for errors. If the release enables a production telemetry provider, verify its signal from the staged pair with the [runtime monitoring runbook](../observability/runtime-monitoring.md).

A staged pair uses the one PROD database. A staged build is not proof that the schema or data supports it.

For every staged and live smoke in a manual release: confirm the signed-in Owner sees the expected organization and site, use a unique synthetic label with no real personal or financial data, never trigger a real settlement or outbound customer communication, keep provider credentials and app tokens out of evidence, and record deployment IDs, fixture IDs and pass/fail results in the GitHub Release description. Stop on an unexpected target, access failure, missing or duplicate write, wrong organization or unexplained service error.

### Phase 5 — Promote and run live smoke

1. Re-verify that both production domains still serve the recorded baseline deployment IDs immediately before promotion.
2. Promote the recorded staged deployment IDs separately (`vercel promote <deployment-id>`, [Vercel promotion](https://vercel.com/docs/deployments/promoting-a-deployment)). Promotion does not rebuild, so the environment values are those of the staged build. A new request can supersede one in progress: check the job status and the served IDs before each command.
   - Promote **API first** when the currently served web works with the new API; otherwise use the maintenance path.
   - Verify `api.gymtrack.space` serves the exact approved API deployment ID, then promote **web** and verify `www.gymtrack.space` serves the exact approved web deployment ID.
   - Recheck that auto-assign is OFF on both projects. A promotion, also one out of Instant Rollback, can turn it ON.
   - Then do the [steps outside the job](rollout.md#steps-outside-the-job) that apply. A manual release does not perform them either, and each keeps its own authorization.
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
