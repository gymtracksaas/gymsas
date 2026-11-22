# Historical database migration logs (October 2026)

> **Historical reference only.** This file preserves dated, ticket-specific cutover and onboarding notes from October 2026 verbatim. It does not establish current activation, deployment or backlog status, and it is not authority for applying SQL. For current rules use the [database migration guide](../database-migrations.md), the [engineering guide](../../AGENTS.md) and [domain context](../../CONTEXT.md).

The sections below were moved unchanged from `docs/database-migrations.md` on 2026-11-21. Heading text is preserved so existing links continue to resolve; the current guide links here for background.

## Onboarding schema and API compatibility (GYM-78/79)

GYM-78's `20261019230000_provisioning_operations.sql` and GYM-79's
`20261020000000_credential_onboarding.sql` are merged. The last recorded DEV
application below ends at `20261019220000`; it is historical evidence, not a
fresh audit or a claim that no newer repository migrations are pending.

The GYM-79 API reads `private.credential_gates` on every non-exempt authenticated
request, including requests from legacy users. An absent row permits the legacy
path; an absent table does not. The new API against the recorded old schema
returns `503 CREDENTIAL_STATUS_UNAVAILABLE`. `/start` also depends on the new
credential endpoint. Do not interpret a successful build, deployment status or
the older readiness response as proof that these revisions are compatible.

`/health/database` now probes the mapped credential-gate read columns without
returning rows, verifies runtime SELECT access, and checks effective RLS, FORCE
RLS and non-ownership alongside the existing checks. `/health` remains liveness.
This minimum schema check does not replace boundary catalog/runtime verification
or real Auth/mail and journey acceptance. Never allow access on a failed gate
query or bypass the credential gate to compensate for an unapplied migration.

Before separately authorized DEV delivery, audit actual history/catalog and
review current application compatibility. Apply only genuinely pending reviewed
versions in order: `20261019230000` then `20261020000000`, using the guarded
procedure above. Preserve receipts and verify the exact applied catalog/runtime
boundary before local readiness and authenticated acceptance. Coordinate the
application switch with schema delivery; agents do not inspect or manage provider
deployments. This runbook update does not authorize SQL, Auth/mail or provider
changes and does not assert that shared DEV was queried.

GYM-80 adds the next compatibility boundary, `20261020010000`. The first-site
API requires `private.owner_first_site(integer,bigint,text,text)` and readiness
checks runtime EXECUTE access. Older schemas fail readiness; this is not a
migration application claim. The command uses the existing organization mutex,
checks the completed credential generation/session and approved provisioning
provenance, and atomically writes the site, private retry receipt, activation and
two audit events. It grants no general provisioning business access.

GYM-96 adds boundary `20261024000000`: the existing identity-bound credential
business policy continues to deny a completed principal while its gate-bound
organization is provisioning. The guard requires both that predicate and the
new no-argument self lifecycle projection; missing the projection fails protected
requests closed and keeps readiness unavailable on older schemas. The projection
returns only the current gate-bound live membership's organization status, so
`/start` can choose first-site setup without reading business context. First-site
routes retain their internal credential/provenance checks and narrow command.
This does not change historical scoped suspended reads or no-gate legacy access.
Generate and verify its cumulative catalog through isolated CI before merge;
no shared environment application or journey acceptance is implied.

Generate its cumulative catalog only through CircleCI's `candidate-catalog`
job (`regenerate-candidate-catalogs.mjs`), retrieve the genuine
`candidate-catalog/20261020010000.json` artifact, and commit it before candidate
validation/review. No catalog is fabricated locally. PostgreSQL acceptance and
catalog generation remain separate from authorized shared environment delivery.

GYM-87 adds boundary `20261020020000`: runtime invitation INSERT and its Admin
issuance policy are removed, while legacy recipient acceptance and revoke/update
policies remain. No existing invitation is updated. A restrictive site INSERT
policy prevents Admin provisioning from bypassing Owner first-site setup.
API readiness requires the eligibility command, retired runtime invitation INSERT
and the restrictive site policy. Older schema boundaries remain unready.
The narrow `private.legacy_invitation_account_eligible(text,text)` command returns
only a boolean for a matching valid legacy token digest and recipient email; it
creates no identity or business access. Runtime identity GUCs remain the trust
root, and the accepted direct-runtime Owner mint exposure for grandfathered rows
remains. Provider settings are unchanged.

