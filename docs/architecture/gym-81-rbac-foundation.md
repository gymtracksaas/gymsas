# GYM-81 — RBAC schema and live authorization foundation

- Issue: GYM-81 (parent GYM-71). **Implemented foundation + one Member-read
  canary — not full RBAC rollout.**
- Design source: [GYM-74 catalogue](gym-74-custom-rbac-catalog.md) (verified at
  `16bc1f9`). This file records what GYM-81 actually built on top of it.
- Expand phase only. No legacy Owner/Manager behaviour is removed, no staff row
  is migrated, and no custom role exists in any environment.

## What this foundation adds

| Layer | Artefact |
|---|---|
| SQL (expand) | `supabase/migrations/20261019120000_rbac_foundation.sql` |
| Drizzle | `apps/api/src/database/schema/staff-roles.schema.ts`, `staff-memberships.schema.ts` |
| Catalogue | `apps/api/src/authorization/permission-catalog.ts` (v1: 12 keys, 10 grantable) |
| Rollout gate | `apps/api/src/authorization/rbac-rollout.ts` (`RBAC_CUSTOM_ROLE_ACTIONS`) |
| Evaluator | `apps/api/src/authorization/authorize-action.ts` and `customer-scope.ts` |
| Canary | `members.read` on `GET /members`, `GET /members/:memberId` |
| RLS canary | `customers_staff_select` (custom branch), `context_sites_select` |

### Data model — one effective role per active membership

- `app.staff_roles` — Owner-defined, organisation-scoped role. `staff_roles_reserved_name_check`
  rejects `owner`/`platform_admin`; `staff_roles_org_name_uidx` is case-insensitive unique.
- `app.staff_role_permissions` — immutable catalogue keys. `staff_role_permissions_key_check`
  pins the storable set to the ten **grantable** v1 keys, so `plans.create`/`plans.update`
  (Owner-locked) cannot be stored even by a future application bug.
- `app.staff_memberships.custom_role_id` — nullable, composite FK
  `(organization_id, custom_role_id) -> staff_roles(organization_id, id)`, so a membership can
  only reference a role of its own organisation. `ON DELETE RESTRICT` implements the design's
  conservative "an assigned role cannot be deleted" position (GYM-74 open item 2, option a).
- `role` is now nullable. Two CHECKs make the effective role exact:
  `staff_memberships_role_exclusive_check` (`role IS NULL OR custom_role_id IS NULL`) and
  `staff_memberships_effective_role_check` (an active row must carry one). A custom role can
  therefore never masquerade as the protected Owner.
- Preserved unchanged: `staff_memberships_single_active_owner_uidx`,
  `staff_memberships_active_member_uidx`, and every legacy RLS predicate except the three below.

### Runtime grants are read-only except for the GYM-82 role insert

`gymtrack_runtime` received `SELECT` only on the two new tables in GYM-81 — no
`INSERT`, `UPDATE` or `DELETE` — so no runtime path could create a role or
pair a membership with one. Both tables are `ENABLE`/`FORCE ROW LEVEL
SECURITY`, and their `SELECT` policies require a live membership in the role's
organisation.

**GYM-82 follow-up.** An Owner can now create a role definition, so
`20261019210000_staff_role_management.sql` adds a narrowly scoped runtime
`INSERT`:

- `INSERT (organization_id, name, catalog_version)` on `app.staff_roles` and
  `INSERT (staff_role_id, permission_key)` on `app.staff_role_permissions`.
  The role id and the timestamps stay the database's to generate. No
  table-level `INSERT`, no `UPDATE`, no `DELETE`.
- Two INSERT policies that prove, inside the live restricted-runtime
  transaction, that the caller holds a live Owner membership in the target
  organisation and that the organisation is active. A permission insert must
  target a role of such an organisation, so a cross-organisation role id fails.
- **The member `SELECT` policies are unchanged.** They are what lets custom
  staff resolve their own permissions; replacing them with an Owner-only
  `SELECT` would break permission resolution for every custom principal. The
  Owner-only role *directory* is an API boundary, not a database `SELECT`
  boundary.

The reserved-name `CHECK`, the per-organisation `lower(btrim(name))` unique
index, the permission primary key and `CHECK`, `FORCE RLS` and every staff
membership/site/Owner invariant are untouched. There is no new table, no
`SECURITY DEFINER` bypass and no new privileged transaction setting.

## The rollout gate

Custom-role enforcement is deny-by-default per action. Two independent switches must both be on:

1. **Route binding.** A route declares its exact action through
   `CustomerOperation.permission`. Only `GET /members` and `GET /members/:memberId` declare one
   (`members.read`); every other customer route declares none, so a custom role can never reach
   it. `resourcePermissions` additionally rejects a key declared against the wrong resource, and
   `staff` allows no key at all.
2. **Deployment activation.** `RBAC_CUSTOM_ROLE_ACTIONS` lists the activated keys. It is empty by
   default, so the deployed API denies every custom principal everywhere — including the canary —
   even if a custom membership existed.

