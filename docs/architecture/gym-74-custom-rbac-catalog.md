# GYM-74 — Custom RBAC catalogue (v1) and safe Manager migration

- Issue: GYM-74 (parent GYM-71). **Design only — no migration authored, no SQL applied.**
- Verified baseline: `origin/develop` @ `16bc1f9` (`git rev-parse origin/develop` at authoring time).
- Evidence level: **SOURCE VERIFIED** (every operation traced to controller + service + RLS below).
  CI/DEV/product-approval evidence not claimed.
- Adversarial-review substitute: the EGA Skills MCP is not attached to this harness, so the
  protocol in the mission brief was applied manually: every catalogue claim verified against the
  controllers, services, Drizzle schema and RLS SQL at the baseline SHA; findings classified
  CRITICAL / IMPORTANT / MINOR; unconfirmed items labelled hypotheses.

> **19 Oct 2026 — implementation status.** The section 7 **expand** phase is now implemented for
> the catalogue and membership model by GYM-81; see
> [GYM-81 RBAC foundation](gym-81-rbac-foundation.md), which is the current statement of what
> exists. Two corrections to the text below: the NULL-safe deactivation predicate from section 8
> landed with GYM-81's expand migration (not at the contract phase), and `app.custom_roles` is
> named `app.staff_roles` with grants in `app.staff_role_permissions`. Sections 2–6 and 9–11
> remain the reviewed design; the migrate/contract phases and every per-domain route binding
> (GYM-90–93) are still outstanding.

## 1. Adversarial findings (verified at 16bc1f9)

- **CRITICAL — route count is not permission count.** The prior round counted "18 operations
  (4 members, 4 membership-plans, 4 memberships, 3 membership-periods, 2 payments,
  1 `GET /v1/me/context`)". That number is 18 **HTTP routes**, not 18 permissions:
  17 business routes + 1 context endpoint. List+detail pairs share one read permission, and
  several routes share one semantic permission. Catalogue unit must be the **semantic
  permission** (section 2). Reconciliation: **18 routes → 12 grantable semantic permissions
  + protected system operations** (section 3).
- **CRITICAL — no cash collection or reversal endpoint exists.** `PaymentsController`
  (`apps/api/src/payments/financial.controller.ts:70-95`) exposes **GETs only**
  (`GET /payments`, `GET /payments/:id` → `FinancialReadService.payments/payment`).
  The only finance write route is `POST /membership-periods`
  (`MembershipPeriodsController.create`, line 53-66 → `FinancialWriteService.period` →
  `generatePeriod`). There is no cash-collection or reversal HTTP endpoint, so neither may
  appear in the catalogue as an assignable permission. They are recorded here as
  **not implemented** (a permission key may be reserved, never bound to a route).
- **CRITICAL — `GET /v1/me/context` is not grantable.** `MeController.getContext`
  (`apps/api/src/me/me.controller.ts:28-34`) returns context resolution derived server-side
  from live `staff_memberships` + `site_assignments` (`MeService`, `apps/api/src/me/me.service.ts`).
  It is available to any valid identity (200 with `organizations: []` when membership-less) and
  must stay outside the assignable catalogue.
- **CRITICAL — `role = 'manager'` is hard-coded in SQL and app code; custom roles break
  every one of these.** Verified occurrences: `customer-scope.ts:42,51,84`,
  `me.service.ts:42,55-57`, `staff-memberships.schema.ts:38` (check constraint),
  `me-context.types.ts:9` + web parser `apps/web/src/lib/api/me-context.ts:51,140-141`,
  RLS in `20261001100914` (sites policy), `20261004120849` (customers/plans/memberships
  policies), `20261008181815` (periods/payments policies, 4+ sites), and GYM-85's
  `20261018085222_owner_staff_deactivation.sql` (`owner_staff_deactivate_update` USING/WITH CHECK).
  A schema-only change makes users invisible (fail-closed `me.service.ts:35-44` skips unknown
  roles; `resolveScope` throws FORBIDDEN) or creates broad-access mismatches. Section 7 migrates
  all layers together.
