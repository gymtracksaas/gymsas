# Production database release (owner procedure)

**Status:** Owner-run procedure for the single PROD Supabase project. Written against `origin/develop` at `30257d45`; nothing in this document has been executed against PROD. The companion first-release specification owns the review, tag, Vercel staging and domain-promotion steps; this document owns the database steps and their evidence.

**Authority:** This is an owner procedure. Agents do not perform PROD SQL, provider operations, credential handling, hosted acceptance or release publication. The standing DEV authorization explicitly does not cover production. An agent may prepare and review this plan and disposable rehearsal evidence; only the owner may execute the steps below. A dashboard query, a browser session or a submitted organization/site ID is never database write authorization.

**Vocabulary:** the *baseline* is the observed live PROD state at the moment the release is opened. The *candidate* is the reviewed app/config/SQL tuple on the tagged `main` SHA. The *published tuple* is the observed pairing of target, app SHA, config SHA, schema prefix, catalog digest and deployment ID. One release and one published tuple at a time.

## Authority gates before any PROD database write

Stop before step 1 if any row is false. Record the evidence, not just the assertion.

| Gate | Evidence |
|---|---|
| DEV accepted and release record open | Issue/MR record naming the release owner, reviewed `main` SHA, protected tag, config revision and previous published tuple |
| Protected validation of the exact merged SHA | CircleCI `protected-branch-validation` job set, checkout SHA and GitLab pipeline/ref association per [Git/CI shipping](../agents/git-ci-shipping.md) |
| Independent exact-revision review | Reviewer and reviewed SHA per [REVIEW.md](../../REVIEW.md); merge itself is not acceptance |
| Target identity verified | PROD entry in [environment registry](../environments.json) independently verified against the active config repository and the live project; the registry currently marks PROD `verified: false` |
| Creator contract verified | Authorized read-only identity, role attributes, PostgreSQL major version and grantor observed and recorded; `scripts/db/prod-creator.json` is currently `verified: false` |
| Credentials separated and scoped | Distinct migration and runtime identities; deployment tokens scoped to protected jobs/environments; no credential in runtime config or release record |
| Recovery proven | Backup/PITR available, a restore rehearsed, RTO and potential data loss measured |
| Single controlled publisher | Merge and tag leave production domains untouched; competing auto-publish paths identified and denied; team-only access still enforced on both apps |

## 1. Record the baseline

Capture this before changing SQL, config or a domain target. Re-read it immediately before the first write; a changed value pauses the release and requires reconciliation.

| Item | What to observe | Record in the release record |
|---|---|---|
| Release identity | Release MR, reviewer, source SHA, merged `main` SHA, protected `prod-v*` tag, config SHA | Exact SHAs and tag; branch names are not release identity |
| Target identity | PROD project mapping from the registry and active config repository; API URL, Auth callbacks, API origin and CORS actually configured | Verified target identities; never infer a target from a credential name |
| Migration history | Ordered applied versions and checksums from the live history table; compare with `supabase/migrations/manifest.json` | Applied head, ordered versions/checksums, and which are pending |
| Schema and security snapshot | Business and private catalogs, grants, policies, FORCE RLS, effective RLS, runtime role attributes and memberships; use the reviewed read-only observation path | Snapshot digest and the exact applied catalog version |
| Creator identity | `current_user`/`session_user`, role attributes, server major version, bootstrap grantor | Contract fields and verification result; no credential values |
| Runtime identity | `gymtrack_runtime` attributes from the restricted-runtime observation (`scripts/db/verify-api-runtime.mjs --catalog-version=<applied>`) | Non-superuser, no BYPASSRLS, effective RLS, exact catalog version |
| Deployed pair | Current web and API deployment IDs and the domains they serve; which API the staged web actually calls | Previous published tuple and eligible rollback IDs |
| Recovery point | Latest backup/PITR position, proven restore, measured RTO and data-loss window | Timestamp and restore evidence |

The owner performs the live read-only observations through the approved migration-operator channel. Do not fabricate a catalog, copy a DEV receipt as PROD proof, or treat a recorded historical observation as a current audit. `scripts/db/check-history.mjs` proves that historical SQL and catalog bytes are unchanged in Git; it does not prove what is applied in PROD. The existing `verify-state.mjs` and target guard cannot currently be pointed at PROD because the PROD creator contract and registry entry are unverified; record that limitation and use the approved read-only path until they are reviewed.

**Exit gate:** baseline recorded, every value independently verified, and the baseline still matches at the moment of the first write.

## 2. Rehearse the migration before touching PROD

Prepare migration artifacts on the feature branch before freezing the release SHA. Generate and review catalogs with the feature branch's CircleCI `candidate-catalog` job, register migration hashes with `pnpm db:register`, and commit the reviewed artifacts according to the [migration guide](../database-migrations.md).

