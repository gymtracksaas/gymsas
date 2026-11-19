# Production release record

One record per release. Copy this template into the release evidence linked from the MR. Keep detailed operational evidence in an access-controlled record. Write `N/A` with a reason when a field does not apply. Leave no blank cells in the tables. Keep credentials, keys and tokens out of the record. This is a fillable template, not a completed release.

The flow follows the first production release specification in `docs/production-release-spec.md`. Related guides: [CI and merge rules](../agents/git-ci-shipping.md), [migration guidance](../database-migrations.md), [delivery configuration](../simple-delivery.md), [environment registry](../environments.md).

## How to use the decision gates

Each section has a record to fill and a gate to decide. A gate ends in `GO`, `STOP`, or a named branch. Work top to bottom. If a gate is `STOP`, do not continue to promotion. Record the reason and the action taken. Blast radius and configuration/database compatibility are the two gates that decide whether a release can reach customers at all.

## 1. Release identity

| Field | Value |
|---|---|
| Release tag (`prod-v*`) | _[fill]_ |
| Release owner | _[fill]_ |
| Planned window (UTC) | _[fill]_ |
| Release MR | _[fill]_ |
| Reviewer (not the author) | _[fill]_ |
| MR source SHA reviewed | _[fill]_ |
| CircleCI evidence for the source SHA | _[fill link]_ |
| Merged `main` SHA | _[fill]_ |
| Protected CircleCI result for the `main` SHA | _[fill link]_ |
| Protected tag and tagged SHA | _[fill]_ |
| Config revision SHA | _[fill]_ |
| App commit SHA built into both deployments | _[fill]_ |

- [ ] The source SHA, reviewer and CI links match the exact MR.
- [ ] The protected CI set is complete and terminal-success for the merged `main` SHA.
- [ ] The protected tag points at that `main` SHA and has not moved.

Gate: `GO` to section 2 only when all three boxes are checked.

## 2. Blast radius

Record what this release can touch. The first release keeps customer access closed, so an unexpected reach is a stop condition.

| Surface | Current target | Candidate | Owner verified |
|---|---|---|---|
| Web production domain | _[fill]_ | _[fill]_ | _[ ]_ |
| API production origin | _[fill]_ | _[fill]_ | _[ ]_ |
| Web Vercel project ID | _[fill]_ | _[fill]_ | _[ ]_ |
| API Vercel project ID | _[fill]_ | _[fill]_ | _[ ]_ |
| Supabase PROD project identity | _[fill]_ | _[fill]_ | _[ ]_ |
| Auth callbacks, API origin and CORS | _[fill]_ | _[fill]_ | _[ ]_ |
| Database and storage touched | _[fill]_ | _[fill]_ | _[ ]_ |
| Customer access | closed | _[fill: must stay closed]_ | _[ ]_ |

- [ ] Both web and API are in scope for staging, promotion and smoke. A release that changes only one still proves the paired build.
- [ ] Team-only protection is configured on both projects and covers generated deployment URLs and production domains. Record checks on any currently serving endpoints and test the candidate endpoints after staging.
- [ ] The smoke uses only team-owned test data in the single PROD database.
- [ ] No customer admission, public launch, or unattended publishing is part of this release.
- [ ] Any change to config, SQL, or a domain target after this point invalidates the recorded starting state.

Gate: `GO` when the recorded blast radius matches the approved scope. `STOP` and re-scope if customer access is open, a surface is unverified, or the release includes work outside the approved flow.

## 3. Configuration and database compatibility

### Configuration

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

### Database

| Field | Value |
|---|---|
| Observed starting migration state | _[fill]_ |
| Expected starting state from the record | _[fill]_ |
| Migration versions and checksums, in order | _[fill]_ |
| Applied commit and receipt | _[fill]_ |
| Backup or PITR available | _[fill]_ |
| Restore proof and measured recovery time | _[fill]_ |
| Fresh recovery point for this release (if SQL runs) | _[fill]_ |
| Authorized migration identity | _[fill]_ |

