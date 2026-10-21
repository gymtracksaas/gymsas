-- GYM-93 — custom-role permissions for the existing financial operations.
--
-- Forward RLS alteration only. Recreates five policies with a least-privilege
-- custom branch next to the untouched legacy Owner/Manager branches:
--
--   membership_periods_staff_select  -> custom branch keyed on periods.read
--   membership_periods_staff_insert  -> custom branch keyed on periods.generate
--   payments_staff_select            -> custom branch keyed on payments.read
--   period_settlements_staff_select  -> custom branch keyed on periods.read
--   payment_reversals_staff_select   -> custom branch keyed on payments.read
--
-- The API binds the five financial routes to exactly those actions
-- (apps/api/src/payments/financial-read.service.ts and
-- apps/api/src/payments/financial-write.service.ts, documented in
-- docs/payment-periods.md); without a matching database predicate an
-- authorized custom role would pass the API checks and still see zero rows.
-- The three keys are the canonical catalogue actions
-- (apps/api/src/authorization/permission-catalog.ts: periods.read,
-- periods.generate and payments.read, all with boundary 'site'), and all three
-- are among the storable keys the SQL CHECK set already allows
-- (20261019120000_rbac_foundation.sql).
--
-- Each custom branch is conjunctive and narrow:
--   * a LIVE membership (revoked_at IS NULL) in the ROW's own organization,
--     bound to the caller through the transaction-local
--     gymtrack.auth_user_id setting;
--   * that membership's actual custom role (custom_role_id IS NOT NULL);
--   * an actual staff_role_permissions row for that role with the exact
--     permission_key;
--   * a LIVE, non-revoked site assignment for the row's site, because the
--     three actions are site-scoped. The organization and the site come from
--     the membership and the assignment rows, never from a request value, so a
--     forged organization header cannot widen them.
-- The INSERT branch additionally requires an active organization, exactly like
-- the legacy branch it sits next to.
--
-- The settlement and the reversal rows are not decoration: the settlement is
-- the source of the derived 'paid' state and of the period's paymentId, and
-- the reversal is the source of the receipt's reversal. They therefore carry
-- their own custom branches, keyed on the action of the operation that reports
-- them (periods.read for the settlement, payments.read for the reversal).
-- Without the settlement branch a period whose settlement is invisible would
-- falsely report 'unpaid' with a null paymentId; without the reversal branch a
-- receipt would falsely report no reversal.
--
-- The three settlement/reversal subqueries keep their existing shape, and a
-- policy subquery is evaluated under the subquery relation's own policies.
-- That inheritance is the agreed co-grant and it is deliberate:
--   * payments_staff_select reads app.membership_periods, so a custom
--     principal sees a receipt only while it also holds periods.read;
--   * period_settlements_staff_select reads app.membership_periods, so it
--     inherits the same periods.read requirement;
--   * payment_reversals_staff_select reads app.payments and
--     app.membership_periods, so it inherits payments.read and periods.read.
-- The API enforces the same co-grants before the query runs (periods.read for
-- the receipt reads; periods.read, memberships.read and members.read for the
-- period generation), so a missing grant is a 403 FORBIDDEN and never an
-- empty list, a false 'unpaid' state, a false absent reversal or a 404.
--
-- Preserved unchanged:
--   * the legacy Owner and Manager branches in all five policies, verbatim;
--   * the Owner-only INSERT policies (payments_staff_insert,
--     period_settlements_staff_insert, payment_reversals_owner_insert): cash
--     collection and reversal stay out of scope, so no custom role can
--     collect or reverse a receipt;
--   * FORCE ROW LEVEL SECURITY, every CHECK/EXCLUDE constraint, every trigger
--     (including private.validate_membership_period and the append-only
--     financial history triggers) and the active-organization write rule;
--   * the runtime GRANT set. No GRANT changes: the runtime already holds
--     SELECT on all four financial tables and the narrow INSERT column list on
--     app.membership_periods.
--
-- No table, column, index, function, SECURITY DEFINER helper, anon /
-- authenticated / service_role business grant and broad UPDATE/DELETE grant
-- is added, and no policy on any table outside the five listed above is
-- touched. No branch references a policy-bearing table from inside its own
-- policy, so no recursive policy cycle is possible: the only relations a
-- branch reads are app.staff_memberships, app.site_assignments,
-- app.staff_role_permissions, app.organizations and — inside the existing
-- subqueries — app.membership_periods and app.payments.
--
-- Integration order: GYM-92 (20261019200000_membership_permissions.sql) then
-- GYM-82 (20261019210000_staff_role_management.sql) then this version. The
-- period generation depends on GYM-92's memberships.read branch: the command
-- reads app.memberships under the caller's RLS context before it writes, so
-- without that branch the agreement is invisible to a custom role and the
-- command cannot succeed. The trigger private.validate_membership_period reads
-- app.memberships under the same restriction, so it can never be the first to
-- fail.
--
-- Deferred evidence: the cumulative catalog regeneration and every real
-- database execution are deferred to the isolated PostgreSQL job. No database
-- was started, connected to or executed while authoring this file, and this
-- migration has not been applied anywhere.
BEGIN;

