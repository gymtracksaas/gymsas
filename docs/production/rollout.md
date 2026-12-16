# Production rollout runbook

Authoritative end-to-end procedure for rolling out a reviewed Gymtrack revision to production (`www.gymtrack.space`, `api.gymtrack.space`, and the single PROD Supabase project).

## 1. Authorization model ("One OK" & CircleCI `main` CD)

Production releases start **only** when a Maintainer merges a validated `develop` revision into protected `main` (push-blocked on GitLab) or explicitly authorizes a manual operator rollout.

### Automated CircleCI `main` rollout (default path)

Merging `develop → main` triggers CircleCI (`protected-branch-validation` in [.circleci/config.yml](../../.circleci/config.yml)) via a `main`-only GitLab webhook (`push_events_branch_filter = main`, tags/MRs disabled) and CircleCI trigger filter (`push` + `main` + empty tag):

1. **Validation (`validation-gate`):** Runs unskipped `web-validation`, `api-unit-validation`, `api-e2e-validation`, `delivery-validation` (contract, `lint:tests`, `knip`, `test:delivery`, migration history), `database-validation` (isolated PG 17 RLS), and `member-browser-validation` (4 shards) with zero hosted credentials and zero caches.
2. **Serialized rollout lock (`prod-rollout`, `serial-group: gymtrack-prod-release`):** Wraps the three production rollout jobs below in one CircleCI job group so overlapping `main` pushes queue FIFO and never interleave SQL apply, Vercel staging, or promotion.
3. **Tag & PROD SQL (`prod-tag-and-sql`, context `gymtrack-prod-release`):** Computes/creates the next immutable `prod-vX.Y.Z` tag via [prod-rollout.mjs](../../scripts/delivery/prod-rollout.mjs), runs locked CI SQL apply via [manual-prod.mjs](../../scripts/db/manual-prod.mjs) (`--ci-apply`, which verifies target/creator/TLS/checksums and refuses destructive DDL automatically), and verifies `gymtrack_runtime` via [verify-api-runtime.mjs](../../scripts/db/verify-api-runtime.mjs).
4. **Stage & Smoke (`prod-stage-and-smoke`):** Confirms `autoAssignCustomDomains === false` and zero deploy hooks on both Vercel projects, records baseline IDs, stages API & Web (`vercel deploy --prod --skip-domain`), and runs staged protection + public + authenticated synthetic Owner smoke before any domain moves. Deploy and promote run with stdin closed and update notifications disabled to prevent interactive prompts.
5. **Promote & Record (`prod-promote-and-record`):** Re-checks baseline IDs, promotes API then Web sequentially, verifies both custom domain aliases (`api.gymtrack.space`, `www.gymtrack.space`), runs live public + authenticated smoke, and publishes the secret-free release record to the **GitLab Release** on `prod-vX.Y.Z`.

Follow the CircleCI jobs and verify the resulting release record for the exact merged SHA. For destructive or locking SQL blocked by `--ci-apply`, or for authorized manual recovery, use the supervised operator commands below after confirming the automated rollout is no longer running.

Once authorized for a manual release, the rollout agent acts as an authorized team operator and executes **end-to-end without repeated confirmation prompts**:

- Reads the approved local PROD env file as data via Node env-file support (never sources, prints, logs, or commits credentials or env values).
- Executes merge, CI verification, tagging, PROD SQL migration, Vercel staging, staged smoke, promotion, live public + authenticated smoke, and GitLab Release recording in order.
- **Stops immediately** only on a real failure, an unexplained state mismatch, or a change to the approved candidate SHA, config SHA, or SQL scope.

### Hard gates vs. operating policy

