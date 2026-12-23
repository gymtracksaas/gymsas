# Production rollout runbook

Authoritative end-to-end procedure for rolling out a reviewed Gymtrack revision to production (`www.gymtrack.space`, `api.gymtrack.space`, and the single PROD Supabase project).

## 1. Authorization model ("One OK" & GitHub Actions `main` CD)

Production releases start **only** when a Maintainer merges a validated `develop` revision into protected `main` (push-blocked on GitHub) or explicitly authorizes a manual operator rollout.

### Automated GitHub Actions `main` rollout (default path)

GitHub Actions validates the merged main SHA. Only an authorized main push with PRODUCTION_ENABLED=true can start the serialized production job. Follow [Automated release](#automated-release). The phases below it are the manual procedure.

Once authorized for a manual release, the rollout agent acts as an authorized team operator and executes **end-to-end without repeated confirmation prompts**:

- Reads the approved local PROD env file as data via Node env-file support (never sources, prints, logs, or commits credentials or env values).
- Executes merge, CI verification, tagging, PROD SQL migration, Vercel staging, staged smoke, promotion, live public + authenticated smoke, and GitHub Release recording in order.
- **Stops immediately** only on a real failure, an unexplained state mismatch, or a change to the approved candidate SHA, config SHA, or SQL scope.

### Hard gates vs. operating policy

| Gate | Rule |
|---|---|
| Exact candidate & CI | **Hard gate.** The `develop` → `main` pull request must pass unskipped full GitHub Actions validation for the exact `develop` source SHA, including `browser-tests`, on standard GitHub-hosted `ubuntu-24.04` runners (`release-gate`). Exact merged `main` SHA must pass the push `GymTrack release` workflow through `release-gate`. |
| Immutable `prod-v*` tag | **Hard gate.** Protected tag on the exact merged `main` SHA after `main` CI passes. Never move or reuse a tag. |
| Vercel auto-assign OFF | **Hard gate before merge.** Verify automatic production domain assignment is OFF on both web and API Vercel projects before merging `develop` → `main`. |
| Target, creator & checksums | **Hard gate.** Verified PROD Supabase target, creator contract, live baseline match, and registered SQL checksums before any DB write. |
| Runtime privilege contract | **Hard gate.** Verify restricted `gymtrack_runtime` via `verify-api-runtime.mjs --catalog-version=<boundary>` after SQL apply. |
| Staged web → staged API | **Hard gate.** Before promotion, prove the exact staged web deployment talks to the exact staged API deployment. |
| Live public + authenticated smoke | **Hard gate for completion.** Verify both served deployment IDs, public health/auth boundaries, and one authenticated synthetic member journey after promotion. |
| Owner review sign-off | **Operating policy.** When working solo, the owner's explicit rollout authorization in the conversation serves as release sign-off; record it in the release record without fabricating a separate human reviewer. |
| Supabase Free Tier backup policy | **Operating policy.** PROD runs on Supabase Free Tier (no managed PITR). The automated release takes and proves an [encrypted backup](database-release.md#automatic-backup) before any SQL. A manual rollout takes a local `pg_dump` to a private operator directory before destructive, locking, or high-risk SQL. |
| Public custom domains | **Operating policy.** `www.gymtrack.space` and `api.gymtrack.space` are intentionally public. Staged candidate URLs stay protected; production custom domains are verified for public `200` on `/` and `/health*` plus application auth enforcement (`401` / `307`). |

### Automated release

The `production` job of the [release workflow](../../.github/workflows/release.yml) waits for one approval, then runs [release.mjs](../../scripts/delivery/release.mjs). Each row is a visible step, and a failed step stops the ones after it.

| Step | What it does | If it fails |
|---|---|---|
| `check` | Main has not moved, then every [readiness check](#readiness-check) | Nothing changed |
| `stage` | Builds API and web on Vercel without a domain, plus a test web build that calls the staged API | Nothing changed |
| `backup` | [Backs up the database](database-release.md#automatic-backup), restores the copy, compares it and runs the waiting migrations on it | Nothing changed |
| `migrate` | Applies [reviewed SQL](database-release.md#review-risky-sql), checks the runtime role and clock, then tests the version users still have on the new schema | Users keep the previous version. SQL stays |
| `test-staged` | Tests both staged builds, then runs the [browser tests](#browser-tests-in-a-release) on the staged web and API together | Users keep the previous version. SQL stays |
| `promote` | Moves the API domain, then the web domain | Previous version restored |
| `test-live` | Tests both domains, runs the same browser tests on them, then watches them for 5 minutes. Two failed rounds in a row for one address fail the step | Previous version restored |
| `publish` | Creates the `prod-v*` tag and the GitHub Release | The release stays live. Run the failed job again |
| `restore` | After a failure only: puts the previous web back, then the previous API, and tests them | Urgent alert: restore both apps in Vercel by hand |
| `report` | Writes the job summary, and opens an issue in the private alert repository after a failure | The job fails without an alert |

- **SQL is never reversed.** The previous version must work with the new schema. `previous-app` proves that before the merge, and `migrate` checks it again in production.
- **Retry:** use **Re-run failed jobs** on the same run. A retry finds the applied migrations and does not repeat them. When both domains already serve this commit, it only repeats the live checks and publishes. The version tag is created last, so a failed attempt uses no version number.
- **Not restored automatically:** a runner that disappears between `promote` and `restore`. Check both domains when a run ends without a report.
- **Public logs:** the repository is public. Steps print fixed messages without command output. Vercel build logs stay in Vercel.
- **Why a third build:** the web build that goes live calls `api.gymtrack.space`, which still serves the previous API before the promotion. The test build is the same commit with `GYMTRACK_API_URL` set to the staged API. It never gets a domain.
- Vercel turns auto-assign back ON when it promotes after a rollback. Each promotion and restore turns it OFF again.

### Readiness check

[release-readiness.mjs](../../scripts/delivery/release-readiness.mjs) is the first thing the approved job runs. It lists every problem at once, so one run shows all that is missing. It changes nothing: it reads, and it signs in with the two test accounts.

| Check | Passes when |
|---|---|
| Vercel projects | Auto-assign is OFF, no deploy hook exists, the live web and API come from one commit |
| Vercel settings, email settings | Every required variable name exists for production. Values are never read |
| Vercel protection | Deployment addresses are closed to visitors and open with both secrets |
| Live app | Web, API and database health answer `200` |
| Database and migrations | TLS is verified, the schema matches its reviewed version, waiting migrations are known and all risky SQL is reviewed |
| API database role and clock | The API connects with its limited role, and the database uses current Morocco time |
| Test gym | [Both accounts](#browser-tests-in-a-release) sign in with exactly the expected access |
| Alerts and backup store | The repository is private and readable, and the backup key is a public key |

It does not send an email and cannot prove write access to the private repository. The `backup` step proves that access before any SQL. To run it by hand, put the same names as the [GitHub secrets](../ci-cd.md#github-production-environment-secrets) in a private env file: `node --env-file="$READINESS_ENV_FILE" scripts/delivery/release-readiness.mjs`.

### Browser tests in a release

[tests/e2e/release](../../tests/e2e/release/journey.ts) holds one short test for each account. The pull request and the daily run execute the same files against the local test gym, so a changed screen fails there first.

| Account | What it proves |
|---|---|
| Owner | Signs in, registers a member with a cash payment, finds the member, the membership and the payment again, signs out and loses access |
| Staff | Signs in and reads members, cannot collect cash, cannot open the cash list |

Both accounts belong to one synthetic PROD gym that no customer uses. It needs exactly one site, exactly one active plan with a price, and no required cash code. The staff account needs a custom role on that site that can only read members, memberships and plans. All checks of one release add about five members there. A failure names only the step. The page content and the browser output are never printed.

## 2. Phase 0 — State-first reconciliation (mandatory before any write)

Before mutating Git, SQL, or Vercel, observe and record the live state:

1. **Git refs & CI:** Record live `origin/develop` SHA, `origin/main` SHA, latest `prod-v*` tag, and the `develop` → `main` release PR state.
2. **Vercel state:** Query both Vercel projects (web and API) to confirm:
   - Automatic production domain assignment is **OFF** on `main`.
   - Currently serving deployment IDs on `www.gymtrack.space` and `api.gymtrack.space` (these are the rollback baseline).
3. **Live PROD SQL baseline:** Read the live migration ledger on PROD and diff it against the candidate's `supabase/migrations/manifest.json`. **Always compute pending SQL from the live PROD ledger vs. the tagged manifest — never from the latest MR diff alone.**
4. **Select the entry path:**
   - **Path A (Normal release):** `develop` is ahead of `main` and domains serve the previous release → proceed from Phase 1.
   - **Path B (Already merged on `main`):** `main` already has the approved SHA and domains still serve the previous release → skip Phase 1 and start at Phase 2.
   - **Path C (Incomplete / partial rollout):** One or both domains already serve the new SHA while SQL is pending, or only one domain moved → **do not run blind retries**. If SQL is pending for an already-serving build, immediately complete Phase 3 (SQL apply + runtime verification), then verify both domains and complete Phase 5 (live smoke) and Phase 6 (release record). If only one domain moved, follow Section 8 before promoting the second.

## 3. Phase 1 — Pre-merge gate and merge (`develop` → `main`)

1. Use the [prepared release pull request](../ci-cd.md#release-pull-request) from `develop` to `main` and verify that unskipped full GitHub Actions validation succeeded on it for the exact `develop` source SHA (`release-gate`), including `browser-tests`, confirming attempt 1. Only the `production` job may be skipped.
2. Confirm Vercel auto-assign is OFF on both web and API projects and no competing deploy hook or branch trigger will auto-publish `main`.
3. Record in the release PR the source SHA, config SHA (pending [Phase 5 config-repo migration](../../AGENTS.md) on `trackgym101/-gymsas-config`), and pending SQL list, and merge into `main`.
4. Confirm both production domains still serve their recorded baseline deployment IDs after the merge.

## 4. Phase 2 — Post-merge `main` CI and protected tag

1. Verify the completed GitHub Actions `release-gate` and its required jobs for the **exact merged `main` SHA** using the [main release gate](main-release-gate.md#3-merged-main-ci). The automated workflow continues into tagging and rollout after this gate. Steps 2 and 3 apply to authorized manual operation.
2. Confirm the `prod-v*` protected tag rule is active on GitHub and triggers no CI or Vercel deployment.
3. Verify any tag already created by GitHub Actions points to the exact merged `main` SHA. If no tag was created for this release, create and push the next immutable annotated tag (`prod-vX.Y.Z`) on that SHA.

## 5. Phase 3 — PROD SQL migrations (before promotion)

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

## 6. Phase 4 — Stage and verify the web/API pair

1. Stage both Vercel Production builds from the exact tagged `main` SHA with domains unassigned (`vercel --prod --skip-domain` for API and web). Record both Vercel project IDs and staged deployment IDs, the app SHA, config revision, PROD Supabase identity and verified migration state.
2. In a fresh browser without a Vercel session, verify both staged candidate URLs require Vercel protection (unauthenticated requests are denied).
3. Verify the staged API responds `200` on `GET /health` and `GET /health/database`, and `401` on unauthenticated `GET /v1/me/context`.
4. Verify the **exact staged web build reaches the exact staged API build** (not the previous live API) using its release configuration (`NEXT_PUBLIC_API_URL` and server-only bypass): correlate the synthetic browser action with a request in the intended API deployment's logs without collecting credentials or request bodies.
5. Run one synthetic owner sign-in and member create/reload check on the staged pair using owned test fixtures; inspect web and API logs for errors.

For every staged and live smoke: confirm the signed-in Owner sees the expected organization and site, use a unique synthetic label with no real personal or financial data, never trigger a real settlement or outbound customer communication, keep provider credentials and app tokens out of evidence, and record deployment IDs, fixture IDs and pass/fail results in the GitHub Release description. Stop on an unexpected target, access failure, missing or duplicate write, wrong organization or unexplained service error.

### Clock data checks

Run both checks during each release, and after a DEV deployment or database upgrade.

- **Database:** `verify-api-runtime.mjs` compares the [shared clock table](../../scripts/db/morocco-clock.json) inside its read-only transaction and prints one `Morocco clock check` line, also added to the GitHub job summary. Before PostgreSQL 17.11 a difference is only reported. From `server_version_num` 170011 it fails the command, which stops the release before any Vercel deployment. Upgrading an environment therefore makes the check blocking there without a setting to change.
- **Hosted Node.js:** each web and API server logs its versions once at start-up, as `gymtrack.web.runtime.versions` and `gymtrack.api.runtime.versions` in the Vercel runtime logs. Require `node` 24.20.0 or later and `tz` 2026c or later on both, and record them in the release record. Nothing is exposed on a public address. No script reads these logs, so this is an operator check:
  - Manual rollout: read the staged deployments' logs after the staged smoke and do not promote an older version.
  - Automated `main` rollout: the [automated release](#automated-release) promotes without pausing. Read the logs right after deployment and, on an older version, roll back as in [failure and containment](#8-failure-and-containment). That restores the previous release; it does not correct its times.
  - Vercel chooses the minor version: redeploy once it offers a corrected one.

## 7. Phase 5 — Promote and run live smoke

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

## 8. Failure and containment

Stop further mutation immediately on any unexpected result:

| Failure | Required action |
|---|---|
| CI, build, or staged smoke fails | Stop before promotion. Confirm both live domains still serve their baseline IDs. If SQL already ran, confirm the still-served API works against the new schema. |
| Only one domain moved or live smoke fails | Pause immediately. Record which deployment IDs actually serve traffic. Roll back only through Vercel ([instant rollback](https://vercel.com/docs/instant-rollback) or `vercel promote` to a prior deployment ID) to a prior pair whose baked config and code remain compatible with the current schema and credentials; Vercel rollback does **not** undo SQL or reverse Supabase migrations. After any rollback, recheck that auto-assign stayed OFF on both projects, confirm `/health/database` and `verify-api-runtime.mjs` still match the live ledger, and record the decision in the GitHub Release. |
| SQL fails before execution | Baseline is unchanged. Fix the cause, re-read baseline, and retry the reviewed candidate. |
| Uncertain SQL history recording | **Never replay SQL blindly.** Inspect live ledger, schema, and last committed step. Reconcile before marking history or authoring a forward fix. |
| Data corruption or tenant isolation failure | Restrict access, stop writes, preserve evidence, and escalate to the owner before any repair or restore. |

## 9. Phase 6 — GitHub-only release record

Write one secret-free release record per release directly into the **GitHub Release description** on the `prod-v*` tag (using the [release record template](release-record.md)) and post a link to it on the release PR.

- **GitHub only:** Do not create or maintain a parallel `.factory/` rollout ledger or commit operational receipts into the repository.
- Include: owner authorization note, release PR link, source `develop` SHA + CI link, merged `main` SHA + protected CI link, `prod-v*` tag, config SHA, starting and ending SQL versions with checksums and receipt timestamp, before/after web & API deployment IDs, staged smoke result, live public + authenticated smoke results, and any stop/recovery actions.

## Detailed companion guides

- [Main release gate](main-release-gate.md) — CI workflow and tag rules
- [Database release](database-release.md) — credential separation, target/creator guards, and SQL recovery
- [Vercel controls](vercel-controls.md) — project settings, staging, and rollback semantics
- [Release record template](release-record.md) — fillable template for the GitHub Release description