- **IMPORTANT — membership-plans writes are Owner-only today and stay so.**
  `assertCustomerPermission` (`customer-scope.ts:77-78`) rejects non-Owner plan writes, and the
  `membership_plans_staff_*` RLS adds an Owner-only EXISTS clause (`20261004120849`).
  Checkbox customisation is not authority to change prices (Round 1 constraint preserved).
- **IMPORTANT — financial writes ride the `memberships` resource scope.**
  `FinancialWriteService.write` calls `withCustomerWrite` with `resource: 'memberships'`
  (`financial-write.service.ts:44-48`), so `membership_periods.generate` inherits the
  membership site/tenant/org-status checks plus period-specific RLS (received_at window,
  backdate rules differ Owner vs manager in `20261008181815`).
- **IMPORTANT — JWT carries no role or permission claim.** `SupabaseJwtService.verify`
  returns `{ id: sub, email?, sessionId? }` only (`supabase-jwt.service.ts:80-88`); expired or
  invalid tokens fail closed with 401 in `SupabaseJwtGuard`. Scope is resolved per request from
  live DB rows (`resolveScope`). A stale role therefore self-heals on the next request — this is
  what makes Q10 "immediate effect for signed-in staff" structurally true.
- **MINOR — manager cross-site reads fail as NOT_FOUND in one path, FORBIDDEN in another.**
  `memberships-write.service.ts:223-225` maps wrong-site patch to NOT_FOUND (locked-row check)
  while `assertCustomerPermission` maps it to FORBIDDEN. Catalogue keeps the distinction;
  implementation (GYM-90–93) should unify the error contract.
- Hypothesis (not verified — no shared-DEV access from this harness): exact deployed DEV schema
  matches `develop` history at 16bc1f9 plus any applied-but-unmerged candidate. GYM-81 must
  re-verify with `migrate.sh list dev` before authoring SQL.

## 2. Versioned catalogue v1 (semantic permissions — the catalogue unit)

One semantic permission may cover 1–2 routes. `read` always covers list + detail.

| # | Key (v1) | Routes (file:line) | Service methods | RLS policies | Grantable to custom role? |
|---|----------|--------------------|-----------------|--------------|---------------------------|
| 1 | `members.read` | `GET /members`, `GET /members/:memberId` (members.controller.ts:15,22) | `MembersReadService.list/get` | `customers_staff_select` (+ org-active not required for read) | Yes |
| 2 | `members.create` | `POST /members` (:29) | `MembersWriteService.create` | `customers_staff_insert` (org must be `active`) | Yes |
| 3 | `members.update` | `PATCH /members/:memberId` (:37) | `MembersWriteService.patch` | `customers_staff_update` (org `active`; tenant/site keys immutable) | Yes |
| 4 | `plans.read` | `GET /membership-plans`, `GET /membership-plans/:planId` (membership-plans.controller.ts:15,22) | `MembershipPlansReadService.list/get` | `membership_plans_staff_select` (no site scoping — plans are org-wide) | Yes |
| 5 | `plans.create` | `POST /membership-plans` (:29) | `MembershipPlansWriteService.create` | `membership_plans_staff_insert` + Owner-only EXISTS | **No — Owner-only (preserved)** |
| 6 | `plans.update` | `PATCH /membership-plans/:planId` (:37) | `MembershipPlansWriteService.patch` | `membership_plans_staff_update` + Owner-only EXISTS | **No — Owner-only (preserved)** |
| 7 | `memberships.read` | `GET /memberships`, `GET /memberships/:membershipId` (memberships.controller.ts:54,67) | `MembershipsReadService.list/get` | `memberships_staff_select` | Yes |
| 8 | `memberships.create` | `POST /memberships` (:80) | `MembershipsWriteService.create` | `memberships_staff_insert` (org `active`) | Yes |
| 9 | `memberships.update` | `PATCH /memberships/:membershipId` (:95) | `MembershipsWriteService.patch` | `memberships_staff_update` (org `active`) | Yes |
| 10 | `periods.read` | `GET /membership-periods`, `GET /membership-periods/:id` (financial.controller.ts:31,44) | `FinancialReadService.periods/period` | `membership_periods_staff_select` | Yes |
| 11 | `periods.generate` | `POST /membership-periods` (:53) | `FinancialWriteService.period` → `generatePeriod` (resource scope `memberships`) | `membership_periods_staff_insert` (org `active`; Owner 7-day backdate window vs manager same-day, no-backdate) | Yes |
| 12 | `payments.read` | `GET /payments`, `GET /payments/:id` (:74,87) | `FinancialReadService.payments/payment` | `payments_staff_select` (via period site) | Yes |
| — | (reserved, unbound) | cash collection, payment reversal — **no route exists** | — | — | Not assignable until a route is implemented |