| Gate | Rule |
|---|---|
| Exact candidate & CI | **Hard gate.** Exact `develop` source SHA must pass unskipped full GitHub Actions validation on the approved managed runner (`pnpm ci:run --watch`). Exact merged `main` SHA must pass CircleCI `protected-branch-validation` through `validation-gate`. |
| Immutable `prod-v*` tag | **Hard gate.** Protected tag on the exact merged `main` SHA after `main` CI passes. Never move or reuse a tag. |
| Vercel auto-assign OFF | **Hard gate before merge.** Verify automatic production domain assignment is OFF on both web and API Vercel projects before merging `develop` → `main`. |
| Target, creator & checksums | **Hard gate.** Verified PROD Supabase target, creator contract, live baseline match, and registered SQL checksums before any DB write. |
| Runtime privilege contract | **Hard gate.** Verify restricted `gymtrack_runtime` via `verify-api-runtime.mjs --catalog-version=<boundary>` after SQL apply. |
| Staged web → staged API | **Hard gate.** Before promotion, prove the exact staged web deployment talks to the exact staged API deployment. |
| Live public + authenticated smoke | **Hard gate for completion.** Verify both served deployment IDs, public health/auth boundaries, and one authenticated synthetic member journey after promotion. |
| Owner review sign-off | **Operating policy.** When working solo, the owner's explicit rollout authorization in the conversation serves as release sign-off; record it in the release record without fabricating a separate human reviewer. |
| Supabase Free Tier backup policy | **Operating policy.** PROD runs on Supabase Free Tier (no managed PITR). Routine compatible migrations rely on DEV Supabase validation plus isolated PostgreSQL 17 CI (`pnpm test:database`). For destructive, locking, or high-risk SQL, take a local `pg_dump` to a private operator directory before applying. |
| Public custom domains | **Operating policy.** `www.gymtrack.space` and `api.gymtrack.space` are intentionally public. Staged candidate URLs stay protected; production custom domains are verified for public `200` on `/` and `/health*` plus application auth enforcement (`401` / `307`). |

## 2. Phase 0 — State-first reconciliation (mandatory before any write)

Before mutating Git, SQL, or Vercel, observe and record the live state:

1. **Git refs & CI:** Record live `origin/develop` SHA, `origin/main` SHA, latest `prod-v*` tag, and the release MR state.
2. **Vercel state:** Query both Vercel projects (web and API) to confirm:
   - Automatic production domain assignment is **OFF** on `main`.
   - Currently serving deployment IDs on `www.gymtrack.space` and `api.gymtrack.space` (these are the rollback baseline).
3. **Live PROD SQL baseline:** Read the live migration ledger on PROD and diff it against the candidate's `supabase/migrations/manifest.json`. **Always compute pending SQL from the live PROD ledger vs. the tagged manifest — never from the latest MR diff alone.**
4. **Select the entry path:**
   - **Path A (Normal release):** `develop` is ahead of `main` and domains serve the previous release → proceed from Phase 1.
   - **Path B (Already merged on `main`):** `main` already has the approved SHA and domains still serve the previous release → skip Phase 1 and start at Phase 2.
   - **Path C (Incomplete / partial rollout):** One or both domains already serve the new SHA while SQL is pending, or only one domain moved → **do not run blind retries**. If SQL is pending for an already-serving build, immediately complete Phase 3 (SQL apply + runtime verification), then verify both domains and complete Phase 5 (live smoke) and Phase 6 (release record). If only one domain moved, follow Section 8 before promoting the second.

## 3. Phase 1 — Pre-merge gate and merge (`develop` → `main`)

1. Verify unskipped full GitHub Actions validation succeeded for the exact `develop` source SHA (`pnpm ci:run --watch`), confirming attempt 1 and zero skipped jobs.
2. Confirm Vercel auto-assign is OFF on both web and API projects and no competing deploy hook or branch trigger will auto-publish `main`.
3. Open or update the `develop` → `main` release MR, record the source SHA, config SHA, and pending SQL list, and merge into `main`.
4. Confirm both production domains still serve their recorded baseline deployment IDs after the merge.

