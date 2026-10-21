# GYM-93 — Custom-role permissions on the financial operations

- Issue: GYM-93 (parent GYM-71). Authorization work on the five existing
  financial operations; no new financial product, no cash-collection command.
- Migration: `supabase/migrations/20261019220000_financial_permissions.sql`
  (forward RLS only; the legacy Owner/Manager branches are untouched).
- API: `apps/api/src/payments/financial-read.service.ts`,
  `apps/api/src/payments/financial-write.service.ts`,
  `apps/api/src/payments/period-command.ts`, `apps/api/src/payments/idempotency.ts`.
- Contract: `docs/payment-periods.md` (the authorization table there and the
  matrix below are the same contract).

This file records the relation-by-relation dependency matrix the issue required
before the cross-domain grants were coded, the RLS branch each action relies
on, and the database evidence that is still outstanding.

## The five operations and their catalogue actions

| Operation | Route | Declared action | Co-grants | Source |
| --- | --- | --- | --- | --- |
| Period list | `GET /membership-periods` | `periods.read` | none | `apps/api/src/payments/financial-read.service.ts:286` |
| Period detail | `GET /membership-periods/:id` | `periods.read` | none | `apps/api/src/payments/financial-read.service.ts:329` |
| Receipt list | `GET /payments` | `payments.read` | `periods.read` | `apps/api/src/payments/financial-read.service.ts:311` |
| Receipt detail | `GET /payments/:id` | `payments.read` | `periods.read` | `apps/api/src/payments/financial-read.service.ts:338` |
| Period generation | `POST /membership-periods` | `periods.generate` | `periods.read`, `memberships.read`, `members.read` | `apps/api/src/payments/financial-write.service.ts:88-89` and `:95-98` |

The three keys are the canonical catalogue actions and all three are
site-scoped: `apps/api/src/authorization/permission-catalog.ts:69-71` declares
`periods.read`, `periods.generate` and `payments.read` with
`{ grantable: true, boundary: 'site' }`. The financial routes share the
`memberships` customer resource, which owns those three keys together with the
membership keys
(`apps/api/src/authorization/permission-catalog.ts:117-124`). The three keys are
among the storable keys the database CHECK allows
(`supabase/migrations/20261019120000_rbac_foundation.sql:60-67`), which lists
the ten grantable actions; a custom role may store any of them, and the three
financial actions are the ones this slice binds.

Two independent switches must both be on for a custom role to reach an
operation: the route binding above and the deployment activation
(`RBAC_CUSTOM_ROLE_ACTIONS`, `apps/api/src/authorization/rbac-rollout.ts:23-46`).
The rollout check happens before the grant check
(`apps/api/src/customer-domain/scope/customer-scope.ts:229` and `:232`), so an
unactivated action denies every custom principal even when the grant is stored.

## Dependency matrix

Every row names the exact relation the real query reads or writes, the
catalogue grant the caller must hold for it, the rollout action that must be
activated, what the operation returns from that relation, and what happens when
the grant is missing.