Route total: 4+4+4+3+2 = **17 business routes** + `GET /v1/me/context` = **18 routes**.
Semantic total: **12 catalogue keys**, of which **10 are grantable** (keys 1-4 and 7-12, listed in
section 3) and 2, `plans.create`/`plans.update`, are **Owner-locked** in v1 and therefore not
assignable to a custom role.

## 3. Grantable vs protected system operations

- **Grantable (checkboxes, Q9):** keys 1–4, 7–12 above — individual action-level toggles, not
  module View/Manage bundles. `plans.create`/`plans.update` exist as keys but are Owner-locked.
- **Protected system (never assignable to a custom role):** staff creation/invitation and role
  assignment (Q5 Owner-only); role definition/administration (Q7a Owner-only); the Owner identity
  itself and the single-active-Owner invariant (Q12);
  `platform_admin` capability (`PlatformAdminGuard` on `/v1/admin/*`);
  organization lifecycle (`activate`/`suspend`, readiness, provisioning);
  site administration; owner-invitation issue/revoke/accept.
- `Owner` and `platform_admin` are not selectable custom roles (Q12). No predefined blanket
  Manager privilege set is approved (Q7a): every custom role starts from **zero permissions**
  (default-deny) and the Owner ticks explicit actions.

## 4. Owner/Manager → custom-role migration matrix (no accidental broadening)

| Current behaviour (16bc1f9) | Migrated equivalent | Broadening guard |
|---|---|---|
| Owner: all reads/writes org-wide, all sites, backdate window, plan writes, staff/role admin | Owner row unchanged (`role='owner'` preserved verbatim); plan writes + staff/role admin stay Owner-only checks, not catalogue keys | Owner predicate stays `role = 'owner'` exact match everywhere |
| Manager with N site assignments: member/membership/period/payment reads + member/membership/period writes scoped to assigned sites; no plan writes | Auto-created custom role (e.g. `legacy_manager`) with keys 1–4,7–12 (all except plan writes) + the same N site assignments carried over untouched | Migrated role must contain **no key the manager lacks** (especially never plan writes); zero-site managers keep zero sites and therefore keep no site-scoped access (fail closed, explicit Owner re-grant) |
| Unknown/`NULL` role values | No access (`resolveScope` FORBIDDEN, `me.service` skip) — unchanged default-deny | Any future key defaults to denied unless explicitly granted (catalogue version gate) |

## 5. Data model (one role per membership, sites separate)

- `app.custom_roles(id, organization_id, name, version)` — Owner-defined per gym.
- `app.custom_role_permissions(custom_role_id, permission_key)` — immutable key strings from
  section 2; adding a new key is a catalogue version bump, never an implicit grant.
- `app.staff_memberships.custom_role_id → custom_roles(id)` nullable during expand phase;
  effective role per membership = `custom_role_id` when set, else legacy `role` text during
  transition, else none. Enforced invariant: **exactly one effective role per active
  (`revoked_at IS NULL`) staff membership** — one partial unique index on
  `(organization_id, auth_user_id)` already exists (`staff_memberships_active_member_uidx`);
  add `CHECK (role IS NULL OR custom_role_id IS NULL)`-style mutual exclusion plus
  `CHECK (revoked_at IS NOT NULL OR custom_role_id IS NOT NULL OR role IS NOT NULL)` so an
  active membership always resolves to exactly one role.