-- ---------------------------------------------------------------------------
-- SELECT on app.membership_periods: legacy Owner/Manager branch plus a
-- periods.read custom branch.
-- ---------------------------------------------------------------------------
DROP POLICY membership_periods_staff_select ON app.membership_periods;

CREATE POLICY membership_periods_staff_select ON app.membership_periods
  FOR SELECT TO gymtrack_runtime
  USING ((
    (
      EXISTS (
        SELECT 1
        FROM app.staff_memberships m
        WHERE m.organization_id = membership_periods.organization_id
          AND m.auth_user_id =
            NULLIF(
              current_setting('gymtrack.auth_user_id', true),
              ''
            )::uuid
          AND m.revoked_at IS NULL
          AND (
            m.role = 'owner'
            OR (
              m.role = 'manager'
              AND EXISTS (
                SELECT 1
                FROM app.site_assignments a
                WHERE a.organization_id =
                  membership_periods.organization_id
                  AND a.staff_membership_id = m.id
                  AND a.site_id = membership_periods.site_id
                  AND a.revoked_at IS NULL
              )
            )
          )
      )
    )
    OR (
      EXISTS (
        SELECT 1
        FROM app.staff_memberships m
        WHERE m.organization_id = membership_periods.organization_id
          AND m.auth_user_id =
            NULLIF(
              current_setting('gymtrack.auth_user_id', true),
              ''
            )::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments a
            WHERE a.organization_id =
              membership_periods.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = membership_periods.site_id
              AND a.revoked_at IS NULL
          )
          AND EXISTS (
            SELECT 1
            FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'periods.read')
      )
    )
  ));

-- ---------------------------------------------------------------------------
-- INSERT on app.membership_periods: legacy Owner/Manager branch plus a
-- periods.generate custom branch. The active-organization requirement is
-- identical in both branches.
-- ---------------------------------------------------------------------------
DROP POLICY membership_periods_staff_insert ON app.membership_periods;

CREATE POLICY membership_periods_staff_insert ON app.membership_periods
  FOR INSERT TO gymtrack_runtime
  WITH CHECK ((
    (
      EXISTS (
        SELECT 1
        FROM app.staff_memberships m
        JOIN app.organizations o
          ON o.id = membership_periods.organization_id
        WHERE m.organization_id =
          membership_periods.organization_id
          AND m.auth_user_id =
            NULLIF(
              current_setting('gymtrack.auth_user_id', true),
              ''
            )::uuid
          AND m.revoked_at IS NULL
          AND o.status = 'active'
          AND (
            m.role = 'owner'
            OR (
              m.role = 'manager'
              AND EXISTS (
                SELECT 1
                FROM app.site_assignments a
                WHERE a.organization_id =
                  membership_periods.organization_id
                  AND a.staff_membership_id = m.id
                  AND a.site_id = membership_periods.site_id
                  AND a.revoked_at IS NULL
              )
            )
          )
      )
    )
    OR (
      EXISTS (
        SELECT 1
        FROM app.staff_memberships m
        JOIN app.organizations o
          ON o.id = membership_periods.organization_id
        WHERE m.organization_id =
          membership_periods.organization_id
          AND m.auth_user_id =
            NULLIF(
              current_setting('gymtrack.auth_user_id', true),
              ''
            )::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND o.status = 'active'
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments a
            WHERE a.organization_id =
              membership_periods.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = membership_periods.site_id
              AND a.revoked_at IS NULL
          )
          AND EXISTS (
            SELECT 1
            FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'periods.generate')
      )
    )
  ));

-- ---------------------------------------------------------------------------
-- SELECT on app.payments: legacy Owner/Manager branch plus a payments.read
-- custom branch. The existing subquery over app.membership_periods is kept, so
-- the branch only becomes effective for a principal that also holds
-- periods.read — the agreed co-grant, enforced by the API before the query
-- runs.
-- ---------------------------------------------------------------------------
DROP POLICY payments_staff_select ON app.payments;

CREATE POLICY payments_staff_select ON app.payments
  FOR SELECT TO gymtrack_runtime
  USING ((
    (
      EXISTS (
        SELECT 1
        FROM app.membership_periods period
        JOIN app.staff_memberships m
          ON m.organization_id = period.organization_id
        WHERE period.organization_id = payments.organization_id
          AND period.id = payments.membership_period_id
          AND m.auth_user_id =
            NULLIF(
              current_setting('gymtrack.auth_user_id', true),
              ''
            )::uuid
          AND m.revoked_at IS NULL
          AND (
            m.role = 'owner'
            OR (
              m.role = 'manager'
              AND EXISTS (
                SELECT 1
                FROM app.site_assignments a
                WHERE a.organization_id = period.organization_id
                  AND a.staff_membership_id = m.id
                  AND a.site_id = period.site_id
                  AND a.revoked_at IS NULL
              )
            )
          )
      )
    )
    OR (
      EXISTS (
        SELECT 1
        FROM app.membership_periods period
        JOIN app.staff_memberships m
          ON m.organization_id = period.organization_id
        WHERE period.organization_id = payments.organization_id
          AND period.id = payments.membership_period_id
          AND m.auth_user_id =
            NULLIF(
              current_setting('gymtrack.auth_user_id', true),
              ''
            )::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments a
            WHERE a.organization_id = period.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = period.site_id
              AND a.revoked_at IS NULL
          )
          AND EXISTS (
            SELECT 1
            FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'payments.read')
      )
    )
  ));