| Relation | Table | Used by | Grant required | Rollout action | What the operation returns from it | When the grant is missing |
| --- | --- | --- | --- | --- | --- | --- |
| Agreement | `app.memberships` | period generation (reads the agreement it generates for, `apps/api/src/payments/period-command.ts:23-32`) and the BEFORE INSERT trigger `private.validate_membership_period` (`supabase/migrations/20261016230406_payment_commands_integrity.sql:75-78`) | `memberships.read` (co-grant on the memberships resource, `apps/api/src/payments/financial-write.service.ts:96`) | `memberships.read` | The captured price, interval, calendar rule and currency of the agreement; the period's dates and price snapshot | 403 FORBIDDEN, denied before any write (`apps/api/src/customer-domain/scope/customer-scope.ts:303-306`, `:474-477`). Without the co-grant the command's own RLS-filtered agreement read finds no row and the API would answer a false 404 NOT_FOUND — the trigger never runs, so its `23503` is not the observable failure. Never an empty success |
| Member | `app.customers` | period generation (the active-member check, `apps/api/src/payments/period-command.ts:33-47`) | `members.read` (cross-resource co-grant, `apps/api/src/payments/financial-write.service.ts:97`) | `members.read` | The member's status; an inactive member makes the command a 409 BUSINESS_CONFLICT | 403 FORBIDDEN before any write. Without the co-grant the member row would be invisible, the check would read as "not active" and the caller would get a false 409 BUSINESS_CONFLICT instead of a truthful denial |
| Periods | `app.membership_periods` | period list and detail (`apps/api/src/payments/financial-read.service.ts:92-121`), receipt list and detail (joined, `apps/api/src/payments/financial-read.service.ts:138-144`), period generation (the INSERT, `apps/api/src/payments/period-command.ts:67-73`) | `periods.read` for the reads; `periods.generate` for the write | `periods.read`, `periods.generate` | The coverage rows, their price snapshot, their dates and their site; the receipt reads report the period's site, member and membership | 403 FORBIDDEN on both the reads and the write. A missing `periods.read` never becomes an empty list: the co-grant is asserted before the query runs (`apps/api/src/customer-domain/scope/customer-scope.ts:418-429`) |
| Receipts | `app.payments` | receipt list and detail (`apps/api/src/payments/financial-read.service.ts:137-144`), and the reversal subquery (`supabase/migrations/20261019220000_financial_permissions.sql`, `payment_reversals_staff_select`) | `payments.read` | `payments.read` | The immutable receipt: amount, currency, method, received/recorded timestamps and collection site | 403 FORBIDDEN. `periods.read` alone never exposes a receipt row: the action is missing, and the database agrees because the receipt policy's subquery reads `app.membership_periods` |
| Settlements | `app.period_settlements` | period list and detail (LEFT JOIN, `apps/api/src/payments/financial-read.service.ts:113-119`; the derived state, `apps/api/src/payments/financial-read.service.ts:58-65`), receipt list and detail (LEFT JOIN, `apps/api/src/payments/financial-read.service.ts:152-158`) | `periods.read` (the settlement is the source of the period's `paid` state and `paymentId`) | `periods.read` | The current settlement of a period: `paymentId` and the derived state `paid` instead of `unpaid` | 403 FORBIDDEN for the receipt reads (their co-grant). Without the settlement branch a period that is visible would falsely report `unpaid` with a null `paymentId`; the branch therefore makes the settlement visible exactly when the period is visible |
| Reversals | `app.payment_reversals` | receipt list and detail (LEFT JOIN, `apps/api/src/payments/financial-read.service.ts:159-165`) | `payments.read` | `payments.read` | The reversal of a receipt: reason, actor and timestamp; a reversed receipt reads `periodState` without a current settlement | 403 FORBIDDEN for the receipt reads (their co-grant). Without the reversal branch a reversed receipt would falsely report `reversal: null` |
| Sites | `app.sites` | both reads (INNER JOIN for the site timezone, `apps/api/src/payments/financial-read.service.ts:106-112` and `:145-151`) | none of its own: the site is read for the site-local date and the state comparison, never as business content | none | The coverage site's timezone, used for the site-local "today" and the `overdue` comparison (`apps/api/src/payments/financial-read.service.ts:63`) | No denial of its own. The site row is scoped by `context_sites_select` (`supabase/migrations/20261019120000_rbac_foundation.sql:224-233`), which already admits a custom membership with a site assignment |
| Idempotency | `private.idempotency_requests` | period generation (the replay lookup, `apps/api/src/payments/idempotency.ts:23-33`; the receipt insert, `apps/api/src/payments/idempotency.ts:45-53`) | none of its own: the receipt is the actor's own command record, keyed by organization, actor, operation and key (`supabase/migrations/20261008181815_payments_v1.sql:507-513`) | none | The replayed resource id of a repeated command | No denial of its own. A denied generation writes no receipt: the denial happens before the command runs, and the receipt insert is in the same transaction as the period insert |
| Audit | `private.audit_events` | period generation (the audit row, `apps/api/src/payments/idempotency.ts:54-61`) | none of its own: the insert policy only requires the actor to be the caller (`supabase/migrations/20261002114404_reconcile_admin_metadata_schema.sql:192-195`) | none | The `membership-period.create` event of the command | No denial of its own. A denied generation writes no audit row: the denial happens before the command runs, and the audit insert shares the transaction with the period insert |

### Reading the matrix

- A missing grant is always a **403 FORBIDDEN**, never an empty success, a
  false `unpaid` state, a false absent reversal or a false NOT_FOUND. The
  co-grants are asserted before the work callback runs
  (`apps/api/src/customer-domain/scope/customer-scope.ts:418-433` for reads and
  `:461-477` for writes), so a denial persists nothing.
- The co-grants are **read** grants. They authorize the rows the operation
  already reads; they never imply a write on the other resource
  (`apps/api/src/customer-domain/scope/customer-scope.ts:279-291`).
- The catalogue keys bind a **custom role** only. The legacy branch of
  `assertCustomerPermission` reads no catalogue key
  (`apps/api/src/customer-domain/scope/customer-scope.ts:185-202`), so Owner and
  Manager behaviour is unchanged and the co-grants are no-ops for them.
- The site boundary is enforced twice, consistently: the API scopes the query
  to the caller's live site assignments (`customerPredicate`,
  `apps/api/src/customer-domain/scope/customer-scope.ts:308-321`) and the
  database requires a live site assignment for the row's site in the new RLS
  branches. A role without any assigned site sees nothing and writes nothing.