- `app.site_assignments` untouched: site access stays a separate restriction (Q11), no
  per-user permission overrides (Q11). One role's actions apply identically at every assigned
  site (Q7b).
- Preserved: `staff_memberships_single_active_owner_uidx` (exactly one active Owner per gym),
  `staff_memberships_role_check` (contracted to `owner` + custom reference at contract phase),
  `site_assignments_active_uidx`.

## 6. Negative authorization matrix (specified behaviour at 16bc1f9, preserved post-migration)

| Case | Mechanism, layer by layer |
|---|---|
| Wrong site (manager/custom role, site not assigned) | API: `assertCustomerPermission` FORBIDDEN / locked-row NOT_FOUND; RLS: site-assignment EXISTS fails → zero rows / WITH CHECK fails |
| Wrong tenant (forged `x-organization-id`) | Never trusted: scope binds header id to JWT sub via live membership row; RLS re-checks `organization_id` per row. Cross-org access returns FORBIDDEN/empty, never cross rows |
| Suspended staff (`revoked_at` set) | Every scope lookup and every RLS policy requires `revoked_at IS NULL` → FORBIDDEN on next request |
| Suspended/provisioning organization | Writes require `o.status = 'active'` in API scope and RLS WITH CHECK; reads degrade per policy (provisioning owners get org/status only, no sites) |
| Expired/invalid JWT | `SupabaseJwtGuard` → 401 before any handler; no anonymous scope exists |
| Stale role (role edited mid-session, Q10) | No permission claim in JWT (verified `supabase-jwt.service.ts:80-88`); scope re-resolved per request → new permissions apply on the **next request** with no re-login; explicit Owner confirmation required before apply; `/v1/me/context` re-read drives UI |

## 7. Expand → migrate → contract (all layers together)

- **Expand:** add `custom_roles`, `custom_role_permissions`, `staff_memberships.custom_role_id`
  (nullable, backward compatible); extend `customer-scope.ts` to resolve the effective role and
  check catalogue keys with legacy `owner`/`manager` strings as fallback; extend `me.service.ts`
  + context DTO + web parser to surface the effective role without dropping legacy rows; add
  parallel RLS predicates (legacy OR custom) without removing existing policies.
- **Migrate:** Owner-confirmed step per gym — create custom role(s), tick keys (default from
  section 4 matrix, Owner reviews), preview affected employees (Q10), explicit confirm, apply in
  one transaction; backfill `custom_role_id` for managers; keep `role` text populated.
  **GYM-85 compatibility lands in this phase** (section 8).
- **Contract:** drop legacy `role` text values except `owner` (constraint becomes
  `role = 'owner'` + `custom_role_id` for the rest); remove legacy manager branches in scope/RLS;
  web parser stops accepting `manager`. Old deployed API stays compatible through expand+migrate
  because legacy predicates remain until contract.

## 8. GYM-85 compatibility (required in the same wave)

Migration `20261018085222_owner_staff_deactivation.sql` (branch
`feat/85-owner_deactivates_staff`, MR !84 — file confirmed visible from that branch) hard-codes:

```sql
USING (... AND role = 'manager' AND revoked_at IS NULL)
WITH CHECK (... AND role = 'manager' AND revoked_at IS NOT NULL)
```

When custom roles replace `manager`, this predicate silently stops matching custom-role staff and
deactivation no-ops. Exact replacement (both USING and WITH CHECK):

```sql
USING (... AND role IS DISTINCT FROM 'owner' AND revoked_at IS NULL)
WITH CHECK (... AND role IS DISTINCT FROM 'owner' AND revoked_at IS NOT NULL)
```

