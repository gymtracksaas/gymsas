-- GYM-81 — organisation-scoped custom staff roles and the live authorization
-- foundation.
--
-- This is an EXPAND migration. It adds custom-role storage and the columns the
-- evaluator needs, without removing or rewriting any legacy Owner/Manager
-- behaviour. It does not migrate any staff row, does not create a role, and
-- does not grant runtime write access to roles. Role administration, staff
-- invitation and per-domain route enforcement are separate downstream work
-- (GYM-84, GYM-90–93).
--
-- Design source: docs/architecture/gym-74-custom-rbac-catalog.md (verified at
-- 16bc1f9) and docs/security/gym-85-rls-residual-risk-acceptance.md, whose
-- stated review trigger is exactly the NULL-safe deactivation predicate below.
--
-- Data model (one effective role per active staff membership, sites separate):
--   * app.staff_roles               — Owner-defined role per organisation.
--   * app.staff_role_permissions    — immutable catalogue keys granted to a role.
--   * app.staff_memberships.custom_role_id — the role that governs a membership.
--
-- The permission keys a role may store are bounded by a CHECK to exactly the
-- grantable v1 catalogue keys. Protected operations (Owner identity,
-- staff/role administration, plan pricing writes) have no storable key, so a
-- custom role can never be given them, even by a future application bug. The
-- application catalogue in apps/api/src/authorization/permission-catalog.ts is
-- asserted to match this set by a unit test.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Custom role definitions (organisation-scoped).
-- ---------------------------------------------------------------------------
CREATE TABLE app.staff_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE CASCADE,
  name varchar(60) NOT NULL CHECK (btrim(name) <> ''),
  catalog_version integer NOT NULL DEFAULT 1 CHECK (catalog_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Composite target for the membership foreign key: a membership can only
  -- reference a role from its own organisation.
  CONSTRAINT staff_roles_org_id_key UNIQUE (organization_id, id),
  -- Reserved names are never selectable custom roles (Round 1 Q12). Case- and
  -- whitespace-insensitive so "Owner" or " platform_admin " cannot masquerade.
  CONSTRAINT staff_roles_reserved_name_check
    CHECK (lower(btrim(name)) NOT IN ('owner', 'platform_admin'))
);

-- One role name per organisation, case-insensitively.
CREATE UNIQUE INDEX staff_roles_org_name_uidx
  ON app.staff_roles (organization_id, lower(btrim(name)));

-- ---------------------------------------------------------------------------
-- 2. Grants attached to a role. Immutable catalogue keys from GYM-74 section 2;
--    the set here is the 10 grantable keys. plans.create / plans.update stay
--    Owner-only and are deliberately not storable.
-- ---------------------------------------------------------------------------
CREATE TABLE app.staff_role_permissions (
  staff_role_id uuid NOT NULL REFERENCES app.staff_roles(id) ON DELETE CASCADE,
  permission_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_role_permissions_pkey PRIMARY KEY (staff_role_id, permission_key),
  CONSTRAINT staff_role_permissions_key_check CHECK (permission_key IN (
    'members.read', 'members.create', 'members.update',
    'plans.read',
    'memberships.read', 'memberships.create', 'memberships.update',
    'periods.read', 'periods.generate',
    'payments.read'
  ))
);

ALTER TABLE app.staff_roles OWNER TO postgres;
ALTER TABLE app.staff_role_permissions OWNER TO postgres;

-- ---------------------------------------------------------------------------
-- 3. Membership -> effective role. Exactly one of (legacy role, custom role)
--    governs an active membership; a revoked row may carry neither.
-- ---------------------------------------------------------------------------
-- Expand only: the legacy text role becomes optional so a custom-role staff
-- member stores no fabricated legacy value. Legacy Owner/Manager rows keep
-- their exact existing value; every legacy predicate stays valid.
ALTER TABLE app.staff_memberships ALTER COLUMN role DROP NOT NULL;
ALTER TABLE app.staff_memberships ADD COLUMN custom_role_id uuid;

ALTER TABLE app.staff_memberships DROP CONSTRAINT staff_memberships_role_check;
ALTER TABLE app.staff_memberships ADD CONSTRAINT staff_memberships_role_check
  CHECK (role IS NULL OR role IN ('owner', 'manager'));

-- An active membership always resolves to exactly one role. Combined with the
-- mutual-exclusion check below this is exactly one; revoked rows may hold none.
ALTER TABLE app.staff_memberships ADD CONSTRAINT staff_memberships_effective_role_check
  CHECK (revoked_at IS NOT NULL OR role IS NOT NULL OR custom_role_id IS NOT NULL);

-- Contradictory representation guard: a row is either a legacy role or a custom
-- role, never both (so a custom role can never masquerade as the protected
-- Owner). Protected Owner rows keep role = 'owner' and custom_role_id IS NULL.
ALTER TABLE app.staff_memberships ADD CONSTRAINT staff_memberships_role_exclusive_check
  CHECK (role IS NULL OR custom_role_id IS NULL);

-- Cross-organisation assignment is rejected by the composite key, not by the
-- application. ON DELETE RESTRICT enforces the design's conservative "a role
-- assigned to staff cannot be deleted" position (GYM-74 open item 2, option a);
-- reassignment on delete remains unapproved GYM-84 work.
ALTER TABLE app.staff_memberships ADD CONSTRAINT staff_memberships_custom_role_fkey
  FOREIGN KEY (organization_id, custom_role_id)
  REFERENCES app.staff_roles (organization_id, id) ON DELETE RESTRICT;