1. From the tagged release SHA, verify the committed SQL hashes and catalog artifacts against the release record. Restore or reconstruct the observed PROD baseline in a separate, authorized **disposable PostgreSQL 17** environment. Confirm its migration history and catalog match the recorded baseline before replaying the exact pending SQL in order. Compare the resulting catalog with the candidate's committed expectations and record the rehearsal evidence. If the candidate artifacts are missing or differ, stop and correct them through a new reviewed candidate and tag.

   Run `pnpm test:database` separately for regression coverage. It creates its own fresh test cluster and cannot replay migrations against the restored or reconstructed baseline.
2. For grants/RLS changes, destructive changes, data rewrites or DDL with material locks, rehearse the staged boundary and writer lock: confirm the applied history is a supported prefix, the writer-blocking lock is held through the configured migration, the lock wait fails rather than hangs, and the backfill is atomic with respect to legacy writers. Confirm which version is the compatibility boundary and which writer must be retired before it.
3. Exercise the candidate against the **same rehearsal database** with both the currently served application and the candidate application. The old app must keep working with the new schema and with rows the candidate writes. Do not treat a successful build or `/health` response as compatibility proof.
4. Rehearse recovery: interrupt a migration before SQL, simulate uncertain history recording after SQL, and simulate a failed verification. Use the provider-supported path to restore an actual PROD backup or recovery point into an authorized isolated target. Record the restore duration, estimated data-loss window and any differences from recovering PROD in place. Verify RLS, tenant isolation and saved-and-reloaded fixtures on the isolated target. Record the disposable SQL rehearsal and the backup restore as separate evidence.
5. Record the rehearsal environment, exact SQL/checksums, catalog artifacts, results and the recovery timings in the release record. A DEV rehearsal or a historical receipt does not satisfy this step.

**Exit gate:** rehearsal passes on the exact candidate bytes, and the release record states the compatibility boundary, writer-retirement condition and measured recovery numbers.

## 3. Keep credentials separate

| Identity | Scope and rule |
|---|---|
| Migration operator | `MIGRATION_DATABASE_URL` only, loaded as data into the approved operator process (Node `--env-file`). Confirms the verified session-pooler target, distinct from `DATABASE_URL`, via `scripts/db/assert-target.mjs`. Never source, print, commit or place it in app/web env, CI validation, a release record or a shell profile. |
| API runtime | `DATABASE_URL` with restricted `gymtrack_runtime`, API-only. It is not a migration credential: no superuser, no BYPASSRLS, RLS/FORCE RLS effective on business tables. Verify it against the applied catalog version. |
| Release/deployment | Vercel and GitLab/Vercel tokens scoped to protected jobs and exact environments, kept out of validation jobs. Provider and config operations remain owner actions. |
| Config | Separate PROD and DEV SOPS recipient/ciphertext files and identities in the config repository. Do not manufacture PROD placeholders or reuse DEV encrypted values. |

The guard rejects a migration URL that matches the runtime URL's user and password, uses the wrong pooler host/credentials, or carries unexpected query parameters. Trust that guard rather than visual inspection. Record proof of separation (identity names, verified target and roles) without recording secret values. Runtime password provisioning or rotation is a separate change and does not authorize a schema write.

## 4. Protect the single PROD database

A staging deployment pointed at PROD **is** PROD. There is one database shared by the staged and served API; a second private build does not create a second schema or a second compatibility window.

1. Apply compatible SQL **before** the code switch. Leave removals, privilege revocations and destructive changes for a later release after the old writers have stopped. Confirm the old app tolerates the new schema and that the new app tolerates old rows.
2. Coordinate the schema and application switch as one reviewed sequence: owners claim the release exclusively; one published tuple is in flight; no two publishers run against PROD. Merge and tag do not publish. Proof that domains stayed put is part of the release record.
3. Verify the staged pair before promotion: confirm the staged web calls the staged API (`NEXT_PUBLIC_API_URL` binding and server-only protection bypass), verify the restricted runtime against the applied catalog, and run the short team-owned fixture journey. A staged web calling the live API proves only that pairing.
4. Promote in the reviewed order. Move API first only when the old web, including already-open tabs, works with the new API; otherwise use the reviewed maintenance path. Move web and API separately and re-check the actual domain targets after each move.
5. After each step, observe `/health/database`, the restricted-runtime catalog and the affected success/denial paths; repeat the smoke on the real production addresses with team-only access. A Vercel rollback restores a build and its config, not the schema. An application rollback does not undo SQL or restore revoked privileges.

## 5. Recover safely

Stop further mutation on any uncertain result; a failed post-apply check may follow a successful SQL write.