Generate and retrieve authentic cumulative
`candidate-catalog/20261020020000.json` through the existing isolated CircleCI
candidate job, commit it, then run candidate validation and independent review.
Until that artifact exists, catalog-dependent checks are pending; earlier catalog
bytes must remain unchanged. This is authoring guidance, not evidence of schema
application or provider/browser/DEV acceptance (GYM-88).

GYM-84 reserves forward boundary `20261023010000_staff_role_permission_editing.sql`.
It adds an explicit role edit revision, Owner-scoped permission replacement
policies, and an actor-bound expiring preview-intent ledger. The API requires
the `20261023010000` runtime catalog boundary before this feature is ready; the
boundary's reviewed SELECT pin is unchanged from `20261020020000`, while its
new write grants and RLS policies must be verified in the cumulative catalog.
That catalog is intentionally absent until isolated CircleCI PostgreSQL 17
generation runs on the integrated GYM-83-before-GYM-84 candidate. Do not create
a local substitute. This source change is not evidence of migration application,
runtime readiness, concurrent PostgreSQL acceptance, or employee journey
acceptance.

### First-site approval correction (GYM-88)

`20261029080543_owner_first_site_approval_version.sql` replaces only the existing
first-site command. Approval stores the pending version in the immutable ledger
and commits the approved application at that version plus one. First-site
provenance must compare against that successor; equal or unrelated versions stay
denied. No ledger rewrite, credential reissue, runtime grant or policy change is
needed. The signature and old API compatibility remain unchanged.

Generate the genuine cumulative `20261029080543.json` with CircleCI's candidate
job and review it against the previous catalog: only `owner_first_site`'s source
may change. Commit that artifact before final validation/review. Apply this
forward migration through the existing guarded DEV procedure, verify restricted
runtime status/create and denial cases, and record its receipt before merge.
Until applied, the hosted first-site denial remains. Application CI, independent
review, local DEV acceptance and hosted QA are separate evidence; none is claimed
by adding this migration. Do not clear credential gates or edit approved records
as a workaround. Rollback requires a reviewed forward correction.

## Staged cutover apply (GYM-77)

### Current DEV status

| Item | State | Provenance |
|---|---|---|
| Applied migration history | ends at `20261019220000_financial_permissions.sql`; 22 registered versions, 0 pending | 2026-10-22 apply under the staged boundary command (`--through 20261019220000`), one transaction per migration; secret-free `migration-dev-receipt.json` records candidate `7f8ddfe85e1487bb1ad76f6da8ae2c3fa9ea1411`, the boundary and every version's checksum |
| Boundary catalog/security verification | passed at that boundary: registered prefix, 37 policies, `securityApplied`/`authFoundationApplied`/`runtimeApplied` true, `transitional` false, creator contract `postgres`/`createrole16`/PG17 | recorded once, at application time, by `scripts/db/verify-state.mjs after 20261019220000`. It has **not** been re-run since and is not re-asserted here |
| Restricted-runtime check at the boundary | passed: `gymtrack_runtime` is not superuser and not BYPASSRLS, RLS + FORCE RLS effective on all 20 business/private tables | recorded once by `scripts/db/verify-api-runtime.mjs --catalog-version=20261019220000` during the same application. Also not re-run |
| Local database readiness | passed once: `GET /health/database` returned 200 with every readiness check true | recorded at application time against the restricted runtime credential |
| Applied-but-unmerged candidate | none; the three permission migrations are merged in `develop` | — |
| Authenticated / browser QA | **deferred** | no login, journey or browser evidence exists for these policies |
| Custom-role rollout | **disabled** | the deployment default; no action has been activated |