CREATE INDEX staff_memberships_org_custom_role_idx
  ON app.staff_memberships (organization_id, custom_role_id);

-- ---------------------------------------------------------------------------
-- 4. Restricted-runtime access. SELECT only: role administration is not a
--    runtime capability in this ticket, and the evaluator only reads.
-- ---------------------------------------------------------------------------
REVOKE ALL ON app.staff_roles, app.staff_role_permissions
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

GRANT SELECT ON app.staff_roles, app.staff_role_permissions TO gymtrack_runtime;

ALTER TABLE app.staff_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.staff_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.staff_role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.staff_role_permissions FORCE ROW LEVEL SECURITY;

-- A role is visible only inside an organisation the verified caller is still a
-- live member of. The organisation comes from the membership row, never from a
-- request value or a transaction-local scope an unprivileged caller could set.
CREATE POLICY staff_roles_member_select ON app.staff_roles
  FOR SELECT TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM app.staff_memberships m
    WHERE m.organization_id = staff_roles.organization_id
      AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND m.revoked_at IS NULL));

CREATE POLICY staff_role_permissions_member_select ON app.staff_role_permissions
  FOR SELECT TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM app.staff_roles r
    JOIN app.staff_memberships m ON m.organization_id = r.organization_id
    WHERE r.id = staff_role_permissions.staff_role_id
      AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND m.revoked_at IS NULL));

-- ---------------------------------------------------------------------------
-- 5. GYM-85 deactivation predicate -> NULL-safe. `role = 'manager'` silently
--    stops matching once custom staff carry role IS NULL, so deactivation would
--    no-op for exactly the staff it must still cover. `IS DISTINCT FROM 'owner'`
--    is NULL-safe and still excludes the protected Owner row (the one-active-
--    Owner index guarantees at most one, and the application refuses it too).
--    `role <> 'owner'` is NOT used: NULL <> 'owner' is NULL, not TRUE.
-- ---------------------------------------------------------------------------
DROP POLICY owner_staff_deactivate_update ON app.staff_memberships;

CREATE POLICY owner_staff_deactivate_update ON app.staff_memberships
  FOR UPDATE TO gymtrack_runtime
  USING (
    organization_id =
      NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND role IS DISTINCT FROM 'owner'
    AND revoked_at IS NULL
  )
  WITH CHECK (
    organization_id =
      NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND role IS DISTINCT FROM 'owner'
    AND revoked_at IS NOT NULL
  );

-- ---------------------------------------------------------------------------
-- 6. Canary RLS: the ONE migrated business domain is `members.read` against
--    app.customers. A custom-role member reads member rows only at their own
--    assigned sites and only when their role grants members.read. Every other
--    business table (memberships, plans, periods, payments) keeps its legacy
--    predicate, so a custom principal sees zero rows there — fail closed at the
--    database, not only in the API.
--
--    This predicate is reachable only through a membership with custom_role_id
--    set, which no runtime path can create (runtime has no role/pairing write
--    grant). The API additionally denies every custom principal while the
--    rollout gate is disabled.
-- ---------------------------------------------------------------------------
DROP POLICY customers_staff_select ON app.customers;

CREATE POLICY customers_staff_select ON app.customers
  FOR SELECT TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM app.staff_memberships m
    WHERE m.organization_id = customers.organization_id
      AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND m.revoked_at IS NULL
      AND (
        m.role = 'owner'
        OR (m.role = 'manager' AND EXISTS (
          SELECT 1 FROM app.site_assignments a
          WHERE a.organization_id = customers.organization_id
            AND a.staff_membership_id = m.id
            AND a.site_id = customers.site_id
            AND a.revoked_at IS NULL))
        OR (m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM app.site_assignments a
            WHERE a.organization_id = customers.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = customers.site_id
              AND a.revoked_at IS NULL)
          AND EXISTS (
            SELECT 1 FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'members.read'))
      )));

-- Site visibility for the assigned-sites read (custom roles alongside the
-- legacy Manager). Mirrors the existing predicate exactly, adding only the
-- custom branch.
--
-- Reviewed residual, pre-existing and not introduced here: this policy keys on
-- the organization, not on the caller, and does not itself check
-- staff_memberships.revoked_at. A policy subquery is evaluated under the
-- subquery relation's own policies, and permissive policies OR together, so a
-- revoked membership's sites remain visible to any restricted-runtime
-- transaction for that organization. It is not reachable over HTTP: every site
-- read (me.service.findAssignedSites / findOrganizationSites, requireMemberSite)
-- keys on the caller's already-live-filtered membership or organization. Binding
-- this policy to gymtrack.auth_user_id would instead deny the platform-admin
-- lifecycle and provisioning reads of app.sites, which are not staff
-- memberships. Recorded in docs/architecture/gym-81-rbac-foundation.md.
DROP POLICY context_sites_select ON app.sites;

CREATE POLICY context_sites_select ON app.sites
  FOR SELECT TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM app.staff_memberships m
    WHERE m.organization_id = sites.organization_id
      AND (m.role = 'owner'
        OR ((m.role = 'manager' OR m.custom_role_id IS NOT NULL) AND EXISTS (
          SELECT 1 FROM app.site_assignments a
          WHERE a.staff_membership_id = m.id
            AND a.organization_id = sites.organization_id
            AND a.site_id = sites.id)))));

COMMIT;