Denials are total and unconditional for: unknown/unrecognised role, `role IS NULL` with no custom
role, removed membership, absent grant, unknown or undeclared action, Owner-locked key, wrong
site, wrong tenant, suspended-organization write, and any disabled rollout state. The decision is
re-read from live rows inside the same restricted-runtime transaction as the operation, so a
permission removal or deactivation applies to an already-issued valid JWT on its next request.

### The canary and its isolation

The one controlled canary is `members.read`: its RLS predicate
(`customers_staff_select`) admits a custom-role member only at their own assigned sites and only
when the role grants `members.read`. **No sibling domain is touched** — `memberships`,
`membership_plans`, `membership_periods`, `payments` and `staff_memberships` keep their legacy
predicates, so a custom principal reads zero rows there at the database layer as well as in the
API. The permissive predicate is combined with `OR`, and each branch re-checks organisation, live
membership and site inside the subquery, so the addition cannot widen an existing branch.

The canary is exercised two ways: `apps/api/test/rbac-canary.integration.test.ts` against a real
isolated PostgreSQL cluster through the real HTTP/service path with an activated rollout, and the
same suite with the disabled rollout proving the deployed default denies. `authorizeAction` is
asserted to decide identically to the route, because both compose the same
`resolveScope`/`assertCustomerPermission` helpers.

## Reviewed residual (pre-existing) — `context_sites_select`

`context_sites_select` on `app.sites` (and its pre-GYM-81 form in
`20261001100914_database_security_foundation.sql`) keys on the **organization**, not on the
caller, and does not itself check `staff_memberships.revoked_at`. Because permissive policies OR
together and a policy subquery is evaluated under the subquery relation's own policies, this
policy exposes the sites of any organization that contains an owner, manager or custom membership
with a site assignment — including from a revoked membership — to any restricted-runtime
transaction. GYM-81's custom branch extends which organizations qualify (an org whose only
membership is a custom one), but the shape of the gap is unchanged.

It is **not reachable over HTTP**. Every site read filters on the caller's live membership or
organization: `MeService.findOrganizationSites` and `findAssignedSites` are reached only for a
membership returned by `findActiveMemberships` (which requires `revoked_at IS NULL`), and
`requireMemberSite` scopes by `organization_id` inside an already-resolved customer scope. The
reviewed fix — binding the policy to `gymtrack.auth_user_id` and `revoked_at IS NULL` — was
rejected because `admin-lifecycle` and `admin-provisioning` read `app.sites` for an organization
the caller is not a staff member of (organization lifecycle `siteCount`, provisioning checks), so
the binding would break platform-admin provisioning. This is recorded here rather than silently
accepted; revisit if a future route reads `app.sites` without a membership or organization filter.

## GYM-85 compatibility

`docs/security/gym-85-rls-residual-risk-acceptance.md` triggered review of the deactivation
predicate when GYM-81 lands. The predicate `role = 'manager'` silently stops matching
custom-role staff (whose `role IS NULL`), so both the SQL policy `owner_staff_deactivate_update`
and the Drizzle write predicate now use the NULL-safe **`role IS DISTINCT FROM 'owner'`** — never
`role <> 'owner'`, which evaluates to `NULL` for a NULL role and would silently no-op with a
misleading `changed: false`. Owner protection is unchanged: the one-active-Owner index and the
application's `existing.role === 'owner'` guard both still exclude the protected Owner row. The
API's `StaffMember.role` and the web staff contract now accept `null` and render "Custom role",
and `canDeactivateStaff` offers deactivation to any non-Owner staff row.

## Additive context representation

`GET /v1/me/context` gains `role: "custom"` plus `customRole: { id, name, permissions }` for a
custom membership. Legacy organizations are byte-identical, and a custom role is never returned
as `manager`. The web normalizer (`apps/web/src/lib/api/me-context.ts`) rejects a `custom` role
without valid detail and a legacy role that carries detail, and the presentation/routing helpers
label a custom role from its own name. A custom membership is surfaced in context **only while
custom-role enforcement is activated**; otherwise it stays invisible exactly as an unrecognised
role does today.

## Not done here

- Route enforcement for Memberships and the Financial routes: GYM-92, GYM-93.
  Member (GYM-90) and Plan (GYM-91) route bindings are merged; the actions an
  implemented route binds today are listed in
  `apps/api/src/authorization/implemented-actions.ts`.
- Role administration: GYM-82 ships creating, listing and inspecting role
  definitions. Renaming, deleting, editing the permissions of an assigned role
  and assigning a role to a staff member are GYM-84 and GYM-89.
- Staff invitation and site reassignment: GYM-83, GYM-89.
- The **contract** phase (dropping the legacy `manager` value and its predicates, making
  `role`'s remaining value exactly `owner`): deferred until every route is migrated.
- **Open decisions (unchanged, from GYM-74 section 11):** cross-gym staff identity confirmation;
  role deletion with assigned users (this migration takes the conservative RESTRICT default);
  zero-site staff default (fail-closed behaviour is implemented and tested); new permission keys
  after v1; reactivation (still unapproved).

Enabling custom staff in an environment is a deliberate, reviewed rollout step, not a
consequence of this migration.
