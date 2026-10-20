# SQL migration workflow

The only schema history is the ordered SQL under [supabase/migrations](../supabase/migrations/). Inspect existing migrations, `manifest.json`, `scripts/db/catalogs` and [environment targets](environments.md) before authoring. Drizzle maps and queries runtime data; it does not create another migration history. The Admin Lite reconciliation `20261002114404` is part of canonical registered history; extend it with new forward SQL rather than recreating or modifying it.

## Local application development

Local web and API development use shared Supabase DEV Auth and PostgreSQL. No developer-local PostgreSQL, local Supabase stack or Docker is needed to start the application. API runs at `http://localhost:3001`; web runs at `http://localhost:3000`.

1. Install with the pinned Node/pnpm versions and `pnpm install --frozen-lockfile`.
2. Populate `apps/api/.env` from `apps/api/.env.example` with the DEV `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `DATABASE_URL` for restricted `gymtrack_runtime`; use `PORT=3001` and `CORS_ALLOWED_ORIGINS=http://localhost:3000`.
3. Populate `apps/web/.env.local` from `apps/web/.env.example` with the same DEV Supabase URL/publishable key and `NEXT_PUBLIC_API_URL=http://localhost:3001`. Keep `GYMTRACK_API_PROTECTION_BYPASS_SECRET` server-only and only use it where the API deployment requires Vercel Preview bypass.
4. In the existing DEV Supabase Auth URL configuration, allow the local site URL `http://localhost:3000` and callback `http://localhost:3000/auth/callback` (plus the actual email/OAuth provider callback requirements). Do not change hosted settings as part of routine feature work; request the environment owner if this allow-list is missing.
5. Start `pnpm dev:api` and `pnpm dev:web` in separate terminals. Sign in through the DEV Auth project and make a protected API request through the web/API flow. API CORS must allow the exact browser origin. Never call business tables from the browser.

Copy approved runtime values from the config team's secret channel into ignored app-specific files. The doctor reports whether these files exist; it never reads their contents or probes hosted connectivity. `DATABASE_URL` stays API-only and uses `gymtrack_runtime`. Do not put `MIGRATION_DATABASE_URL` in `.env`, `.env.local`, web config, or persistent shell profiles; migration credentials are a separate operator capability.

An authorized agent may load `/home/ubuntu/gymsas/.env.dev` as data with Node's `--env-file` support for an approved DEV migration. Do not source or display the file, dump the environment, or ask its owner to repeat credential values. Confirm only that `MIGRATION_DATABASE_URL` is present and that the target is DEV; keep it out of API/web runtime.

## Author and apply

1. Read the Linear issue, dependencies and active shared-DEV blockers.
2. Identify the migration owner and affected API/frontend issues.
3. Coordinate one applied-but-unmerged schema candidate at a time.
4. Create SQL with `pnpm db:new <name>`.
5. Write backward-compatible SQL and update corresponding Drizzle mappings.
6. Run `pnpm db:register`.
7. Review/update the generated `scripts/db/catalogs/<version>.json`. Registration copies prior expectations; it does not infer the new schema.
8. Run the relevant local checks, review SQL/catalog/checksums, and create a clean commit containing the migration candidate. Routine compatible migrations may be applied before CI after SQL review and authorization. Risky changes require successful isolated database CI for the exact SQL/catalog candidate before application; see the risk policy below. Open a draft MR to obtain that CI, then record the later apply receipt in the same MR.
9. Coordinate the owner and reviewer in Linear; verify the candidate commit is current, clean, committed, and is the only applied-but-unmerged candidate. Load approved DEV `MIGRATION_DATABASE_URL` from the credential file as data with Node `--env-file`, separately from runtime env.
10. Inspect target and pending state with the pinned repository CLI and `pnpm db:plan dev`. Confirm project target, ordered versions, checksums, and expected pending SQL before proceeding.
11. Apply with `pnpm db:apply:dev` (or the reviewed staged boundary when required). The authorized operator explicitly confirms `APPLY DEV` in an interactive terminal. The wrapper verifies target, checksums, shared lock, pre/post state and creator contract.
12. Inspect successful post-verification and the secret-free receipt. Preserve each receipt separately before a later apply can replace it; capture apply commit SHA, versions/checksums, DEV target, verification result and receipt identity without copying credentials. Stop on any failed or partial result; inspect live history/catalog before recovery and do not rewrite or reapply SQL.
13. Run the local API and web against DEV with restricted runtime credentials; verify `/health/database` and targeted behavior.
14. Where the schema change requires overlapping-version compatibility, verify the deployed API revision and writer drain, then check intended success and denial behavior using owned synthetic fixtures.
15. Push the candidate promptly and include receipt/checksum evidence in the MR. If merge strategy changes the commit SHA, map the applied commit and receipt to the exact final MR SHA while confirming the registered SQL bytes/checksums are unchanged. Record ordered versions and checksums across applied, final-MR, merged and deployed revisions; record that DEV is ahead of `develop` until merge. Keep exactly one applied-but-unmerged candidate; coordinate handoff/abandonment and reconcile the receipt rather than reapplying.

