# Production release record

One record per release, in the **GitHub Release description** on its `prod-v*` tag, linked from the `develop` → `main` pull request. Keep credentials, keys and tokens out of it, and keep no second copy in the repository.

## Automated release

The `publish` step writes the record from what its own attempt did. After a retry it can look complete and still be wrong. Editing it is a release write: without authority, report the corrections instead. Do not fill in the template below.

1. **List every attempt** of the `main` run and what each one did ([command](rollout.md#read-only-commands)). For a release that finished on its first attempt, comparing the record with that log and the [completion checklist](rollout.md#completion-checklist) is enough.
2. **Correct the generated tables** where a retry changed their meaning:

   | Field | What a retry can print | Correct value |
   |---|---|---|
   | Web and API baseline | The new builds | The builds that served before any domain moved, from the earliest `check` line that lists them. Never the baseline of an already-live retry |
   | Staged and promoted IDs | `unknown` | The IDs from the `promote` line of the attempt that moved the domains. If that step failed after the move, the line does not exist: use the `stage` line and [prove the builds](rollout.md#prove-the-live-builds) |
   | Verified PROD project | The PROD project, even when this attempt checked no database | Keep it only if a `migrate` line or an `OK` for "Database and migrations" in a readiness check proves the target. Otherwise "not verified" |
   | Starting ledger head | `unknown`, or the version after the first attempt | The ledger version in the readiness table of the first attempt |
   | Applied boundary | `unknown` | The version in the `migrate` line, confirmed by a new readiness check |
   | Pending SQL applied | "None (already at boundary)" | Everything the whole release applied: the manifest entries after the starting head, up to the boundary. Their checksums are the reviewed ones, not proof of what ran |
   | Receipt | "N/A (0 pending)" | The logs do not show the receipt name. If an earlier attempt applied SQL, write "not available" |
   | Runtime verification | "Passed", even with an empty catalog version | Passed only if a `migrate` line or a new readiness check proves it for that boundary. Otherwise "not verified" |

   "None" is correct only when no attempt applied SQL. Never invent a receipt, a checksum or a result. Keep the generated change notes.
3. **Add** a section below the generated text:

   ```markdown
   ## Operator notes

   - Authorized by, date and scope:
   - Release pull request, tested develop SHA and its run:
   - Review, or the exact exception and who granted it:
   - Attempts, what each one did, the step that failed, and recovery:
   - Source of each live and previous build ID (attempt and line, or Vercel):
   - Corrected fields, and items that stay unverified:
   - Independent live checks and time (UTC):
   - Node.js and time zone data versions, web and API:
   - Steps outside the job (bucket, Auth hook): done with proof, open, or N/A:
   - Not tested: signed-in use, email delivery, backup restore
   ```

   ```bash
   gh release view <tag> --repo gymtracksaas/gymsas --json body --jq .body > notes.md
   # edit notes.md, then:
   gh release edit <tag> --repo gymtracksaas/gymsas --notes-file notes.md
   ```

4. **Link** the GitHub Release in a comment on the release pull request.

If the tag exists without a GitHub Release, pass the [already-live check](rollout.md#already-live-check) first, then [publish only](rollout.md#before-any-rerun). A record that you create yourself follows the same rules.

## Manual release template

Only for a [manual release](emergency-recovery.md#manual-release). Copy everything below into the GitHub Release. Write `N/A` with a reason when a field does not apply, and leave no blank cells. Related guides: [CI and merge rules](../ci-cd.md), [migration guidance](../database-migrations.md), [delivery configuration](../delivery.md), [app environment registry](../environments.json).

### How to use the decision gates

Each section has a record to fill and a gate to decide. A gate ends in `GO`, `STOP`, or a named branch. Work top to bottom. If a gate is `STOP`, do not continue to promotion. Record the reason and the action taken. Blast radius and configuration/database compatibility are the two gates that decide whether a release can reach customers at all.

### 1. Release identity

| Field | Value |
|---|---|
| Release tag (`prod-v*`) | _[fill]_ |
| Release owner | _[fill]_ |
| Planned window (UTC) | _[fill]_ |
| Release PR (`develop` → `main`) | _[fill]_ |
| Reviewer or owner rollout sign-off | _[fill]_ |
| Source `develop` SHA reviewed | _[fill]_ |
| GitHub Actions full-run evidence for the source SHA | _[fill link]_ |
| Merged `main` SHA | _[fill]_ |
| Protected `main` CI (`GymTrack release` / `release-gate`) result for the `main` SHA | _[fill link]_ |
| Protected tag and tagged SHA | _[fill]_ |
| Config revision SHA | _[fill]_ |
| App commit SHA built into both deployments | _[fill]_ |

- [ ] The source SHA, reviewer and CI links match the exact release pull request.
- [ ] The protected CI set is complete and terminal-success for the merged `main` SHA.
- [ ] The protected tag points at that `main` SHA and has not moved.

Gate: `GO` to section 2 only when all three boxes are checked.

### 2. Blast radius

Record what this release touches. Production custom domains (`www.gymtrack.space`, `api.gymtrack.space`) are public; staged candidate URLs remain protected.

| Surface | Current target | Candidate | Operator verified |
|---|---|---|---|
| Web production domain | _[fill]_ | _[fill]_ | _[ ]_ |
| API production origin | _[fill]_ | _[fill]_ | _[ ]_ |
| Web Vercel project ID | _[fill]_ | _[fill]_ | _[ ]_ |
| API Vercel project ID | _[fill]_ | _[fill]_ | _[ ]_ |
| Supabase PROD project identity | _[fill]_ | _[fill]_ | _[ ]_ |
| Auth callbacks, API origin and CORS | _[fill]_ | _[fill]_ | _[ ]_ |
| Database and storage touched | _[fill]_ | _[fill]_ | _[ ]_ |
| Vercel auto-assign on `main` | OFF | OFF | _[ ]_ |

- [ ] Both web and API are in scope for staging, promotion and smoke. A release that changes only one still proves the paired build.
- [ ] Staged candidate URLs are protected on both projects; production custom domains enforce application authentication (`401` / `307`).
- [ ] The smoke uses only team-owned test data in the single PROD database.
- [ ] Any change to config, SQL, or a domain target after this point invalidates the recorded starting state.

Gate: `GO` when the recorded blast radius matches the approved scope and auto-assign is OFF on both projects. `STOP` if a surface is unverified or auto-assign is enabled.

### 3. Configuration and database compatibility

#### Configuration

| Field | Value |
|---|---|
| Config revision SHA | _[fill]_ |
| PROD target mapping verified | _[fill]_ |
| DEV target still distinct from PROD | _[fill]_ |
| API protection bypass location (server config only) | _[fill]_ |
| Migration credential holder (migration operator only) | _[fill]_ |

- [ ] The PROD config source and the values actually used at build and runtime are the same.
- [ ] DEV and PROD targets are distinct, and callbacks, API origin and CORS match the release domains.
- [ ] The database runtime role is restricted. Migration credentials and the bypass are absent from browser code and from this record.

#### Database

| Field | Value |
|---|---|
| Observed starting migration state | _[fill]_ |
| Expected starting state from the record | _[fill]_ |
| Migration versions and checksums, in order | _[fill]_ |
| Applied commit and receipt | _[fill]_ |
| DEV + disposable PG validation | _[fill]_ |
| Local `pg_dump` before high-risk SQL (if applicable) | _[fill or N/A]_ |
| Restricted runtime verification (`verify-api-runtime.mjs`) | _[fill]_ |
| Authorized migration identity | _[fill]_ |

- [ ] Pending SQL was computed from the live PROD ledger vs. tagged `supabase/migrations/manifest.json` (never from the latest MR diff alone).
- [ ] The observed starting state matched immediately before any SQL ran.
- [ ] Routine compatible migrations passed DEV Supabase + disposable PostgreSQL 17 CI (`pnpm test:database`); any destructive/locking SQL had a local `pg_dump` taken beforehand.
- [ ] Private deployments pointed at PROD used only team test data. Destructive tests were rehearsed outside PROD.

#### Compatibility decision

- [ ] First release. No version serves customers, so no old-client compatibility window is needed.
- [ ] A version already serves customers. The existing API works with the changed schema and with rows the candidate writes.
- [ ] Compatible changes were applied before the code switch. Removals are scheduled for a later release after old writers stop.
- [ ] Lock and backfill impact was checked. If the change can block live traffic beyond the agreed window, a reviewed maintenance procedure and write containment are in place.

Gate: `GO` to staging when config matches, DEV + disposable PG validation passed (with local `pg_dump` for any destructive/locking SQL), and the observed schema is suitable for the candidate. If migrations are required, complete authorized execution and verify the resulting schema, history, and `verify-api-runtime.mjs` before dependent smoke. `STOP` if the state drifted or a breaking schema change has no containment plan.

### 4. Dual deployment IDs

Web and API are separate Vercel projects. Each is staged as a Production deployment from the approved SHA and config, with the production domains left unassigned on the candidates. Record both deployment IDs separately. Promotion moves them one at a time.

| Field | Web | API |
|---|---|---|
| Vercel project ID | _[fill]_ | _[fill]_ |
| Staged Production deployment ID | _[fill]_ | _[fill]_ |
| Source SHA of the staged build | _[fill]_ | _[fill]_ |
| Config revision used by the build | _[fill]_ | _[fill]_ |
| Production domain assigned to candidate before promotion | _[fill: none]_ | _[fill: none]_ |
| API the staged web actually calls | _[fill]_ | n/a |
| Approved promotion target ID | _[fill]_ | _[fill]_ |
| Deployment ID serving the domain after promotion | _[fill]_ | _[fill]_ |

- [ ] Both staged deployment IDs are recorded before any promotion. Verify team sign-in and unauthorized denial on both candidate endpoints before using PROD fixtures.
- [ ] Before either promotion, the exact staged web ID completed the smoke against the exact staged API ID using the web build's intended release configuration. Attach the routing evidence and confirm both production domain targets stayed unchanged.
- [ ] Both recorded IDs are staged Production deployments. Promote those same IDs after the gate passes.

Gate: `GO` when the exact pair passes with the intended routing before either domain moves. `STOP` if the smoke reaches the previous API or depends on a differently configured web build.

### 5. First release with no prior build

- [ ] An eligible previous web and API build exists. Record the rollback IDs and their config and schema compatibility below.
- [ ] No eligible previous build exists. Treat this as the first-release case.

If there is no prior build:

- [ ] Production domains stay team-only until the pair passes the live smoke.
- [ ] There is no instant domain rollback. Stop affected writes and use the rehearsed maintenance path.
- [ ] A correction goes through the same review, CI and staging gates as the original candidate. It gets a new tag, never a moved one.
- [ ] The containment action, elapsed time and data impact are recorded in section 7.

If a prior build exists:

| Rollback target | Deployment ID | Config still valid | Works with current schema and data |
|---|---|---|---|
| Web | _[fill]_ | _[ ]_ | _[ ]_ |
| API | _[fill]_ | _[ ]_ | _[ ]_ |

Gate: `GO` to promotion only when a containment path is recorded. `STOP` when no rollback target exists and the team-only access or maintenance path is not verified.

### 6. Promotion and partial promotion

Record the domain targets before promotion. Web and API move separately.

| Domain | Target before promotion | Intended target | Target after promotion |
|---|---|---|---|
| Web | _[fill]_ | _[fill]_ | _[fill]_ |
| API | _[fill]_ | _[fill]_ | _[fill]_ |

- [ ] The recorded targets still match the live domains immediately before promotion.
- [ ] Order chosen. API first only if the old web, including already-open tabs, works with the new API. Otherwise use the reviewed maintenance procedure.
- [ ] First release keeps both domains team-only while the two builds move.
- [ ] Each promotion is confirmed against its recorded deployment ID.

Partial promotion or failed live smoke:

- [ ] Pause. Do not promote the second build until the first is understood.
- [ ] Record which builds actually serve traffic and on which domain.
- [ ] Restore the previous compatible web/API combination if its config and credentials still work against the current schema and data.
- [ ] If no compatible order exists, use the reviewed maintenance procedure.
- [ ] Verify both domains and repeat the smoke after recovery.

Gate: `GO` only when both domains serve the approved pair. `STOP` on a partial move, a failed smoke, or a mismatch between served ID and record.

### 7. Containment

Stop conditions: a failed CI or staged smoke, a partial promotion, a failed live smoke, an uncertain migration result, data corruption, or a tenant isolation failure.

- [ ] Stop before promotion when CI, build or staged smoke fails. Confirm the live domains stayed put. If SQL ran, confirm any existing live API still works against the resulting schema.
- [ ] On an uncertain migration result, stop affected writes and inspect the migration history, schema and last successful step before deciding to resume or fix forward.
- [ ] On data corruption or a tenant isolation failure, close affected access, stop writes and preserve evidence. Assess the affected records before repair or restore.
- [ ] A PROD restore records the downtime and how later writes are reconciled. Storage objects have a separate recovery where used.
- [ ] A Vercel rollback target was checked for compatibility before promotion, including its earlier config.

| Action taken | Time (UTC) | Owner | Result |
|---|---|---|---|
| _[fill]_ | _[fill]_ | _[fill]_ | _[fill]_ |

Gate: containment is complete when access is restricted, writes are stopped where needed, and evidence is preserved. Do not retry promotion until the cause is understood.

### 8. Verification and acceptance

- [ ] Both production domains serve the approved deployment IDs recorded in section 4.
- [ ] Live public checks passed (`/` 200, `/health` 200, `/health/database` 200, `/v1/me/context` 401, `/dashboard/members` 307 to `/login`).
- [ ] Authenticated team sign-in and synthetic member create/reload smoke passed on `https://www.gymtrack.space/`.
- [ ] If membership or payment recording changed, the affected path was smoked with owned fixtures.
- [ ] Web and API error output was inspected during the smoke.
- [ ] Migration result and `verify-api-runtime.mjs` passed for the exact applied boundary before dependent smoke.
- [ ] No unapproved build, domain target, or config revision is serving traffic.

| Check | Evidence link | Result |
|---|---|---|
| Web domain deployment ID | _[fill]_ | _[ ]_ |
| API domain deployment ID | _[fill]_ | _[ ]_ |
| Live public endpoints & auth boundaries (200/401/307) | _[fill]_ | _[ ]_ |
| Authenticated team sign-in and synthetic smoke | _[fill]_ | _[ ]_ |
| Error inspection | _[fill]_ | _[ ]_ |

### Operator decision checklist

Quick reference for the release owner. Each item points to the section that holds its evidence.

- [ ] Release identity and CI match the exact candidate (1). No match, stop.
- [ ] Blast radius is approved and Vercel auto-assign is OFF on `main` (2). Unverified surface or enabled auto-assign, stop.
- [ ] Config matches the release and the database is ready for staging (3). Drift or failed runtime contract, stop.
- [ ] Both staged deployment IDs are pinned and the web/API pair was proven together (4). Missing proof, stop.
- [ ] A containment path exists, with rollback IDs or the first-release maintenance path (5). No path, stop.
- [ ] Domain targets match the record immediately before promotion (6). Mismatch, stop.
- [ ] Both domains serve the approved pair after promotion. Partial move or failed smoke, go to containment (7).
- [ ] Live smoke, access checks and error inspection pass (8). Otherwise contain and record.
- [ ] Final decision recorded with owner, time and evidence.

### Final decision

| Field | Value |
|---|---|
| Release owner | _[fill]_ |
| Decision time (UTC) | _[fill]_ |
| Decision | _[fill: complete / stopped / recovered]_ |
| Stop or recovery actions | _[fill]_ |
| Outstanding gaps | _[fill]_ |

A release is complete only when both domains serve the approved pair, live public and authenticated smoke pass, and no containment action is open. A stopped or recovered release stays recorded with its evidence in the GitHub Release description.