- [ ] The observed starting state matches the recorded state before any SQL runs. If it changed, the release paused and the difference was reconciled.
- [ ] The sequence was rehearsed against the observed baseline in a disposable environment.
- [ ] Restore was proven and the possible data loss was recorded before the first release.
- [ ] Private deployments pointed at PROD used only team test data. Destructive tests and restores were rehearsed outside PROD.

### Compatibility decision

- [ ] First release. No version serves customers, so no old-client compatibility window is needed.
- [ ] A version already serves customers. The existing API works with the changed schema and with rows the candidate writes.
- [ ] Compatible changes were applied before the code switch. Removals are scheduled for a later release after old writers stop.
- [ ] Lock and backfill impact was checked. If the change can block live traffic beyond the agreed window, a reviewed maintenance procedure and write containment are in place.

Gate: `GO` to staging when config matches, recovery is proven, and the observed schema is suitable for the candidate. If migrations are required, complete authorized execution and verify the resulting schema and history before dependent smoke. `STOP` if the state drifted, restore is unproven, or a breaking schema change has no containment plan.

## 4. Dual deployment IDs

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
- [ ] The staged web was tested against the staged API, not only against the current live API. The routing evidence is attached.
- [ ] If staging needed a differently configured web build, it is labeled rehearsal and the release artifact was verified with its intended routing.
- [ ] Promotion used the staged Production artifacts. A preview promotion can rebuild with different settings and is not the tested artifact.

Gate: `GO` when both IDs are pinned and the pair was proven together. `STOP` if only one build was tested or the web routing was never proven.

## 5. First release with no prior build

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

## 6. Promotion and partial promotion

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

## 7. Containment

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

## 8. Verification and acceptance

- [ ] Both production domains serve the approved deployment IDs recorded in section 4.
- [ ] Sign-in and the short smoke passed on the real address, with a team-owned fixture added and confirmed after reload.
- [ ] If membership or payment recording changed, the affected path was smoked with owned fixtures.
- [ ] Unauthorized access to web and direct API was denied on the production domains.
- [ ] Web and API error output was inspected during the smoke.
- [ ] Migration result was verified before any smoke that depends on the new schema.
- [ ] No unapproved build, domain target, or config revision is serving traffic.

| Check | Evidence link | Result |
|---|---|---|
| Web domain deployment ID | _[fill]_ | _[ ]_ |
| API domain deployment ID | _[fill]_ | _[ ]_ |
| Team sign-in and smoke | _[fill]_ | _[ ]_ |
| Unauthorized access denied | _[fill]_ | _[ ]_ |
| Error inspection | _[fill]_ | _[ ]_ |

## Operator decision checklist

Quick reference for the release owner. Each item points to the section that holds its evidence.

- [ ] Release identity and CI match the exact candidate (1). No match, stop.
- [ ] Blast radius is approved and customer access is closed (2). Open access or an unverified surface, stop.
- [ ] Config matches the release and the database is ready for staging (3). Drift or unproven restore, stop.
- [ ] Both staged deployment IDs are pinned and the web/API pair was proven together (4). Missing proof, stop.
- [ ] A containment path exists, with rollback IDs or the first-release maintenance path (5). No path, stop.
- [ ] Domain targets match the record immediately before promotion (6). Mismatch, stop.
- [ ] Both domains serve the approved pair after promotion. Partial move or failed smoke, go to containment (7).
- [ ] Live smoke, access checks and error inspection pass (8). Otherwise contain and record.
- [ ] Final decision recorded with owner, time and evidence.

## Final decision

| Field | Value |
|---|---|
| Release owner | _[fill]_ |
| Decision time (UTC) | _[fill]_ |
| Decision | _[fill: complete / stopped / recovered]_ |
| Stop or recovery actions | _[fill]_ |
| Outstanding gaps | _[fill]_ |

A release is complete only when both domains serve the approved pair, team-only access and the smoke pass, and no containment action is open. A stopped or recovered release stays recorded with its evidence. Hosted provider evidence is added by the owner.