**What these checks are not.** The verification rows above are recorded results from the
application window, not a standing claim about DEV at any later moment, and re-running them
is not part of documentation work. Catalog and readiness evidence is not functional
acceptance: no authenticated request has exercised these policies, and the custom-role
actions they gate remain disabled. Preserve every receipt; never rerun an applied version.

Historical status (2026-10-21): the owner applied through `20261019180000` and supplied
successful final-boundary catalog/security verification. Preserve both stage receipts; do
not rerun either stage. The owner accepted older-preview compatibility risk for unused DEV;
this is not proof of writer retirement or application acceptance.

A cutover that has a specific compatibility boundary between migrations cannot use the plain apply:
`db push --yes` installs every pending migration at once. The staged procedure
installs exactly a validated registered prefix and stops at a reviewed
boundary. This GYM-77 sequence is a delivery-specific compatibility
requirement, not a required two-stage process for every migration.

```
pnpm db:apply:dev --through 20261019170000   # stage one: the expand step
# owner confirms legacy writers are retired and drained, then:
pnpm db:apply:dev --through 20261019180000   # stage two: the correcting step
```

To verify the prefix a staged apply installed, run `scripts/db/verify-state.mjs` with no boundary for the full registered history, or pass one registered 14-digit version for the inclusive prefix through that version:

```
node scripts/db/verify-state.mjs after                            # full registered history
node scripts/db/verify-state.mjs after 20261019220000             # inclusive prefix through that version
```

An omitted boundary means "all registered versions". An explicitly empty, malformed or unregistered boundary is rejected before any database session is opened, never as a fallback to the full history. The CLI keeps its generic failure message to avoid exposing secrets. The target, checksum and catalog guards still apply.

Both staged apply commands keep the interactive authorization of the plain apply: the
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

1. Verify DEV's actual recorded history and complete applicable catalog/security
   contract with the approved read-only preflight. The owner confirms the deployed
   API compatibility and that legacy writers are retired and drained; agents do
   not inspect provider deployments or hosted acceptance endpoints. Reconcile
   discrepancies before claiming the single applied-but-unmerged candidate slot.
2. Pin the independently reviewed integration commit, green isolated CI,
   registered SQL versions/checksums and cumulative catalogs. The candidate
   includes Admin foundation at `20261019140000`, Member policies at
   `20261019150000`, Plan read policy at `20261019160000`, receipts/PII privilege
   revocation at `20261019170000`, and final isolation at `20261019180000`.
   Verify the actual history is a supported prefix; never assume branch merge
   order describes hosted history. A non-prefix requires reviewed recovery.
3. For this delivery, DEV is already through `20261019180000`: preserve both
   receipts and do not rerun either stage. In a future equivalent
   cutover, use the authorized DEV credential file loaded as data with Node
   `--env-file`, retain the stage-one receipt separately and record the
   restricted-runtime verification. Do not proceed on an uncertain result.
4. Test local API/web public submission, same-body replay and changed-body
   conflict against shared DEV with owned synthetic fixtures. The owner confirms
   legacy writers are retired and drained before stage two; provider deployment
   checks and hosted acceptance remain owner-owned.
   The new Admin application review surfaces are **temporarily unavailable**
   at this intermediate boundary: `20261019170000` revokes the applicant PII
   columns that the Admin queue, detail and rejection projection reads, and
   `20261019180000` restores them. That window is expected, is not a failed
   stage and must not be used as a success gate. Only then authorize the
   staged apply through `20261019180000`.
5. After `20261019180000`: retain both receipts and verify the final catalog,
   the receipt relation and the restricted runtime state. Then verify a
   successful Admin queue/detail/rejection, the decision-version conflict, the
   atomic audit event and non-Admin denial using local API/web against shared
   DEV and owned synthetic fixtures. Verify Member/Plan legacy behavior and
   custom-role denial while rollout is disabled. The owner records provider
   deployment and hosted acceptance separately. Keep custom-role activation
   disabled unless it is separately authorized.

If the owner has not confirmed legacy-writer retirement and drain after stage
one, remain at `20261019170000`; do not apply stage two. If stage two fails
before SQL execution, keep the compatible application state and retry only
after resolving the preflight/lock cause. For uncertain history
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