- The organization header selects the organization; it is never entitlement.
  The scope is resolved from the live membership row
  (`apps/api/src/customer-domain/scope/customer-scope.ts:62-131`).
- **The outcomes in this matrix are constructed from the source, not
  observed**; only the policy-cost figures quoted below are measurements. The
  restricted-runtime suite that observes them belongs to the isolated
  PostgreSQL job. See
  [Database evidence](#database-evidence) for what has been measured and what
  is still outstanding.

## The RLS branch each action relies on

`supabase/migrations/20261019220000_financial_permissions.sql` recreates five
policies with a least-privilege custom branch beside the legacy Owner/Manager
rules, and restates one INSERT policy so that the new visibility cannot widen a
write:

| Policy | Table | Custom branch key | Site-scoped on |
| --- | --- | --- | --- |
| `membership_periods_staff_select` | `app.membership_periods` | `periods.read` | the period's own site |
| `membership_periods_staff_insert` | `app.membership_periods` | `periods.generate` | the period's own site, plus an active organization |
| `payments_staff_select` | `app.payments` | `payments.read` | the settled period's site |
| `period_settlements_staff_select` | `app.period_settlements` | `periods.read` | the settled period's site |
| `payment_reversals_staff_select` | `app.payment_reversals` | `payments.read` | the receipt's period site |
| `period_settlements_staff_insert` | `app.period_settlements` | none: Owner, or Manager assigned to the period's site | the period's own site, plus an active organization |

Each branch is conjunctive: a live membership (`revoked_at IS NULL`) in the
row's own organization bound to `gymtrack.auth_user_id`, that membership's
actual custom role (`custom_role_id IS NOT NULL`), an actual
`app.staff_role_permissions` row with the exact key, and a live site assignment
for the row's site. The period INSERT branch additionally requires an active
organization, exactly like the legacy branch beside it.

`period_settlements_staff_insert` is the one write rule the new visibility would
otherwise have widened, so it is restated with the role test it always had in
effect. It admits any live membership with a live assignment to the period's
site and requires no grant, the runtime holds a narrow
`INSERT (organization_id, membership_period_id, payment_id)` grant on that
table, and a settlement row is exactly what makes a period `paid`. Before this
migration a custom role could not reach it only because the period was
invisible to one. Left alone, a `periods.read` holder could re-attach the
receipt whose reversal removed the settlement and the period would falsely
report settled. Cash collection therefore stays a legacy Owner/Manager
capability, and the regression case `keeps settlement writes out of a custom
role even though it reads the row` pins it with the exact counterexample.

`app.membership_periods` is the row that owns organization, site, live
membership, custom role, live site assignment and the read grant. Its own SELECT
policy establishes the whole conjunction once: a period row is visible exactly
when the caller holds a live membership in the period's organization whose role
is Owner, or a Manager with a live assignment to the period's site, or a custom
role holding `periods.read` at a live assignment to that site.

A policy subquery is evaluated under the subquery relation's own policies, so
`EXISTS (SELECT 1 FROM app.membership_periods ...)` already carries that entire
conjunction for the very row being joined. The three dependent policies
therefore state only the fact that no referenced relation carries:

| Policy | Its whole predicate | Why nothing more is needed |
| --- | --- | --- |
| `payments_staff_select` | the period is visible **and** the caller is Owner/Manager **or** holds `payments.read` on a custom role | `payments.read` is the one fact no other relation carries; the membership, site assignment and `periods.read` come from the period |
| `period_settlements_staff_select` | the period is visible | the settlement is the source of the derived `paid` state and of the period's `paymentId`; it must be visible exactly when its period is |
| `payment_reversals_staff_select` | the receipt is visible | the reversal is the source of the receipt's reversal; the receipt already requires the visible period and `payments.read` |

`staff_memberships_active_member_uidx` makes the caller's live membership unique
inside an organization, so the membership row tested for `payments.read` is the
same row that made the period visible; the site assignment does not have to be
re-proven.

The co-grant therefore still holds in the database as well as in the API, and it
holds for the reason it was designed for: it is the reason the receipt reads
declare `periods.read`. A caller holding only `payments.read` is denied a
receipt by the API before the query runs, and would see no receipt row even if
it reached the database.

### Why the earlier shape was replaced

The earlier revision of this migration re-derived the membership, the live site
assignment and the read grant inside each dependent policy. Every level of
re-derivation expands the referenced relation's full policy set inline, and
`app.staff_memberships` alone carries five SELECT policies, one of which reads
`private.platform_admins`. For a receipt that expanded
`payment_reversals -> payments -> membership_periods -> (memberships ×5,
site_assignments -> memberships ×5, staff_role_permissions -> staff_roles ->
memberships ×5)` at every row.

The isolated PostgreSQL acceptance measured the consequence rather than
inferring it: the plan was ~1300 JIT functions, and a 1085 ms receipt read spent
1079 ms of it emitting LLVM code, while a bare
`SELECT id FROM app.payment_reversals` never completed inside the 22 s the suite
allowed. The collapsed form above is the same admitted row set with the plan
size of the relation it actually depends on, and the same measurement puts the
reversal read at 1.1 s and the settlement read at 407 ms.

### Preserved unchanged

- The membership, role, live-assignment, grant and active-organization
  conditions on `app.membership_periods`, for both SELECT and INSERT.
- The INSERT rules on the three collection tables stay a legacy
  Owner/Manager capability, so no custom role can collect or reverse a receipt:
  `payments_staff_insert` admits Owner, or Manager assigned to both the
  period's site and the collection site
  (`supabase/migrations/20261008181815_payments_v1.sql:834-947`);
  `payment_reversals_owner_insert` admits a live Owner only (`:1067-1098`);
  `period_settlements_staff_insert` is restated above with the Owner-or-assigned-
  Manager rule it always had in effect (`:988-1023`).
- FORCE ROW LEVEL SECURITY, every CHECK/EXCLUDE constraint, the append-only
  financial history triggers (`supabase/migrations/20261008181815_payments_v1.sql:647-683`)
  and the active-organization write rule.
- The runtime GRANT set. No GRANT changes: the runtime already holds SELECT on
  all four financial tables and the narrow INSERT column list on
  `app.membership_periods`
  (`supabase/migrations/20261008181815_payments_v1.sql:1167-1232`).
- No table, column, index, function, `SECURITY DEFINER` helper, `anon` /
  `authenticated` / `service_role` business grant or broad UPDATE/DELETE grant
  was added, and no policy outside the six listed above was touched. No branch
  references a policy-bearing table from inside its own policy, so no
  recursive policy cycle is possible.

### Legacy behaviour is preserved by admitted rows, not by policy text

The three dependent policies no longer reproduce the legacy Owner/Manager text
literally. Each collapsed predicate admits exactly the rows the earlier text
admitted, because the redundant half of that text is a condition on the period
row that `app.membership_periods`' own SELECT policy has already enforced on the
same row:

- the earlier `payments` legacy branch required `role = 'owner'`, or
  `role = 'manager'` with a live assignment to the period's site — which is
  precisely what makes a period visible to a legacy principal;
- the earlier `period_settlements` legacy branch additionally admitted any live
  membership with a live assignment, but only for a period it could already
  see, so the extra clause could never add a row;
- the earlier `payment_reversals` legacy branch required the same conditions on
  a receipt that the receipt's own policy requires.

Nothing an Owner or Manager can read changed. The restricted-runtime cases in
`apps/api/test/financial-rbac.integration.test.ts` prove it from both sides,
including the legacy Owner and Manager paths, a Manager without a site
assignment, and a custom role with and without each grant.

## Trigger dependencies

- `private.validate_membership_period` is **not** `SECURITY DEFINER`
  (`supabase/migrations/20261016230406_payment_commands_integrity.sql:62-63`),
  so it reads `app.memberships` under the caller's own RLS context
  (`:75-78`). The command's own agreement read runs first and is filtered by
  the same restriction, so a custom role that cannot read the agreement never
  reaches the INSERT: the read finds no row and the API answers a false 404
  NOT_FOUND (`apps/api/src/payments/period-command.ts:32`). The trigger's
  `23503 agreement unavailable` is therefore unreachable from this command and
  is not the observable failure. This is why `memberships.read` is a required
  co-grant of the period generation: the API denies with 403 FORBIDDEN before
  the command can produce a misleading NOT_FOUND.
- `private.sync_membership_payment_snapshot`
  (`supabase/migrations/20261008181815_payments_v1.sql:195-266`) freezes the
  agreement snapshot once a period exists. It is `SECURITY DEFINER`, so it is
  not RLS-filtered, and it stays the last line of defence for every caller.
- `private.validate_period_settlement` and `private.apply_payment_reversal`
  (`supabase/migrations/20261008181815_payments_v1.sql:528-589` and `:605-630`)
  are `SECURITY DEFINER` and stay untouched: cash collection and reversal are
  out of scope for GYM-93.

## The GYM-92 dependency and the agreed order

The `memberships.read` co-grant of the period generation depends on **GYM-92**:
only GYM-92's `memberships_staff_select` custom branch
(`supabase/migrations/20261019200000_membership_permissions.sql`, merged in
`origin/develop` before this slice and present in this branch) admits a custom
principal to `app.memberships`. Without that branch the agreement would be
invisible to a custom role, the command's own RLS-filtered read would find no
agreement row and the period generation could not succeed for a custom role: it
would answer a false 404 NOT_FOUND instead of the created period.

The agreed integration order is:

1. GYM-92 — `supabase/migrations/20261019200000_membership_permissions.sql`
   (membership policies, the `memberships.read` branch).
2. GYM-82 — `supabase/migrations/20261019210000_staff_role_management.sql`
   (staff and role administration).
3. GYM-93 — `supabase/migrations/20261019220000_financial_permissions.sql`
   (this migration).

GYM-93's migration does not depend on GYM-92's SQL to be valid: it only
recreates six policies on the financial tables and reads
`app.staff_memberships`, `app.site_assignments`, `app.staff_role_permissions`
and `app.organizations`, all of which exist since
`20261019120000_rbac_foundation.sql`. The dependency is behavioural, not
structural, and it is recorded here so the order is not broken by accident.

## Database evidence

- **Where it runs.** The restricted-PostgreSQL acceptance for this slice is
  `apps/api/test/financial-rbac.integration.test.ts`. It runs only in the
  isolated `database-validation` CircleCI job (`pnpm test:database`), which
  starts a disposable loopback PostgreSQL 17 cluster inside the job container.
  No shared DEV or PROD database, no Docker on a workstation, no hosted
  environment and no migration application was used at any point.
- **Measured policy cost.** The job measured the financial reads on this
  branch before and after the collapse described above, as the restricted
  runtime role with the transaction-local identity set:

  | Read (bare `SELECT id ... ORDER BY id`) | Before collapse | After collapse |
  | --- | --- | --- |
  | `app.membership_periods` | 7 ms | 4 ms |
  | `app.payments` | 855 ms | 600 ms |
  | `app.period_settlements` | 881 ms | 407 ms |
  | `app.payment_reversals` | never completed in 22 s | 1.1 s |

  Planning was 8–17 ms in every case and no lock was ever waited on, so the
  cost is neither planning nor contention. `EXPLAIN (ANALYZE)` attributes it
  to JIT emission: ~1300 functions and 1079 ms of a 1085 ms receipt read. The
  residual ~0.4–1.1 s is the same JIT cost on the now much smaller plan, not
  row work — the same reads return in single-digit milliseconds once the
  emitted code exists. Reducing it further is a runtime-wide execution-setting
  question, not a financial-permission policy question, and this slice does not
  change it.
- **The catalog is generated, not authored.** `scripts/db/catalogs/20261019220000.json`
  is produced by `scripts/db/regenerate-candidate-catalogs.mjs` in the
  `candidate-catalog` CircleCI job against the complete ordered schema
  (GYM-92's `20261019200000`, GYM-82's `20261019210000` and this migration
  together), captured from the job artifact unchanged. The post-apply proof
  compares the live policies against it
  (`scripts/db/verify-state.mjs`, `expectedCatalogAt(history)` and
  `verifySnapshot('after', ...)`), so a stale catalog fails that proof with a
  policy drift. Because the policy text changed, the catalog was regenerated
  after the change; an earlier catalog for this version is not evidence for
  this one.
- **Regression coverage that rides with the migration.**
  `scripts/db/runtime-contract.mjs` pins the exact SELECT columns the runtime
  reads from the `private.demo_requests` and `private.demo_request_receipts`
  relations at the `20261019220000` boundary, so a later catalog regeneration
  cannot silently widen them.
## Known gaps in this slice

- The API wiring and this migration were authored in parallel with GYM-92 and
  GYM-82. The combined revision is now assembled in this branch, but nothing
  here proves it against a database; only the isolated PostgreSQL job can.
- **The reverse GYM-92 dependency is still open.** GYM-92 refuses every
  custom-role agreement correction by hard-coding
  `canObserveMembershipCoverage(scope) => scope.role !== 'custom'`
  (`apps/api/src/memberships/memberships-write.service.ts:54-56`, now merged in
  `origin/develop`), and its own note hands that decision to GYM-93. This
  slice adds the `app.membership_periods` custom branch that makes the
  coverage observable, so the guard becomes resolvable from evidence, but
  **GYM-93 does not change GYM-92's Membership write path**: the guard stays a
  refusal until GYM-92 lifts it. Deciding that is GYM-92's call, and it must be
  re-examined now that the combined revision exists.
- The financial reads declare no site, so a legacy Manager with no assigned
  site keeps receiving an empty list rather than a FORBIDDEN denial
  (`apps/api/src/payments/financial-read.service.ts:363-365`). That is the
  legacy contract and this migration does not change it.
- Cash collection and payment reversal remain unimplemented commands, so the
  Owner-only INSERT policies stay the only write path for receipts and
  reversals.

## Integration with GYM-92 and GYM-82

All three slices were open at the same time, so **five files** were touched by more
than one branch. The last row of the table is an inventory row, not a shared
file: it records the catalog GYM-82 adds. The agreed resolution, in
the agreed order, is recorded here so a conflict is never resolved by accident.

**The integration is performed in this branch.** GYM-92 (`62765a5`) and GYM-82
(`c3c564d`) are merged in `origin/develop`, and this branch merges
`origin/develop` on top of its reviewed commits. The four shared files are
resolved exactly as the table below prescribes: GYM-92's executable co-grant
block with GYM-93's read-path `alsoRequire` enforcement and its reworded
comment paragraph, both rollout injections in the shared RBAC test harness, the
union of the candidate sets with the newer `catalog-guard` implementation, and
all three manifest entries.

The other integration item is done too: `apps/api/src/authorization/implemented-actions.ts`
(GYM-92's registry) now lists `periods.read`, `periods.generate` and
`payments.read`, because the financial routes bind them. The registry answers
"is this key bound to a route", not "is it activated", so a stored grant stays
valid while the deployment rollout for it is disabled.

| File | GYM-93 delta | How the conflict must be resolved |
| --- | --- | --- |
| `apps/api/src/customer-domain/scope/customer-scope.ts` | The cross-resource co-grant block (`CustomerPermissionCoGrant`, `assertCustomerCoGrant`, `assertCrossResourceCoGrants`, `alsoRequireAcross`) has **identical executable code** to GYM-92's copy; only the doc comments differ (GYM-93 reworded the paragraph that described the same-resource co-grant as a "write-echo co-grant", which is wrong now that the same-resource co-grant is enforced on reads as well, and GYM-92's file also repeats the block's comment above `CustomerOperation`). GYM-93's own delta is the same-resource `alsoRequire` enforcement inside `withCustomerRead` and the `alsoRequire` documentation. | **Take GYM-92's executable block and keep GYM-93's read-path `alsoRequire` enforcement and the reworded comment paragraph.** Dropping the enforcement silently removes the `periods.read` co-grant of `GET /payments` and `GET /payments/:id`, and the receipt list would then be an empty success for a `payments.read`-only role instead of a 403. Taking GYM-92's comment verbatim would reintroduce the stale "write-echo co-grant" sentence. |
| `supabase/migrations/manifest.json` | One line: `20261019220000_financial_permissions.sql` with its sha256. | Keep all three entries. The registered order is the integration order. |
| `scripts/db/regenerate-candidate-catalogs.mjs` | The candidate set gains `20261019220000`; the skip-frozen behaviour is GYM-92's, brought forward here so the tool can run on this branch. GYM-82 carries a third, separately written copy of the same skip-frozen logic. | Keep the union of the candidate sets (`20261019200000`, `20261019210000`, `20261019220000`) and the skip-frozen behaviour. A candidate whose catalog already exists on `origin/develop` or `origin/main` is frozen: it is skipped, never rewritten, and the run must never abort on it. |
| `apps/api/test/support/member-rbac-support.ts` | One line: the harness now injects the rollout into `FinancialReadService`, so the shared harness reaches every service the way the real module does. | **Keep both injections.** GYM-92 injects the rollout into the Membership read and write services; GYM-93 injects it into the financial read service. Taking one side's provider block would silently drop the other's rollout injection and leave that route permanently fail-closed in the shared harness. |
| `docs/payment-periods.md` | One "Authorization and custom roles" section. | Keep both sections; they describe different domains (Membership and financial). |
| `scripts/db/catalogs/20261019210000.json` | Not touched by this branch. GYM-82 adds it. | Keep all three catalogs; the cumulative regeneration that replaced the placeholders has already run for `20261019200000`, `20261019210000` and `20261019220000`, and no catalog byte may be rewritten by hand. |

The migration slot is agreed: GYM-92 `20261019200000`, then GYM-82
`20261019210000`, then GYM-93 `20261019220000`. No branch may reuse a version
or rewrite a registered migration or a frozen catalog.

## Local checks

These database-free checks were run on this branch. No hosted environment and
no rollout activation was involved, and no skipped check is counted as a pass.
The restricted-PostgreSQL suite runs only in the isolated CI job described in
[Database evidence](#database-evidence).

| Command | Result |
| --- | --- |
| `pnpm --filter api exec tsc --noEmit` | clean, no diagnostics |
| `pnpm --filter api lint` | clean; two warnings, both pre-existing in files this slice does not touch (`test/plan-rbac.integration.test.ts:57`, `test/member-api.integration.test.ts:266`) |
| `pnpm --filter api test` | 33 files, 518 tests, 0 failed, 0 skipped |
| `pnpm --filter api test:e2e` | 12 files, 91 tests, 0 failed, 0 skipped |
| `pnpm --filter api build` | succeeds; the unit-test harness is excluded from the artifact by `apps/api/tsconfig.build.json` |
| `node --test scripts/db/*.test.mjs scripts/tests/*.test.mjs scripts/delivery/*.test.mjs scripts/ci/*.test.mjs` | 181 tests: 156 passed, 0 failed, 25 skipped; every skip is a PostgreSQL-gated suite with no cluster available |
| `node scripts/db/check-history.mjs develop main` | passes: no registered migration and no historical catalog byte changed |
| `pnpm test:database` | runs only in the isolated CI job; see [Database evidence](#database-evidence) |

These are the counts of the **merged** revision, the one that carries GYM-92
and GYM-82 as well as this slice.
