-- Issue 151: same admitted rows for membership_periods_staff_select without
-- repeating nested policy subqueries for every candidate row.
--
-- Forward-only, append-only. Restates the SELECT policy of
-- 20261128221426_staff_cash_pins_and_collect.sql, including its
-- payments.collect custom-role branch, with the caller-scoped membership,
-- role, permission and live site-assignment checks expressed as uncorrelated
-- IN subplans. The single-row EXISTS gate keeps PostgreSQL from flattening the
-- correlated payments period lookup into a hashed scan of every visible
-- membership period, so selective ledger pages keep their primary-key probes
-- while full scans stop repeating the nested staff, role and assignment policy
-- expansion for each row.
--
-- Admitted rows are unchanged: each IN compares NOT NULL organization/site
-- keys from the guarded row against the same live-membership, role, permission
-- and assignment filters the correlated EXISTS branches applied, and an IN that
-- yields NULL instead of false denies the row exactly as false does. The
-- EXISTS gate has one constant row, so it is TRUE exactly when the disjunction
-- is TRUE. No grant, FORCE ROW LEVEL SECURITY setting or other policy changes.
BEGIN;

DROP POLICY membership_periods_staff_select ON app.membership_periods;
CREATE POLICY membership_periods_staff_select ON app.membership_periods
  FOR SELECT TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1
      FROM (VALUES (1)) AS gate(present)
      WHERE
        membership_periods.organization_id IN (
          SELECT m.organization_id
          FROM app.staff_memberships m
          WHERE m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
            AND m.revoked_at IS NULL
            AND m.role = 'owner'
        )
        OR (membership_periods.organization_id, membership_periods.site_id) IN (
          SELECT a.organization_id, a.site_id
          FROM app.staff_memberships m
          JOIN app.site_assignments a
            ON a.organization_id = m.organization_id
            AND a.staff_membership_id = m.id
          WHERE m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
            AND m.revoked_at IS NULL
            AND m.role = 'manager'
            AND a.revoked_at IS NULL
        )
        OR (membership_periods.organization_id, membership_periods.site_id) IN (
          SELECT a.organization_id, a.site_id
          FROM app.staff_memberships m
          JOIN app.site_assignments a
            ON a.organization_id = m.organization_id
            AND a.staff_membership_id = m.id
          JOIN app.staff_role_permissions p
            ON p.staff_role_id = m.custom_role_id
          WHERE m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
            AND m.revoked_at IS NULL
            AND m.custom_role_id IS NOT NULL
            AND p.permission_key IN ('periods.read', 'payments.collect')
            AND a.revoked_at IS NULL
        )
    )
  );

COMMIT;