## 4. Phase 2 — Post-merge `main` CI and protected tag

1. Verify the completed CircleCI `validation-gate` and its required jobs for the **exact merged `main` SHA** using the [main release gate](main-release-gate.md#3-merged-main-ci). The automated workflow continues into tagging and rollout after this gate. Steps 2 and 3 apply to authorized manual operation.
2. Confirm the `prod-v*` protected tag rule is active on GitLab and triggers no CI or Vercel deployment.
3. Verify any tag already created by CircleCI points to the exact merged `main` SHA. If no tag was created for this release, create and push the next immutable annotated tag (`prod-vX.Y.Z`) on that SHA.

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
   Confirm non-superuser, no `BYPASSRLS`, forced/effective RLS across all business/private tables, and exact column-scoped `SELECT` contract.

## 6. Phase 4 — Stage and verify the web/API pair

1. Stage both Vercel Production builds from the exact tagged `main` SHA with domains unassigned (`vercel --prod --skip-domain` for API and web). Record both Vercel project IDs and staged deployment IDs, the app SHA, config revision, PROD Supabase identity and verified migration state.
2. In a fresh browser without a Vercel session, verify both staged candidate URLs require Vercel protection (unauthenticated requests are denied).
3. Verify the staged API responds `200` on `GET /health` and `GET /health/database`, and `401` on unauthenticated `GET /v1/me/context`.
4. Verify the **exact staged web build reaches the exact staged API build** (not the previous live API) using its release configuration (`NEXT_PUBLIC_API_URL` and server-only bypass): correlate the synthetic browser action with a request in the intended API deployment's logs without collecting credentials or request bodies.
5. Run one synthetic owner sign-in and member create/reload check on the staged pair using owned test fixtures; inspect web and API logs for errors.

For every staged and live smoke: confirm the signed-in Owner sees the expected organization and site, use a unique synthetic label with no real personal or financial data, never trigger a real settlement or outbound customer communication, keep provider credentials and app tokens out of evidence, and record deployment IDs, fixture IDs and pass/fail results in the GitLab Release description. Stop on an unexpected target, access failure, missing or duplicate write, wrong organization or unexplained service error.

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
| Only one domain moved or live smoke fails | Pause immediately. Record which deployment IDs actually serve traffic. Roll back (`vercel rollback`) only to a prior pair whose baked config and code remain compatible with the current schema and credentials; remember Vercel rollback does **not** undo SQL. After any rollback, recheck that auto-assign stayed OFF on both projects. |
| SQL fails before execution | Baseline is unchanged. Fix the cause, re-read baseline, and retry the reviewed candidate. |
| Uncertain SQL history recording | **Never replay SQL blindly.** Inspect live ledger, schema, and last committed step. Reconcile before marking history or authoring a forward fix. |
| Data corruption or tenant isolation failure | Restrict access, stop writes, preserve evidence, and escalate to the owner before any repair or restore. |

## 9. Phase 6 — GitLab-only release record

Write one secret-free release record per release directly into the **GitLab Release description** on the `prod-v*` tag (using the [release record template](release-record.md)) and post a link to it on the release MR.

- **GitLab only:** Do not create or maintain a parallel `.factory/` rollout ledger or commit operational receipts into the repository.
- Include: owner authorization note, release MR, source `develop` SHA + CI link, merged `main` SHA + protected CI link, `prod-v*` tag, config SHA, starting and ending SQL versions with checksums and receipt timestamp, before/after web & API deployment IDs, staged smoke result, live public + authenticated smoke results, and any stop/recovery actions.

## Detailed companion guides

- [Main release gate](main-release-gate.md) — CI workflow and tag rules
- [Database release](database-release.md) — credential separation, target/creator guards, and SQL recovery
- [Vercel controls](vercel-controls.md) — project settings, staging, and rollback semantics
- [Release record template](release-record.md) — fillable template for the GitLab Release description