**The predicate must be `IS DISTINCT FROM`, not `<>`.** Section 7 drops legacy `role` text values
except `owner`, so custom-role staff end up with `role IS NULL`. In SQL, `NULL <> 'owner'`
evaluates to `NULL`, not `TRUE`, and a policy predicate only admits a row when it is `TRUE`.
Writing `AND role <> 'owner'` would therefore exclude every NULL-role row, and the failure would be
silent: the service's own `existing.role === 'owner'` check would pass, the UPDATE would match zero
rows, and the caller would receive the misleading idempotent `changed: false` result instead of an
error. Deactivation would no-op for exactly the custom-role staff this change exists to cover.
`IS DISTINCT FROM` is NULL-safe and admits both `manager` and NULL custom-role rows.

**The contract phase must also relax the `role` column.** Verified at `16bc1f9`:
`apps/api/src/database/schema/staff-memberships.schema.ts:28` declares `role: text('role').notNull()`
and lines 36-39 add `staff_memberships_role_check` = `role IN ('owner', 'manager')`. Storing only
`owner` in `role` while custom-role staff carry no `role` value requires dropping `NOT NULL` and
rewriting that CHECK in the same contract migration. Without it the contract migration cannot run.

The Owner-self-protection rationale is otherwise preserved: the single-active-Owner index still
guarantees at most one active Owner row, and deactivation remains a one-way `revoked_at` write with
no `revoked_at`-clearing path. Lands in the **migrate** phase, forward SQL only, together with the
matching application-side Owner check.

## 9. Migration ordering, shared-DEV slot, rollback/forward-fix, drift

- Ordering: GYM-74 design → GYM-85 lands first (predicate in section 8 rebased onto it) →
  GYM-81 schema/authorisation foundation → GYM-90–93 per-domain enforcement. No per-domain
  permission SQL before the catalogue is signed off.
- Shared DEV: at most **one applied-but-unmerged migration candidate** at a time
  (`docs/database-migrations.md`); API-only design work claims no slot. RBAC SQL is
  grants/RLS-classed → **risky**: draft MR first, isolated database CI on the exact
  SQL/catalog candidate, then authorised DEV apply with secret-free receipt.
- No rollback that deletes data: recovery is **forward-fix** (new migration superseding the
  predicate/constraint), never rewriting applied SQL or resetting shared DEV.
- Drift checks: `migrate.sh list dev` + `dry-run dev` before authoring; manifest checksums;
  `scripts/db/catalogs/<version>.json` RLS snapshot review; old-API/new-schema compatibility run
  per `docs/database-migrations.md` steps 13–14.

## 10. Acceptance matrix

| GYM-74 criterion | Where decided |
|---|---|
| Versioned catalogue, Owner-only differentiated | Sections 2 (v1, 12 keys), 3 |
| Owner/Manager mapped, no broadening | Section 4 matrix |
| One role per membership, separate site scope | Section 5 |
| Negative matrix (site/tenant/suspended/JWT/stale) | Section 6 |
| Ordering, one-candidate rule, forward-fix, drift | Section 9 |
| Pending decisions resolved or blocking | Section 11 (OPEN items name the blocked work) |

## 11. Open product decisions (no invented answers)

1. **OPEN — cross-gym staff identity:** one role is per **organization staff membership**
   (recommended: matches Q7b "for the gym" wording and existing unique index); whether a person
   working at two gyms gets independent roles per gym is assumed yes but needs explicit sign-off.
   Blocks GYM-81 identity modelling if decided otherwise.
2. **OPEN — role deletion with assigned users:** options (a) forbid deletion while assigned
   (recommended, safest), (b) forced reassign on delete. Blocks GYM-81 constraint design.
3. **OPEN — zero-site staff default:** recommended fail-closed (no site-scoped access until the
   Owner grants a site). Blocks GYM-90 read-contract tests.
4. **OPEN — new permission keys post-v1** (e.g. future cash/reversal routes): default-deny for
   existing roles until the Owner opts in; catalogue version recorded on the role. Needs sign-off
   before GYM-90–93 bind keys to routes.
5. Reactivation stays unapproved (Q14) — out of scope, recorded not decided.
