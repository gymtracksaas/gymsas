-- GYM-92 — custom-role permissions for the existing Membership operations.
--
-- Forward RLS alteration only. Recreates the three policies on app.memberships
-- with a least-privilege custom branch next to the untouched legacy
-- Owner/Manager branches:
--
--   memberships_staff_select  -> custom branch keyed on memberships.read
--   memberships_staff_insert  -> custom branch keyed on memberships.create
--   memberships_staff_update  -> custom branch keyed on memberships.update
--
-- The API binds the four Membership routes to exactly those actions
-- (apps/api/src/memberships/memberships-read.service.ts and
-- apps/api/src/memberships/memberships-write.service.ts); without a matching
-- database predicate an authorized custom role would pass the API checks and
-- still see zero rows.
--
-- Each custom branch is conjunctive and narrow:
--   * a LIVE membership (revoked_at IS NULL) in the membership's organization,
--   * the same membership's actual custom role (custom_role_id IS NOT NULL),
--   * an actual site assignment for the row's site, and
--   * that role's actual grant for the exact action.
-- Writes additionally require an active organization, exactly like the legacy
-- branch. The organization comes from the membership row, never from a request
-- value or a transaction-local scope an unprivileged caller could set, so a
-- forged organization header cannot widen it.
--
-- SELECT stays READ-KEYED: only memberships.read admits a custom principal to
-- read membership rows. A write grant never implies general read visibility.
-- Consequence, recorded here rather than silently worked around: a role that
-- holds memberships.create/memberships.update without memberships.read can
-- satisfy the INSERT/UPDATE policies, but the contracted POST/PATCH responses
-- echo the affected row, and PostgreSQL applies the SELECT policy's USING
-- expression to that echo. Such write-only combinations therefore cannot
-- complete the contracted response under these policies; the API denies them
-- fail-closed with FORBIDDEN (the same write-without-read boundary GYM-90
-- decided for Members) and persists nothing.
--
-- Preserved unchanged: the legacy Owner and Manager branches (including the
-- zero-site Manager read), the active-organization requirement on writes,
-- FORCE RLS, every CHECK constraint, the composite Member/Plan/site foreign
-- keys, the date-only semantics and every financial trigger and snapshot
-- (20261016230406_payment_commands_integrity.sql). No GRANT change: the
-- runtime already holds SELECT plus the narrow INSERT/UPDATE column lists the
-- write paths use. No sibling-domain policy is touched: members, plans,
-- periods and payments keep exactly the predicates GYM-81/90/91 left them, so
-- a custom principal still reads zero rows where no branch was added.
BEGIN;

-- ---------------------------------------------------------------------------
-- SELECT: legacy Owner/Manager branch plus a memberships.read custom branch.
-- ---------------------------------------------------------------------------
DROP POLICY memberships_staff_select ON app.memberships;

CREATE POLICY memberships_staff_select ON app.memberships
  FOR SELECT TO gymtrack_runtime
  USING ((
    (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = memberships.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND (m.role = 'owner'
            OR (m.role = 'manager' AND EXISTS (
              SELECT 1 FROM app.site_assignments a
              WHERE a.organization_id = memberships.organization_id
                AND a.staff_membership_id = m.id
                AND a.site_id = memberships.site_id
                AND a.revoked_at IS NULL))))
    )
    OR (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = memberships.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM app.site_assignments a
            WHERE a.organization_id = memberships.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = memberships.site_id
              AND a.revoked_at IS NULL)
          AND EXISTS (
            SELECT 1 FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'memberships.read'))
    )
  ));

-- ---------------------------------------------------------------------------
-- INSERT: legacy Owner/Manager branch plus a memberships.create custom branch.
-- ---------------------------------------------------------------------------
DROP POLICY memberships_staff_insert ON app.memberships;

CREATE POLICY memberships_staff_insert ON app.memberships
  FOR INSERT TO gymtrack_runtime
  WITH CHECK ((
    (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = memberships.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND (m.role = 'owner'
            OR (m.role = 'manager' AND EXISTS (
              SELECT 1 FROM app.site_assignments a
              WHERE a.organization_id = memberships.organization_id
                AND a.staff_membership_id = m.id
                AND a.site_id = memberships.site_id
                AND a.revoked_at IS NULL))))
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = memberships.organization_id AND o.status = 'active')
    )
    OR (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = memberships.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM app.site_assignments a
            WHERE a.organization_id = memberships.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = memberships.site_id
              AND a.revoked_at IS NULL)
          AND EXISTS (
            SELECT 1 FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'memberships.create'))
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = memberships.organization_id AND o.status = 'active')
    )
  ));

-- ---------------------------------------------------------------------------
-- UPDATE: legacy Owner/Manager branch plus a memberships.update custom branch.
-- USING gates the old row, WITH CHECK the new row.
--
-- The policy's WITH CHECK does NOT by itself prevent a mutation of
-- organization_id, site_id or customer_id: it re-tests the legacy/custom
-- predicates against the new row, and a new row that still satisfies them
-- passes. The database-level immutability guarantee is the runtime column
-- grant in 20261004120849_customer_memberships.sql:84
-- (GRANT UPDATE (membership_plan_id, start_date, end_date, status, updated_at)),
-- which withholds UPDATE on the tenant/site/customer columns from
-- gymtrack_runtime. The persistence contract also never writes them (GYM-39).
-- ---------------------------------------------------------------------------
DROP POLICY memberships_staff_update ON app.memberships;

CREATE POLICY memberships_staff_update ON app.memberships
  FOR UPDATE TO gymtrack_runtime
  USING ((
    (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = memberships.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND (m.role = 'owner'
            OR (m.role = 'manager' AND EXISTS (
              SELECT 1 FROM app.site_assignments a
              WHERE a.organization_id = memberships.organization_id
                AND a.staff_membership_id = m.id
                AND a.site_id = memberships.site_id
                AND a.revoked_at IS NULL))))
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = memberships.organization_id AND o.status = 'active')
    )
    OR (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = memberships.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM app.site_assignments a
            WHERE a.organization_id = memberships.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = memberships.site_id
              AND a.revoked_at IS NULL)
          AND EXISTS (
            SELECT 1 FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'memberships.update'))
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = memberships.organization_id AND o.status = 'active')
    )
  ))
  WITH CHECK ((
    (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = memberships.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND (m.role = 'owner'
            OR (m.role = 'manager' AND EXISTS (
              SELECT 1 FROM app.site_assignments a
              WHERE a.organization_id = memberships.organization_id
                AND a.staff_membership_id = m.id
                AND a.site_id = memberships.site_id
                AND a.revoked_at IS NULL))))
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = memberships.organization_id AND o.status = 'active')
    )
    OR (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = memberships.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM app.site_assignments a
            WHERE a.organization_id = memberships.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = memberships.site_id
              AND a.revoked_at IS NULL)
          AND EXISTS (
            SELECT 1 FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'memberships.update'))
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = memberships.organization_id AND o.status = 'active')
    )
  ));

COMMIT;
