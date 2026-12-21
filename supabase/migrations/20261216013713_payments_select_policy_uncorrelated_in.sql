-- Issue 145: same admitted rows for payments_staff_select, cheaper plan.
--
-- Forward-only, append-only. Restates the policy of
-- 20261129023853_payments_summary_read_select.sql with every branch's
-- correlated EXISTS on the caller's staff membership rewritten as an
-- uncorrelated IN over that membership's organizations (and, for the summary
-- branch, its live (organization, site) assignments). The caller-scoped
-- subqueries no longer reference the payment row, so PostgreSQL evaluates them
-- once per statement as hashed subplans instead of once per candidate row.
--
-- Admitted rows are unchanged: each IN compares NOT NULL keys from the guarded
-- row against the same live-membership, role, grant and assignment filters the
-- EXISTS form applied, and an IN that yields NULL instead of false denies the
-- row exactly as false does. The membership-period conjunct is kept verbatim.
-- No grant, FORCE ROW LEVEL SECURITY setting or other policy changes.
BEGIN;

DROP POLICY payments_staff_select ON app.payments;
CREATE POLICY payments_staff_select ON app.payments
  FOR SELECT TO gymtrack_runtime
  USING ((
    (
      EXISTS (
        SELECT 1
        FROM app.membership_periods period
        WHERE period.organization_id = payments.organization_id
          AND period.id = payments.membership_period_id
      )
      AND (
        payments.organization_id IN (
          SELECT m.organization_id
          FROM app.staff_memberships m
          WHERE m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
            AND m.revoked_at IS NULL
            AND m.role IN ('owner', 'manager')
        )
        OR payments.organization_id IN (
          SELECT m.organization_id
          FROM app.staff_memberships m
          JOIN app.staff_role_permissions p
            ON p.staff_role_id = m.custom_role_id
          WHERE m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
            AND m.revoked_at IS NULL
            AND m.custom_role_id IS NOT NULL
            AND p.permission_key IN ('payments.read', 'payments.collect')
        )
      )
    )
    OR (payments.organization_id, payments.collected_site_id) IN (
      SELECT a.organization_id, a.site_id
      FROM app.staff_memberships m
      JOIN app.staff_role_permissions p
        ON p.staff_role_id = m.custom_role_id
      JOIN app.site_assignments a
        ON a.organization_id = m.organization_id
        AND a.staff_membership_id = m.id
      WHERE m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL
        AND m.custom_role_id IS NOT NULL
        AND p.permission_key = 'payments.summary.read'
        AND a.revoked_at IS NULL
    )
  ));

COMMIT;
