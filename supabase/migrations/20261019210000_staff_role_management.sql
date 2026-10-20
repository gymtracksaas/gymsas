-- GYM-82 — Owner-managed organization-scoped custom staff roles.
--
-- This migration adds the narrow runtime access the Owner role directory
-- needs: the ability to INSERT a role row and its permission rows. It grants
-- nothing else.
--
-- Design constraints (from the reviewed GYM-81 foundation):
--   * The role and permission tables keep their existing member SELECT
--     policies. Custom staff resolve their own permissions through them, so
--     replacing them with an Owner-only SELECT would break permission
--     resolution for every custom principal. The HTTP role-directory boundary
--     is Owner-only in the API, not in the database's SELECT policies.
--   * FORCE RLS, `staff_roles_reserved_name_check`, the per-organization
--     `staff_roles_org_name_uidx`, `staff_role_permissions_key_check` and the
--     primary key are untouched. No table is created, no constraint is
--     dropped, no SECURITY DEFINER helper is introduced and no privileged
--     transaction setting is added.
--   * No UPDATE or DELETE privilege is granted on either table. A role that
--     is already assigned to staff is not editable through this path, and no
--     runtime path can rename or remove a role.
--
-- The INSERT policies prove, from inside the live restricted-runtime
-- transaction, that:
--   1. the caller holds a live Owner membership in the target organization
--      (`app.staff_memberships` row with role = 'owner', revoked_at IS NULL,
--      bound to the transaction's verified `gymtrack.auth_user_id`), and
--   2. the organization is active.
--
-- A permission insert additionally has to target a role inserted in the same
-- transaction, so this grant can never change a role that already exists.
--
-- A policy on `app.staff_roles` may subquery `app.staff_memberships`: the
-- PostgreSQL "infinite recursion detected in policy" limitation applies to a
-- policy subquerying its OWN relation (see the GYM-85 note on
-- `app.staff_memberships`), not to a policy on a different relation. The
-- membership subquery is evaluated under the membership table's own policies,
-- so the caller's own live membership row is what satisfies it — a Manager,
-- a custom-role staff member and a Platform Admin without a gym Owner
-- membership never satisfy `role = 'owner'`.
--
-- The permission INSERT is bound to the role row it grants: the target role
-- must live in an organization where the caller is a live Owner, and the
-- membership SELECT policy already hides another organization's roles from
-- this caller, so a cross-organization role id cannot be used.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Narrow runtime INSERT. Column-scoped, so the role id and the creation
--    timestamp stay the database's to generate and a caller can never choose
--    them. No table-level INSERT, no UPDATE, no DELETE.
-- ---------------------------------------------------------------------------
REVOKE INSERT ON app.staff_roles, app.staff_role_permissions FROM gymtrack_runtime;

GRANT INSERT (organization_id, name, catalog_version)
  ON app.staff_roles TO gymtrack_runtime;
GRANT INSERT (staff_role_id, permission_key)
  ON app.staff_role_permissions TO gymtrack_runtime;

-- Business tables are never a browser Data API surface.
REVOKE ALL ON app.staff_roles, app.staff_role_permissions
  FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Role INSERT: live Owner membership in the target organization + active
--    organization. The organization id comes from the row being inserted, not
--    from a request value the policy trusts.
-- ---------------------------------------------------------------------------
CREATE POLICY staff_roles_owner_insert ON app.staff_roles
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    EXISTS (SELECT 1 FROM app.staff_memberships m
      WHERE m.organization_id = staff_roles.organization_id
        AND m.auth_user_id =
          NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL
        AND m.role = 'owner')
    AND EXISTS (SELECT 1 FROM app.organizations o
      WHERE o.id = staff_roles.organization_id AND o.status = 'active')
  );

-- ---------------------------------------------------------------------------
-- 3. Permission INSERT: the grant must belong to a role of an organization
--    where the caller is a live Owner and the organization is active. The
--    staff_roles subquery is evaluated under the member SELECT policy, so a
--    role of another organization is not even visible to this caller.
--
--    The role must additionally have been inserted in THIS transaction:
--    `app.staff_roles.created_at` defaults to `now()`, and `now()` IS
--    `transaction_timestamp()` in PostgreSQL, so the comparison is exact and a
--    role inserted earlier has an earlier `created_at`. This is what keeps the
--    runtime grant a creation capability only: a role that already exists, and
--    in particular an assigned role, can be read but never have a permission
--    attached to it through this migration. Note what this does and does not
--    prove: it proves the role was inserted in this transaction, not that this
--    request created it — a second role inserted earlier in the same
--    transaction would satisfy it too. The API inserts exactly one role per
--    transaction, so the two facts coincide there. Changing the permissions of
--    an assigned role is GYM-84's surface and needs its own reviewed policy.
--
--    The permission insert must stay inside the same `withIdentityWrite`
--    transaction as the role insert: the transaction timestamp is what binds
--    the grant to the role.
-- ---------------------------------------------------------------------------
CREATE POLICY staff_role_permissions_owner_insert ON app.staff_role_permissions
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    EXISTS (SELECT 1 FROM app.staff_roles r
      WHERE r.id = staff_role_permissions.staff_role_id
        AND r.created_at = transaction_timestamp()
        AND EXISTS (SELECT 1 FROM app.staff_memberships m
          WHERE m.organization_id = r.organization_id
            AND m.auth_user_id =
              NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
            AND m.revoked_at IS NULL
            AND m.role = 'owner')
        AND EXISTS (SELECT 1 FROM app.organizations o
          WHERE o.id = r.organization_id AND o.status = 'active'))
  );

COMMIT;
