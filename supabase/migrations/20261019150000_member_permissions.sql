-- GYM-90 — custom-role permissions for the existing Member operations.
--
-- Forward RLS alteration only. Adds least-privilege custom branches to the
-- INSERT and UPDATE policies on app.customers, each keyed on its exact action
-- (members.create for INSERT, members.update for UPDATE) plus the same
-- tenant/site/organization-status boundaries the legacy branches enforce.
--
-- The SELECT policy (customers_staff_select, GYM-81 canary) is deliberately
-- UNCHANGED: it stays keyed on members.read only. A read grant must never
-- authorize a write, and a write grant must never imply general read
-- visibility. Consequence, recorded here rather than silently worked around:
-- a role that holds members.create/members.update without members.read can
-- satisfy the INSERT/UPDATE policies, but PostgreSQL applies the SELECT
-- policy's USING expression to UPDATE row visibility and to INSERT/UPDATE ...
-- RETURNING output, and the API's contracted POST/PATCH responses echo the
-- affected row. Such write-only combinations therefore cannot complete the
-- contracted response under these policies; whether they must be denied
-- fail-closed at the API or co-granted with read is an explicit product
-- decision (GYM-90 write-without-read boundary), not something this migration
-- presumes by loosening SELECT.
--
-- Preserved unchanged: legacy Owner/Manager branches, the active-organization
-- requirement on writes, FORCE RLS, all constraints, all runtime grants
-- (no GRANT changes: the INSERT/UPDATE column lists already cover the
-- write paths), and every sibling-domain policy (plans, memberships,
-- periods, payments stay exactly as GYM-81 left them).
BEGIN;

-- ---------------------------------------------------------------------------
-- INSERT: legacy Owner/Manager branch plus a members.create custom branch.
-- ---------------------------------------------------------------------------
DROP POLICY customers_staff_insert ON app.customers;

CREATE POLICY customers_staff_insert ON app.customers
  FOR INSERT TO gymtrack_runtime
  WITH CHECK ((
    (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = customers.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND (m.role = 'owner'
            OR (m.role = 'manager' AND EXISTS (
              SELECT 1 FROM app.site_assignments a
              WHERE a.organization_id = customers.organization_id
                AND a.staff_membership_id = m.id
                AND a.site_id = customers.site_id
                AND a.revoked_at IS NULL))))
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = customers.organization_id AND o.status = 'active')
    )
    OR (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = customers.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM app.site_assignments a
            WHERE a.organization_id = customers.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = customers.site_id
              AND a.revoked_at IS NULL)
          AND EXISTS (
            SELECT 1 FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'members.create'))
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = customers.organization_id AND o.status = 'active')
    )
  ));

-- ---------------------------------------------------------------------------
-- UPDATE: legacy Owner/Manager branch plus a members.update custom branch.
-- USING gates the old row, WITH CHECK the new row; tenant/site keys stay
-- immutable because the persistence contract never writes them (GYM-39).
-- ---------------------------------------------------------------------------
DROP POLICY customers_staff_update ON app.customers;

CREATE POLICY customers_staff_update ON app.customers
  FOR UPDATE TO gymtrack_runtime
  USING ((
    (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = customers.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND (m.role = 'owner'
            OR (m.role = 'manager' AND EXISTS (
              SELECT 1 FROM app.site_assignments a
              WHERE a.organization_id = customers.organization_id
                AND a.staff_membership_id = m.id
                AND a.site_id = customers.site_id
                AND a.revoked_at IS NULL))))
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = customers.organization_id AND o.status = 'active')
    )
    OR (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = customers.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM app.site_assignments a
            WHERE a.organization_id = customers.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = customers.site_id
              AND a.revoked_at IS NULL)
          AND EXISTS (
            SELECT 1 FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'members.update'))
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = customers.organization_id AND o.status = 'active')
    )
  ))
  WITH CHECK ((
    (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = customers.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND (m.role = 'owner'
            OR (m.role = 'manager' AND EXISTS (
              SELECT 1 FROM app.site_assignments a
              WHERE a.organization_id = customers.organization_id
                AND a.staff_membership_id = m.id
                AND a.site_id = customers.site_id
                AND a.revoked_at IS NULL))))
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = customers.organization_id AND o.status = 'active')
    )
    OR (
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = customers.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM app.site_assignments a
            WHERE a.organization_id = customers.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = customers.site_id
              AND a.revoked_at IS NULL)
          AND EXISTS (
            SELECT 1 FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'members.update'))
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = customers.organization_id AND o.status = 'active')
    )
  ));

COMMIT;