Carry compatibility/integrity constraints, reviewed grants and policies in the SQL itself; avoid destructive changes during overlapping app revisions without a dedicated procedure. Registration records checksums and copies the prior catalog; review the registered checksums and the expected catalog/policy snapshot, because registration does not prove correctness. Never rewrite an applied SQL file or bless an unexpected catalog.

Step 8 means `pnpm check` for application, delivery/script and contract checks. Disposable PostgreSQL/RLS acceptance is `pnpm test:database`, run in CircleCI or optionally on a workstation that already has PostgreSQL 17 binaries; it is not required for application development. See the [test command matrix](agents/testing-debugging.md#command-matrix). On Windows use the repository's Git Bash path for shell wrappers and check script prerequisites rather than assuming shell parity. CI checks historical SQL bytes and current-head history.

Steps 9-12 use the authorized migration credential separately from runtime credentials. Node `--env-file` may load the approved credential file as data; never source it, print it, or place the migration URL in an app env file. The interactive command verifies the DEV target and registered checksums, plans, locks where configured, applies and verifies. The ignored secret-free migration receipt is local evidence, not production approval.

Step 13 uses the restricted API `DATABASE_URL`; `node scripts/db/verify-api-runtime.mjs` reports that login's identity proof. Merge the exact applied SQL, manifest and catalog promptly into `develop`: until then older CI can reject newer DEV history. Active GitLab YAML contains no migration or delivery jobs, and no CircleCI migration workflow exists. Feature/MR jobs and previews never write hosted schemas. Do not apply hosted SQL as part of validation.

## Risk policy and MR evidence

Use the [standard MR template](../.gitlab/merge_request_templates/Default.md) for migration ownership, versions/checksums, receipt and compatibility evidence. This is a team review policy; the CLI cannot infer SQL risk or enforce a remote CI approval. Do not claim otherwise.

- **Routine compatible:** small additive changes reviewed to preserve the existing deployed API. Use the existing clean-commit → authorized DEV apply → runtime/compatibility tests → prompt push/MR sequence. It deliberately permits shared DEV writes before CI.
- **Risky:** grants/RLS changes, destructive schema changes, data rewrites, or DDL with potentially material locks. Push the committed candidate in a draft MR first, obtain successful isolated database CI and SQL review, then apply under the agreed compatibility/recovery plan. A new SQL/catalog revision invalidates that evidence. Passing CI alone does not authorize destructive shared-DEV writes.
- **No SQL change:** API/web-only work does not apply migrations. Business-table API changes still require database acceptance in CI.

Keep one applied-but-unmerged migration candidate at a time. The owner claims that slot in Linear before application, records the secret-free receipt promptly, and clears the blocker only after the exact SQL/checksums are merged and reconciled. The advisory lock only serializes execution; it does not enforce this team ownership policy. If work is abandoned or CI fails after an apply, the owner remains responsible for a reviewed forward correction or completing the merge. Never delete the applied history, reset shared DEV or reapply SQL blindly.

A merge into `develop` records the already-applied migration; it does not apply it again. CI validates disposable PostgreSQL and repository history only. Verify deployed application compatibility separately.

## Staged cutover apply (GYM-77)

A cutover that has a specific compatibility boundary between migrations cannot use the plain apply:
`db push --yes` installs every pending migration at once. The staged procedure
installs exactly a validated registered prefix and stops at a reviewed
boundary. This GYM-77 sequence is a delivery-specific compatibility
requirement, not a required two-stage process for every migration.

```
pnpm db:apply:dev --through 20261019170000   # stage one: the expand step
# deploy the repaired API; retire/drain every legacy writer, then:
pnpm db:apply:dev --through 20261019180000   # stage two: the correcting step
```

Both commands keep the interactive authorization of the plain apply: the
operator types `APPLY DEV`, and the target, the creator contract, the
credential separation and the advisory lock are verified first.

What the staged procedure does, in order:

1. the registered migration bytes and their checksums are verified, and the
   reviewed candidate commit must not have moved;
2. the **live** target is checked: its creator identity and role attributes,
   its recorded migration history, and the full applicable snapshot/security
   contract of that prefix: private and business catalogs, grants, runtime
   attributes and memberships, policies and FORCE RLS. Named creator contracts
   are resolved through the registered contract map; unknown names fail closed.
   A target that drifted, was installed by the wrong role or carries a history
   this branch does not know
   about is refused **before the first migration statement**;
3. the plan is computed from the actual applied history: the boundary has to
   be a registered version, the applied history has to be a prefix of the
   registered history, and the boundary may not be behind the applied head. A
   boundary that *is* the applied head is allowed and installs nothing;
4. every pending migration of the selected prefix is installed, one
   transaction per migration, with the registered file text executed verbatim.
   The writer-blocking lock on `private.demo_requests` is taken only for the
   migration versions configured in `CUTOVER_WRITER_LOCK_VERSIONS` (currently
   `20261019180000`), and is held through that migration's transaction;
5. the applied version is recorded in `supabase_migrations.schema_migrations`
   in the shape the pinned Supabase CLI reads and writes — `version`, `name`
   and the executed `statements` — and the row is read back with the CLI's own
   query;
6. the boundary is verified: the applied history ends at the boundary, every
   applicant row has its technical receipt, and the live schema matches the
   boundary's reviewed catalog, in a read-only transaction on the same
   connection that holds the lock;
7. only then is the secret-free receipt written. It names the commit, the
   boundary, the applied versions and their checksums.

A failed verification leaves no success receipt: the previous receipt is
destroyed before the attempt.

### Coordinated GYM-77 / GYM-90 / GYM-91 operator checklist

This is an operator handoff, not evidence that shared DEV has been inspected
or changed. Keep custom-role activation disabled throughout this cutover. The
new Admin application review surfaces are unavailable between the two stages
by design; see step 4.

1. Audit DEV read-only with the approved operator identity: actual recorded
   history, the complete applicable catalog/security contract, and the currently
   deployed API revision and writer population. Reconcile discrepancies before
   claiming the single applied-but-unmerged candidate slot in Linear.
2. Pin the independently reviewed integration commit, green isolated CI,
   registered SQL versions/checksums and cumulative catalogs. The candidate
   includes Admin foundation at `20261019140000`, Member policies at
   `20261019150000`, Plan read policy at `20261019160000`, receipts/PII privilege
   revocation at `20261019170000`, and final isolation at `20261019180000`.
   Verify the actual history is a supported prefix; never assume branch merge
   order describes hosted history. A non-prefix requires reviewed recovery.
3. With this delivery's authorization and the approved DEV credential file
   loaded as data with Node `--env-file`, apply through `20261019170000` using
   the staged command above. Retain its receipt separately and record the
   restricted-runtime verification. Do not proceed on an uncertain result.
4. Deploy the repaired API through the authorized delivery procedure and
   verify its exact revision and readiness. Verify public submit, same-body
   replay and changed-body conflict against that revision. Confirm every
   legacy writer is retired/drained.
   The new Admin application review surfaces are **temporarily unavailable**
   at this intermediate boundary: `20261019170000` revokes the applicant PII
   columns that the Admin queue, detail and rejection projection reads, and
   `20261019180000` restores them. That window is expected, is not a failed
   stage and must not be used as a success gate. Only then authorize the
   staged apply through `20261019180000`.
5. After `20261019180000`: retain both receipts and verify the final catalog,
   the receipt relation and the restricted runtime state. Then verify a
   successful Admin queue/detail/rejection, the decision-version conflict, the
   atomic audit event and non-Admin denial. Perform the remaining hosted
   public/Member/Plan acceptance under the appropriate separately authorized
   rollout conditions, with owned synthetic fixtures. Record deployed
   revision, outcomes and cleanup. Keep custom-role activation disabled
   unless it is separately authorized.

If API deployment or writer retirement fails after stage one, remain at
`20261019170000`; repair delivery and repeat the public compatibility checks
before stage two. If stage two fails before SQL execution, keep the repaired
API and retry after resolving the preflight/lock cause. For uncertain history
or missing verification receipts, use the recovery procedure below without
replaying SQL.
After stage two, legacy writers must stay retired: an application rollback
does not undo SQL or restore their PII privileges. Repair forward with the
reviewed API or a separately reviewed forward migration; never reset history.

### The writer lock

The lock is what makes a migration's own backfill atomic with respect to the
writers that are still running: a legacy writer either committed before the
backfill snapshot — and is covered by it — or is still blocked when the
migration's policy change commits. The lock wait is bounded (30 s), so a stuck
writer fails the step instead of hanging it.

`20261019180000_admin_application_review_isolation.sql` may only be installed
by this procedure. The plain apply path refuses it, because a plain
`db push` would install it without the writer lock.

### Recovery

**A step that failed before the migration ran.** The target still carries the
old history. Fix the cause and run the same command again; the procedure
re-reads the history and continues from it.

**A step with uncertain history recording after SQL execution.** Registered
SQL commits before history recording. A failed insert or read-back does not
prove the history row is absent. Do not replay migration SQL. Inspect live
history and the complete reviewed catalog/security state for the affected
version. If the row is already recorded, do not repair it. If it is absent,
confirm all effects and obtain reviewed operator authorization before using
the pinned CLI with the approved target credential:

```
node scripts/db/run-cli.mjs migration repair 20261019180000 --status applied
```

No command automatically repairs history. Re-run the same boundary after
reviewed recovery; it verifies recorded migrations without executing them.

**A target whose private catalog resembles the next unrecorded migration.**
The procedure diagnoses possible committed-but-unrecorded SQL and refuses
writes. A private-catalog match alone does not certify the target or authorize
repair: inspect history and the full security state using the procedure above.

**A step that failed during the verification.** The migration is applied and
recorded; only the receipt is missing. Re-running the same boundary verifies
it again and writes a fresh receipt, without running the migration a second
time.

## Shared DEV coordination
- Git branches share one hosted DEV schema.
- API-only work requires no SQL application.
- Applied-but-unmerged migrations are tracked as coordination blockers.
- Deliveries missing those migrations in their manifests can fail verification.
- Preserve the deployed API during pre-merge SQL application.
- Applied/registered migration bytes are immutable; use forward corrections.
- Abandoning a branch does not remove its applied SQL.
- A migration lock serializes execution, not compatibility decisions.
- Dry-run lists pending work; it does not execute or validate SQL behavior.
- Post-application failure can follow successful SQL writes. Inspect history/catalog before retrying.
- PROD automation remains disabled; a separate reviewed release procedure is required before any PROD application.

## Local tooling

- Running the app needs only the installed workspace and app runtime env files (`apps/api/.env`; `apps/web/.env.local`) with hosted DEV Auth/API values; it does not need local PostgreSQL, Supabase CLI, or Docker.
- Migration scripts read `MIGRATION_DATABASE_URL` from the process environment and reject it when it equals the runtime `DATABASE_URL`.
- The pinned Supabase CLI is invoked by the repo: `scripts/db/supabase.sh` runs `pnpm dlx supabase@<.supabase-cli-version>` (currently 2.118.0). A global CLI install and a local Supabase/Docker stack are not required for this remote procedure.
- `pnpm test:database` is separate acceptance and needs PostgreSQL 17 binaries for its disposable cluster (`scripts/db/test-isolated.sh`, optional `GYMTRACK_TEST_PG_BIN`); the CircleCI `database-validation` job uses disposable `postgres:17.11-bookworm`. It never connects to hosted DEV/PROD.

## Security and recovery

Target identity alone is not write authorization. SQL creation of restrictions and a login's password provisioning are separate. API `DATABASE_URL` is the restricted runtime credential; migration credentials never enter ordinary API/web runtime. A failed post-apply check may follow a successful SQL write. Inspect the live migration history, catalog and last step before retrying; use a new forward migration or reviewed recovery, never history rewrite, guard bypass or shared DEV reset. Database rollback is not implied by a failed deployment.

The interactive local command shares a PostgreSQL advisory lock with CI, but dashboard edits or other SQL clients do not acquire that lock. Its receipt confirms that command's result, not every web/API acceptance journey. App GitLab migration/delivery jobs are absent from active YAML; retained scripts are not evidence that a hosted migration ran. PROD SQL application remains disabled for this temporary cutover; never point the DEV local command at PROD.

See [security](agents/database-security.md), [delivery](simple-delivery.md), and [historical DEV admin incident](archive/incidents/2026-10-02-dev-admin-schema-drift.md). Verify the actual hosted PostgreSQL version/creator and target at execution time; CI's PostgreSQL version does not establish hosted version.
