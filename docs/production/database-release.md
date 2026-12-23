# Production database release

**Status:** Owner-controlled procedure for the single PROD Supabase project. The supervised command requires verified PROD target and creator records before it can connect. Start from the [production rollout runbook](rollout.md) for the end-to-end release sequence; this document owns the detailed database controls, credential separation, and recovery rules.

**Authority:** PROD SQL migrations, provider operations, deployments and promotions, merges to `main`, and hosted acceptance are never automatic. The owner controls release execution by default. Under [standing authorization](../../AGENTS.md#standing-authorization), an agent may execute the full rollout end-to-end once the user explicitly authorizes the specific production release in the conversation and the agent satisfies all hard gates below (target/creator verification, ordered SQL checksums, live baseline match, and runtime contract verification). A dashboard query, a browser session or a submitted organization/site ID is never database write authorization.

**Vocabulary:** the *baseline* is the observed live PROD state at the moment the release is opened. The *candidate* is the reviewed app/config/SQL tuple on the tagged `main` SHA. The *published tuple* is the observed pairing of target, app SHA, config SHA, schema prefix, catalog digest and deployment ID. One release and one published tuple at a time.

## Authority gates before any PROD database write

Stop before step 1 if any row is false. Record the evidence, not just the assertion.

| Gate | Evidence |
|---|---|
| DEV accepted and release record open | Issue/MR record naming the release owner, reviewed `main` SHA, protected tag, config revision and previous published tuple |
| Protected validation of the exact merged SHA | Full unskipped GitHub Actions validation (`release-gate`), attempt 1, and exact `main` SHA per [Git/CI shipping](../ci-cd.md) |
| Independent review or owner sign-off | Reviewer and reviewed SHA per [REVIEW.md](../../REVIEW.md), or the owner's explicit rollout authorization in the conversation when working solo |
| Target identity verified | PROD entry in [environment registry](../environments.json) matches the active config repository and the live project |
| Creator contract verified | Authorized read-only identity, role attributes, PostgreSQL major version and grantor observed and recorded in `scripts/db/prod-creator.json` |
| Credentials separated and scoped | Distinct migration and runtime identities; deployment tokens scoped to protected jobs/environments; no credential in runtime config or release record |
| Migration validation & backup policy | DEV Supabase validation plus disposable PostgreSQL 17 CI (`pnpm test:database`) passed for the exact candidate. PROD runs on Supabase Free Tier (no managed PITR); for destructive, locking, or high-risk SQL, take a local `pg_dump` to a private operator directory before applying |
| Single controlled publisher | Merge and tag leave production domains untouched; Vercel auto-assign is OFF on `main`; competing auto-publish paths identified and denied |

## 1. Record the baseline

Capture this before changing SQL, config or a domain target. Re-read it immediately before the first write; a changed value pauses the release and requires reconciliation.

| Item | What to observe | Record in the release record |
|---|---|---|
| Release identity | Release MR, reviewer, source SHA, merged `main` SHA, protected `prod-v*` tag, config SHA | Exact SHAs and tag; branch names are not release identity |
| Target identity | PROD project mapping from the registry and active config repository; API URL, Auth callbacks, API origin and CORS actually configured | Verified target identities; never infer a target from a credential name |
| Migration history | Ordered applied versions from the live history table; compare with `supabase/migrations/manifest.json`. Record an absent ledger explicitly | Applied head or `empty`, ordered versions, and the registered checksums for the pending SQL |
| Schema and security snapshot | Business and private catalogs, grants, policies, FORCE RLS, effective RLS, runtime role attributes and memberships; use the reviewed read-only observation path | Snapshot digest and the exact applied catalog version |
| Creator identity | `current_user`/`session_user`, role attributes, server major version, bootstrap grantor | Contract fields and verification result; no credential values |
| Runtime identity | If present, `gymtrack_runtime` attributes. If login is provisioned, use the restricted-runtime observation (`scripts/db/verify-api-runtime.mjs --catalog-version=<applied>`) | Non-superuser, no BYPASSRLS, effective RLS, exact catalog version |
| Deployed pair | Current web and API deployment IDs and the domains they serve; which API the staged web actually calls | Previous published tuple and eligible rollback IDs |
| Recovery point | Latest backup/PITR position, proven restore, measured RTO and data-loss window | Timestamp and restore evidence |

The release operator performs the live read-only observations through the approved migration-operator channel. Do not fabricate a catalog, copy a DEV receipt as PROD proof, or treat a recorded historical observation as a current audit. `scripts/db/check-history.mjs` proves that historical SQL and catalog bytes are unchanged in Git; it does not prove what is applied in PROD.

**Exit gate:** baseline recorded, every value independently verified, and the baseline still matches at the moment of the first write.

## 2. Rehearse the migration before touching PROD

Prepare migration artifacts on the feature branch before freezing the release SHA. Generate and review catalogs with the feature branch's GitHub Actions `candidate-catalog` job, register migration hashes with `pnpm db:register`, and commit the reviewed artifacts according to the [migration guide](../database-migrations.md).

1. From the tagged release SHA, verify the committed SQL hashes and catalog artifacts against the release record. Restore or reconstruct the observed PROD baseline in a separate, authorized **disposable PostgreSQL 17** environment. Confirm its migration history and catalog match the recorded baseline before replaying the exact pending SQL in order. Compare the resulting catalog with the candidate's committed expectations and record the rehearsal evidence. If the candidate artifacts are missing or differ, stop and correct them through a new reviewed candidate and tag.

   Run `pnpm test:database` separately for regression coverage. It creates its own fresh test cluster and cannot replay migrations against the restored or reconstructed baseline.
2. For grants/RLS changes, destructive changes, data rewrites or DDL with material locks, rehearse the staged boundary and writer lock: confirm the applied history is a supported prefix, the writer-blocking lock is held through the configured migration, the lock wait fails rather than hangs, and the backfill is atomic with respect to legacy writers. Confirm which version is the compatibility boundary and which writer must be retired before it.
3. Exercise the candidate against the **same rehearsal database** with both the currently served application and the candidate application. The old app must keep working with the new schema and with rows the candidate writes. Do not treat a successful build or `/health` response as compatibility proof.
4. Rehearse recovery: interrupt a migration before SQL, simulate uncertain history recording after SQL, and simulate a failed verification. Use the provider-supported path to restore an actual PROD backup or recovery point into an authorized isolated target. Record the restore duration, estimated data-loss window and any differences from recovering PROD in place. Verify RLS, tenant isolation and saved-and-reloaded fixtures on the isolated target. Record the disposable SQL rehearsal and the backup restore as separate evidence.
5. Record the rehearsal environment, exact SQL/checksums, catalog artifacts, results and the recovery timings in the release record. A DEV rehearsal or a historical receipt does not satisfy this step.

The disposable suite rehearses a fresh target, and an upgrade from the migrations on `main` to the candidate, through the same locked executor used by the operator command. The upgrade starts without business rows, so it does not prove a data rewrite. The same job runs every refusal, retry and recovery test of that executor. The `database-validation (policies)` job summary lists the migrations waiting for `main`; on a pull request to `main` it fails while a risky migration has no [review](#review-risky-sql). The fixture models the checked fresh PROD state with PostgreSQL 17, Supabase Auth prerequisites, a non-superuser `postgres` creator with the existing full row visibility needed for receipt backfills, and an absent Gymtrack ledger, schema and runtime role. Record its result separately from live target confirmation and hosted restore evidence.

**Exit gate:** rehearsal passes on the exact candidate bytes, and the release record states the compatibility boundary, writer-retirement condition and measured recovery numbers.

### Review risky SQL

The automatic production job refuses a pending migration that drops an object, truncates, changes a column type or rewrites rows, unless [reviewed-migrations.json](../../scripts/db/reviewed-migrations.json) names it. An entry records the file's registered checksum, the exact risks it accepts and why they are safe. It covers no other file and no other risk, and there is no setting that skips the check. Read the full SQL, confirm the previous app still works with the result, then add the entry in the pull request that adds the migration.

### Automatic backup

The automated release runs [release-backup.mjs](../../scripts/db/release-backup.mjs) before any SQL. Each part must pass, or no migration runs:

1. Checks that the PROD schema matches its reviewed version, then reads the roles, all schemas and the row counts from one read-only snapshot.
2. Restores them into a disposable PostgreSQL 17 on the runner and compares every table. Tables in `app` and `private` must also have the same content. Only the hosted `supabase_vault` extension may be missing.
3. Runs the waiting migrations on that copy through the production executor. No table may lose rows. The schema must match its reviewed version before and after.
4. Encrypts the dump, the roles and the table list with [age](https://github.com/FiloSottile/age), and stores them as a release in the private `OPS_REPOSITORY`.
5. Downloads the stored file, compares it and decrypts it with a key that exists only during the job.

The copy and the readable files are deleted when the step ends. The backup does not contain passwords of database roles, Vercel settings or files in Supabase Storage. Backups are not deleted automatically: they hold customer data, so remove old ones when they are no longer needed.

**Create the key once**, on the owner's own machine: `age-keygen -o gymtrack-backup.key`. Put the printed `age1...` value in `BACKUP_PUBLIC_KEY`. Keep the file in a password manager and in one other safe place. Without it, no backup can be opened.

**Open a backup:**

```bash
gh release download "$BACKUP_NAME" --repo "$OPS_REPOSITORY"
age -d -i gymtrack-backup.key "$BACKUP_NAME.tar.age" | tar -x
```

This gives `database.dump` for `pg_restore`, `roles.sql` and `contents.json` with the expected rows for each table. Restoring PROD is always a separate owner decision: see [Recover safely](#5-recover-safely).

### After a PostgreSQL upgrade or a restore

A Supabase upgrade and `pg_restore` rebuild the schema, and PostgreSQL then prints some rules in another form with the same meaning (`IN` lists and `BETWEEN`). The strict schema check compares text, so it accepts the exact pairs in [reprinted-rules.json](../../scripts/db/reprinted-rules.json) and nothing else.

If the check refuses a database right after an upgrade, compare its rules with the reviewed catalog. Add a pair only when both texts mean the same. `release-backup.test.mjs` makes PostgreSQL reprint every pair, so a wrong pair fails CI. Never skip the check.

## 3. Keep credentials separate

| Identity | Scope and rule |
|---|---|
| Migration operator | `MIGRATION_DATABASE_URL` and `MIGRATION_CA_FILE`, loaded as data into the approved operator process (Node `--env-file`). Confirms the verified session-pooler target, distinct from `DATABASE_URL`, via `scripts/db/assert-target.mjs`. Never source, print, commit or place it in app/web env, CI validation, a release record or a shell profile. |
| API runtime | `DATABASE_URL` with restricted `gymtrack_runtime`, API-only. It is not a migration credential: no superuser, no BYPASSRLS, RLS/FORCE RLS effective on business tables. Verify it against the applied catalog version. |
| Release/deployment | Vercel and GitHub/Vercel tokens scoped to protected jobs and exact environments, kept out of validation jobs. Follow the release authority above for provider and config operations. |
| Config | Separate PROD and DEV SOPS recipient/ciphertext files and identities in the config repository. Do not manufacture PROD placeholders or reuse DEV encrypted values. |

Download the trusted PROD server root certificate from Supabase Database Settings and set `MIGRATION_CA_FILE` to its local PEM file path. The runner verifies the certificate chain and pooler hostname before sending credentials. [Supabase TLS instructions](https://supabase.com/docs/guides/database/psql)

Before writing, the runner checks that the approved migration login already has full visibility under forced row-level security. The registered receipt backfills need that visibility, and the receipt check stops if PostgreSQL would filter any rows. Confirm the provider-managed role in the live preflight and rehearse with the same role attributes. If the check fails, stop and reconcile the operator identity. Keep application runtime roles subject to RLS.

The guard rejects a migration URL that matches the runtime URL's user and password, uses the wrong pooler host/credentials, or carries unexpected query parameters. Trust that guard rather than visual inspection. Record proof of separation (identity names, verified target and roles) without recording secret values. Runtime password provisioning or rotation is a separate change and does not authorize a schema write.

## 4. Protect the single PROD database

A staging deployment pointed at PROD **is** PROD. There is one database shared by the staged and served API; a second private build does not create a second schema or a second compatibility window.

1. Apply compatible SQL **before** the code switch. Leave removals, privilege revocations and destructive changes for a later release after the old writers have stopped. Confirm the old app tolerates the new schema and that the new app tolerates old rows.
2. Coordinate the schema and application switch as one reviewed sequence: owners claim the release exclusively; one published tuple is in flight; no two publishers run against PROD. Merge and tag do not publish. Proof that domains stayed put is part of the release record.
3. From a clean checkout of the reviewed merged `main` SHA, run the supervised command with the migration operator credential loaded from a private file outside the repository. Replace each shell variable below with the reviewed release-record value. Set `APPROVED_BASELINE` to `empty` only when the catalog and history observations confirm a clean bootstrap. Use the observed version for an existing prefix.

   ```bash
   node --env-file="$MIGRATION_ENV_FILE" scripts/db/manual-prod.mjs \
     --release "$RELEASE_TAG" --sha "$RELEASE_SHA" \
     --from "$APPROVED_BASELINE" --through "$APPROVED_BOUNDARY"
   ```

   The command requires an interactive terminal and exact confirmation. It checks live GitHub `main` and the release tag, then confirms the baseline and creator under the existing database lock. For a fresh install it creates the ledger and records each registered migration before verifying the final catalog. A migration with its own commit can leave schema changes before its ledger row is written. Follow the recovery table if the outcome is uncertain. Save its secret-free success receipt from `.cache/` with the release record. On failure, record the attempt and follow the recovery table. For a first install, verify the restricted runtime role created by the migrations before the owner enables login with a fresh password.

4. Verify the staged pair before promotion: confirm the staged web calls the staged API (`NEXT_PUBLIC_API_URL` binding and server-only protection bypass), verify the restricted runtime against the applied catalog, and run the short team-owned fixture journey. A staged web calling the live API proves only that pairing.
5. Promote in the reviewed order. Move API first only when the old web, including already-open tabs, works with the new API; otherwise use the reviewed maintenance path. Move web and API separately and re-check the actual domain targets after each move.
6. After each step, observe `/health/database`, the restricted-runtime catalog (`verify-api-runtime.mjs`) and the affected success/denial paths; repeat the public and authenticated smoke on the real production addresses. A Vercel rollback restores a build and its config, not the schema. An application rollback does not undo SQL or restore revoked privileges.

## 5. Recover safely

Stop further mutation on any uncertain result; a failed post-apply check may follow a successful SQL write.

| Observed result | Owner action |
|---|---|
| CI, build or staged smoke fails | Stop before promotion. Verify live domains stayed put. If SQL ran, confirm the still-served API works against the resulting schema. |
| Only one domain moved, or live smoke fails | Pause and record which builds actually serve traffic. Restore the previous compatible web/API pair if its config and credentials still work against the current schema and data; otherwise use the rehearsed maintenance path. |
| SQL failed before execution | Baseline is unchanged. Fix the cause and retry the same reviewed candidate after re-reading the baseline. |
| Uncertain history recording after SQL | Do **not** replay SQL. Inspect live history, catalog and last successful step. Reconcile schema, grants and data changes before touching history. If the history row is absent, only mark it applied through a separately reviewed and authorized PROD procedure after proving all expected effects are present. If effects are missing or uncertain, keep writes stopped and review a fix-forward or restore plan. |
| Verification failed after SQL and history recording | A failed check may mean the resulting state is wrong. Investigate the discrepancy, then verify the catalog again. Where the ledger already ends at the reviewed boundary, use that version for both `--from` and `--through` to obtain a new receipt without applying SQL. Reconcile unexpected effects under a reviewed recovery plan. |
| Data corruption or tenant isolation failure | Close affected access, stop writes and preserve evidence. Assess affected records before repair or restore. Restoring PROD incurs downtime and data loss; record both and how later writes are reconciled. Storage objects need separate recovery. |
| Candidate, config, target or approval changes | Stop the affected phase and renew the baseline, rehearsal, review and validation that bound the previous identity. |

Never rewrite applied SQL, bypass history with dashboard edits, reset the database, replay a migration blindly, weaken a test/grant/policy to get a pass, or clear a hold on an unverified claim. `GYMTRACK_RECOVERY_JOB_ID` acknowledges a failed previous job; it does not undo one. A local timeout does not cancel a remote operation. Keep the release blocked until the owner records the last confirmed step, unknown outcomes, external operation IDs and the next allowed action.

## How PROD SQL is triggered

The approved `production` job applies PROD SQL after its [backup](#automatic-backup), as one step of the [automated release](rollout.md#automated-release). While `PRODUCTION_ENABLED` is unset, the release operator runs `pnpm db:apply:prod` by hand. Both use the same executor, target check and creator check.

## Completion evidence

Keep one secret-free release record in the **GitHub Release description** on the `prod-v*` tag (no `.factory/` sidecar ledger) containing: baseline observations and their re-check; DEV and disposable PostgreSQL validation (plus local `pg_dump` note for any high-risk SQL); credential-separation proof; the applied migration versions, checksums, and receipt summary; `verify-api-runtime.mjs` result; the previous and final published tuples and actual domain targets; staged and live public + authenticated smoke results; release operator, timestamp, decision and any stop or recovery action. Distinguish prepared, tested locally/in DEV, applied, deployed and accepted. A documentation merge, CI pass or config receipt is none of these.
