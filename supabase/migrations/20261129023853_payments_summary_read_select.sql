-- Issue 62 — payments.summary.read SELECT branch on app.payments.
--
-- Forward-only, append-only. GET /payments/summary is authorized at the
-- application layer for a legacy Owner or a custom role holding the activated
-- payments.summary.read action; legacy Managers and payments.collect-only
-- staff are denied with 403 before any query runs. The database half is this
-- branch: without it, a summary-only custom role would read zero payment rows
-- (the previous policy required either a legacy membership or
-- payments.read/payments.collect) and the route would silently serve zeroed
-- totals instead of the assigned sites' cash.
--
-- The branch is scoped to the LIVE assignment of the row's own collected site
-- (app.payments.collected_site_id), which is the site the summary groups cash
-- by. It deliberately does NOT require visibility of the payment's membership
-- period: a summary reader holds no periods.read, and the collected site's
-- cash reporting must not depend on the period site's visibility. Every other
-- branch is restated unchanged from 20261128221426_staff_cash_pins_and_collect.sql.
--
-- Predicate style follows 20261019220000_financial_permissions.sql: the
-- membership is re-derived LIVE (revoked_at IS NULL) through the
-- transaction-local gymtrack.auth_user_id setting, and the organization and
-- the site come from the guarded row, never from a request value.
--
-- app.payment_reversals needs no branch: its SELECT policy is visible exactly
-- when its receipt is, so a summary reader sees the reversals it must report.
-- No existing policy's admitted set is narrowed; no grant changes; FORCE ROW
-- LEVEL SECURITY and the append-only financial history are preserved.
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
        EXISTS (
          SELECT 1
          FROM app.staff_memberships m
          WHERE m.organization_id = payments.organization_id
            AND m.auth_user_id =
              NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
            AND m.revoked_at IS NULL
            AND m.role IN ('owner', 'manager')
        )
        OR EXISTS (
          SELECT 1
          FROM app.staff_memberships m
          JOIN app.staff_role_permissions p
            ON p.staff_role_id = m.custom_role_id
          WHERE m.organization_id = payments.organization_id
            AND m.auth_user_id =
              NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
            AND m.revoked_at IS NULL
            AND m.custom_role_id IS NOT NULL
            AND p.permission_key IN ('payments.read', 'payments.collect')
        )
      )
    )
    OR (
      EXISTS (
        SELECT 1
        FROM app.staff_memberships m
        JOIN app.staff_role_permissions p
          ON p.staff_role_id = m.custom_role_id
        WHERE m.organization_id = payments.organization_id
          AND m.auth_user_id =
            NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND p.permission_key = 'payments.summary.read'
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments a
            WHERE a.organization_id = payments.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = payments.collected_site_id
              AND a.revoked_at IS NULL
          )
      )
    )
  ));

COMMIT;