-- ---------------------------------------------------------------------------
-- SELECT on app.period_settlements: legacy Owner/Manager branch plus a
-- periods.read custom branch. The settlement row is the source of the derived
-- 'paid' state and of the period's paymentId, so it must be visible exactly
-- when the period is visible. Its existing subquery over
-- app.membership_periods is kept, so the branch inherits the same periods.read
-- requirement.
-- ---------------------------------------------------------------------------
DROP POLICY period_settlements_staff_select ON app.period_settlements;

CREATE POLICY period_settlements_staff_select ON app.period_settlements
  FOR SELECT TO gymtrack_runtime
  USING ((
    (
      EXISTS (
        SELECT 1
        FROM app.membership_periods period
        JOIN app.staff_memberships m
          ON m.organization_id = period.organization_id
        WHERE period.organization_id =
          period_settlements.organization_id
          AND period.id =
            period_settlements.membership_period_id
          AND m.auth_user_id =
            NULLIF(
              current_setting('gymtrack.auth_user_id', true),
              ''
            )::uuid
          AND m.revoked_at IS NULL
          AND (
            m.role = 'owner'
            OR EXISTS (
              SELECT 1
              FROM app.site_assignments a
              WHERE a.organization_id = period.organization_id
                AND a.staff_membership_id = m.id
                AND a.site_id = period.site_id
                AND a.revoked_at IS NULL
            )
          )
      )
    )
    OR (
      EXISTS (
        SELECT 1
        FROM app.membership_periods period
        JOIN app.staff_memberships m
          ON m.organization_id = period.organization_id
        WHERE period.organization_id =
          period_settlements.organization_id
          AND period.id =
            period_settlements.membership_period_id
          AND m.auth_user_id =
            NULLIF(
              current_setting('gymtrack.auth_user_id', true),
              ''
            )::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments a
            WHERE a.organization_id = period.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = period.site_id
              AND a.revoked_at IS NULL
          )
          AND EXISTS (
            SELECT 1
            FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'periods.read')
      )
    )
  ));

-- ---------------------------------------------------------------------------
-- SELECT on app.payment_reversals: legacy Owner/Manager branch plus a
-- payments.read custom branch. The existing subquery over app.payments and
-- app.membership_periods is kept, so the branch inherits the payments.read and
-- periods.read requirements. Without it the receipt read would falsely report
-- no reversal.
-- ---------------------------------------------------------------------------
DROP POLICY payment_reversals_staff_select ON app.payment_reversals;

CREATE POLICY payment_reversals_staff_select ON app.payment_reversals
  FOR SELECT TO gymtrack_runtime
  USING ((
    (
      EXISTS (
        SELECT 1
        FROM app.payments payment
        JOIN app.membership_periods period
          ON period.organization_id = payment.organization_id
          AND period.id = payment.membership_period_id
        JOIN app.staff_memberships m
          ON m.organization_id = payment.organization_id
        WHERE payment.organization_id =
          payment_reversals.organization_id
          AND payment.id =
            payment_reversals.payment_id
          AND m.auth_user_id =
            NULLIF(
              current_setting('gymtrack.auth_user_id', true),
              ''
            )::uuid
          AND m.revoked_at IS NULL
          AND (
            m.role = 'owner'
            OR EXISTS (
              SELECT 1
              FROM app.site_assignments a
              WHERE a.organization_id = period.organization_id
                AND a.staff_membership_id = m.id
                AND a.site_id = period.site_id
                AND a.revoked_at IS NULL
            )
          )
      )
    )
    OR (
      EXISTS (
        SELECT 1
        FROM app.payments payment
        JOIN app.membership_periods period
          ON period.organization_id = payment.organization_id
          AND period.id = payment.membership_period_id
        JOIN app.staff_memberships m
          ON m.organization_id = payment.organization_id
        WHERE payment.organization_id =
          payment_reversals.organization_id
          AND payment.id =
            payment_reversals.payment_id
          AND m.auth_user_id =
            NULLIF(
              current_setting('gymtrack.auth_user_id', true),
              ''
            )::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments a
            WHERE a.organization_id = period.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = period.site_id
              AND a.revoked_at IS NULL
          )
          AND EXISTS (
            SELECT 1
            FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'payments.read')
      )
    )
  ));

COMMIT;