| Observed result | Owner action |
|---|---|
| CI, build or staged smoke fails | Stop before promotion. Verify live domains stayed put. If SQL ran, confirm the still-served API works against the resulting schema. |
| Only one domain moved, or live smoke fails | Pause and record which builds actually serve traffic. Restore the previous compatible web/API pair if its config and credentials still work against the current schema and data; otherwise use the rehearsed maintenance path. |
| SQL failed before execution | Baseline is unchanged. Fix the cause and retry the same reviewed candidate after re-reading the baseline. |
| Uncertain history recording after SQL | Do **not** replay SQL. Inspect live history, catalog and last successful step. Reconcile schema, grants and data changes before touching history. If the history row is absent, only mark it applied through a separately reviewed and authorized PROD procedure after proving all expected effects are present. If effects are missing or uncertain, keep writes stopped and review a fix-forward or restore plan. |
| Verification failed after SQL and history recording | A failed check may mean the resulting state is wrong. Investigate the discrepancy, then repeat the read-only verification to obtain a fresh receipt. Reconcile unexpected effects under a reviewed recovery plan. |
| Data corruption or tenant isolation failure | Close affected access, stop writes and preserve evidence. Assess affected records before repair or restore. Restoring PROD incurs downtime and data loss; record both and how later writes are reconciled. Storage objects need separate recovery. |
| Candidate, config, target or approval changes | Stop the affected phase and renew the baseline, rehearsal, review and validation that bound the previous identity. |

Never rewrite applied SQL, bypass history with dashboard edits, reset the database, replay a migration blindly, weaken a test/grant/policy to get a pass, or clear a hold on an unverified claim. `GYMTRACK_RECOVERY_JOB_ID` acknowledges a failed previous job; it does not undo one. A local timeout does not cancel a remote operation. Keep the release blocked until the owner records the last confirmed step, unknown outcomes, external operation IDs and the next allowed action.

## PROD runner support investigation and blockers

Investigation was read-only against `origin/develop` at `30257d45`. No CI, hosted or database operation was executed.

| Capability | Observed at reference | Status / blocker |
|---|---|---|
| Native GitLab runner | `.gitlab-ci.yml` sets `workflow: rules: - when: never` and keeps only a disabled `external_ci` marker | **Absent.** No native runner or delivery work runs. |
| GitLab migration/deploy jobs | No `migrate_dev`, `deliver_dev`, `deliver_prod` or `prepare_prod` job in active YAML; `scripts/db/workflow.test.mjs` asserts their absence | **Blocked.** Removing them was deliberate; `GYMTRACK_DELIVERY_ENABLED` / `GYMTRACK_PROD_ENABLED` cannot re-enable removed jobs. |
| CircleCI | Only CI runner. `pilot-validation` and `protected-branch-validation` run web, API unit, API e2e, delivery, database, browser and gate jobs; `main` gets protected validation | **Validation only.** No deployment or SQL job, and no migration, runtime, SOPS, deployment or GitLab API credentials in validation. Green CI is a merge gate, not a release path. |
| Migration entrypoints | `pnpm db:plan dev`, `pnpm db:apply:dev`; `scripts/db/manual-dev.mjs` hard-codes DEV, requires an interactive TTY and refuses CI. `scripts/db/migrate.sh` accepts a `prod` argument but calls target and write-context guards | **No PROD runner.** No package script applies PROD SQL. `assert-target.mjs` rejects PROD while the registry entry is `verified: false` with no pooler host; `verify-state.mjs` rejects an unverified PROD creator contract; `write-context.mjs` requires a protected `main` `deliver_prod` job plus `GYMTRACK_PROD_ENABLED` and `GYMTRACK_RELEASE_AUTHORIZED` in an environment no active job supplies. |
| Retained delivery machinery | `scripts/delivery/*` coordinator, release/state contracts, privileged entry and policies; see [delivery-state.md](../delivery-state.md) | **Disabled and offline.** Not wired to CI, no credentials, no live push adapter; requires a separately authorized integration. Its three-agreement and hold contracts are not active enforcement. |
| Vercel app deployment | Web and API are separate Vercel projects. The release branch adds `git.deploymentEnabled.main: false` to both `vercel.json` files and requires provider-side domain protection and staged Production promotion | **Not active at the reference.** Git-triggered publishing, production domain assignment and team-only access must be verified per project before the first release merge. Merge and tag must not publish. |
| Config repository | Separate GitHub repository with its own workflow; DEV config sync gated by `CONFIG_DEV_DELIVERY_ENABLED`; PROD value edits are config-only | **External and unverified.** Its live workflow, protected settings, PROD recipient files and deployed values are owner-checked; no delivery here applies app SQL or proves a deployment. |

**Bottom line:** at the reference there is no active PROD database runner. If the observed PROD state requires SQL, the owner must establish, rehearse and authorize an executable PROD procedure before starting. The existing DEV runner cannot perform that work.

## Completion evidence

Keep one release record containing: baseline observations and their re-check; rehearsal environment, SQL/checksums, catalogs and recovery timings; credential-separation proof; the applied migration versions and secret-free receipt; the previous and final published tuples and actual domain targets; staging and live smoke results; team-only access checks; release owner, timestamp, decision and any stop or recovery action. Distinguish prepared, tested in rehearsal, applied, deployed and accepted. A documentation merge, CI pass or config receipt is none of these.
