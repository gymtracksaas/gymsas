-- GYM-85 — Owner deactivates staff.
--
-- Deactivation reuses the existing app.staff_memberships.revoked_at column and
-- the existing request-time membership checks; no new status table or revocation
-- model is introduced. This migration adds only the narrow runtime access the
-- Owner staff-directory read and Deactivate write need.
--
-- A policy on app.staff_memberships cannot authorize an Organization Owner with
-- a subquery on app.staff_memberships: PostgreSQL applies the same relation's
-- policies to that subquery and fails with "infinite recursion detected in
-- policy for relation". The established pattern for exposing staff_memberships
-- rows beyond the caller's own row is a transaction-local scope that the trusted
-- API sets after it has verified the caller: see admin_readiness_organization_id
-- (20261002180000) and invitation_organization_id (20261002182000). This
-- migration follows that pattern with gymtrack.staff_admin_organization_id.
--
-- The API resolves the caller's live membership first (existing self-select
-- policy plus an Owner-only application check), then binds that already-verified
-- organization id for the transaction. The policies below therefore never trust
-- a submitted id: they can only expose or revoke rows in the organization the
-- runtime just proved the caller owns.
--
-- reactivation remains unapproved (Round 1 Q14). This migration grants no path
-- that clears revoked_at.
BEGIN;

-- Owner staff directory reads: only rows of the transaction-scoped organization,
-- and only when a verified Auth identity is bound to the transaction.
CREATE POLICY owner_staff_directory_select ON app.staff_memberships
  FOR SELECT TO gymtrack_runtime
  USING (
    organization_id =
      NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND NULLIF(current_setting('gymtrack.auth_user_id', true), '') IS NOT NULL
  );

-- Deactivation is a one-way revoked_at write, restricted to Manager rows in the
-- transaction-scoped organization. `role = 'manager'` is the database-level
-- guard for "Owner cannot deactivate self / the sole protected Owner": an
-- Organization has at most one active Owner (staff_memberships_single_active_owner_uidx),
-- so any Owner row reachable here is that protected account.
--   USING      revoked_at IS NULL  -> an already-deactivated row is never updated
--                                     again (repeat calls are a safe no-op).
--   WITH CHECK revoked_at IS NOT NULL -> the only reachable new state is revoked.
CREATE POLICY owner_staff_deactivate_update ON app.staff_memberships
  FOR UPDATE TO gymtrack_runtime
  USING (
    organization_id =
      NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND role = 'manager'
    AND revoked_at IS NULL
  )
  WITH CHECK (
    organization_id =
      NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND role = 'manager'
    AND revoked_at IS NOT NULL
  );

-- Column-scoped UPDATE only. No table-level UPDATE, no DELETE: site_assignments,
-- historical business actors and audit rows are never detached here.
GRANT UPDATE (revoked_at) ON app.staff_memberships TO gymtrack_runtime;

COMMIT;
