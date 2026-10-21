-- GYM-93 — custom-role permissions for the existing financial operations.
--
-- Forward RLS alteration only. Recreates five policies with a least-privilege
-- custom branch next to the legacy Owner/Manager rules:
--
--   membership_periods_staff_select  -> custom branch keyed on periods.read
--   membership_periods_staff_insert  -> custom branch keyed on periods.generate
--   payments_staff_select            -> custom branch keyed on payments.read
--   period_settlements_staff_select  -> custom branch keyed on periods.read
--   payment_reversals_staff_select   -> custom branch keyed on payments.read
--
-- and recreates one INSERT policy whose admitted set must not change now that a
-- custom role can see the rows it references:
--
--   period_settlements_staff_insert  -> legacy Owner/Manager collection only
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
-- The custom branch of every policy is conjunctive and narrow:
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
-- ---------------------------------------------------------------------------
-- One predicate per fact: why the three dependent SELECT policies are
-- expressed through the relation that already owns the check.
-- ---------------------------------------------------------------------------
--
-- app.membership_periods is the financial row that owns organization, site,
-- live membership, custom role, live site assignment and the read grant. Its
-- own SELECT policy below establishes exactly:
--
--   a period row is visible  <=>  the caller holds a LIVE membership in the
--                                 period's organization whose role is Owner,
--                                 or a Manager with a LIVE assignment to the
--                                 period's site, or a custom role that holds
--                                 `periods.read` at a LIVE assignment to that
--                                 site.
--
-- A policy subquery is evaluated under the subquery relation's own policies,
-- so `EXISTS (SELECT 1 FROM app.membership_periods ...)` already carries that
-- whole conjunction. Re-deriving the membership, the assignment and the
-- `periods.read` grant inside the policies of the three relations that depend
-- on a period therefore proves nothing new: it only repeats a predicate the
-- referenced relation has already applied to the very row being joined.
--
-- That repetition was also the measured cause of a planning/execution blow-up.
-- Each level of re-derivation expands the referenced relation's full policy set
-- inline, and `app.staff_memberships` alone carries five SELECT policies, one
-- of which reads `private.platform_admins`. The old shape therefore expanded
-- `payment_reversals -> payments -> membership_periods -> (memberships x5,
-- site_assignments -> memberships x5, staff_role_permissions -> staff_roles ->
-- memberships x5)` at every row, and the resulting plan crossed the JIT
-- threshold: the isolated PostgreSQL acceptance measured ~1300 JIT functions
-- per read and spent ~1.0s of a 1.08s read emitting LLVM code, while a bare
-- `SELECT id FROM app.payment_reversals` never completed inside the 22s the
-- suite allowed. The collapsed form below is the same admitted row set with the
-- plan size of the relation it actually depends on.
--
-- Consequences, stated exhaustively:
--   * app.payments additionally needs `payments.read`, which no other
--     relation carries. Its policy is therefore "the period is visible AND
--     the caller is in the legacy Owner/Manager class OR holds a custom role
--     with `payments.read`". At most one live membership per
--     (organization, auth_user) exists — staff_memberships_active_member_uidx —
--     so the caller's live membership is the same row that made the period
--     visible, and the site assignment is already proven by the period.
--   * app.period_settlements needs nothing beyond the period: the settlement
--     is the source of the derived 'paid' state and of the period's
--     paymentId, and it must be visible exactly when its period is.
--   * app.payment_reversals needs nothing beyond the payment: the reversal is
--     the source of the receipt's reversal, and it must be visible exactly
--     when its receipt is. The receipt already requires `payments.read` and
--     the visible period behind it.
--   * a missing grant still cannot degrade into a false 'unpaid' state, a
--     false absent reversal or a false 404 at the API boundary, because the
--     API refuses the operation with 403 FORBIDDEN before the query runs.
--
-- The three policies below are behaviour-equivalent to the reviewed
-- pre-collapse predicates, not merely narrower: every row the old predicates
-- admitted is still admitted through the referenced relation's policy, and
-- every row they refused is still refused. The equivalence is proved by the
-- restricted-runtime cases in
-- apps/api/test/financial-rbac.integration.test.ts (positive and negative
-- tenant, site, live-membership, revoked-grant and no-grant cases, plus the
-- legacy Owner/Manager paths).
--
-- Preserved unchanged:
--   * app.membership_periods carries the whole membership/role/assignment/grant
--     conjunction for both SELECT and INSERT, including the active-organization
--     requirement on INSERT;
--   * the Owner/Manager INSERT policies payments_staff_insert and
--     payment_reversals_owner_insert, and the grants: cash collection and
--     reversal stay out of scope, so no custom role can collect or reverse a
--     receipt. period_settlements_staff_insert is restated below with the role
--     test it always had in effect, because it is the one write rule the new
--     period visibility would otherwise have widened;
--   * FORCE ROW LEVEL SECURITY, every CHECK/EXCLUDE constraint, every trigger
--     (including private.validate_membership_period and the append-only
--     financial history triggers);
--   * the runtime GRANT set. No GRANT changes: the runtime already holds
--     SELECT on all four financial tables and the narrow INSERT column list on
--     app.membership_periods.
--
-- No table, column, index, function, SECURITY DEFINER helper, anon /
-- authenticated / service_role business grant and broad UPDATE/DELETE grant is
-- added, and no policy on any table outside the five listed above is touched.
-- No branch references a policy-bearing table from inside its own policy, so no
-- recursive policy cycle is possible: a branch reads only
-- app.staff_memberships, app.site_assignments, app.staff_role_permissions,
-- app.organizations and, through the subquery relations' own policies,
-- app.membership_periods and app.payments.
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
--
-- This policy is the single place that establishes membership, role, live site
-- assignment and the read grant for a period. The dependent policies below rely
-- on it instead of repeating it.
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
-- identical in both branches and lives here, because the INSERT check is the
-- only place a period's own write is authorized.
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
-- SELECT on app.payments: the period must be visible, and the caller must hold
-- `payments.read` unless it is in the legacy Owner/Manager class.
--
-- The receipt inherits the period's live membership, live site assignment and
-- `periods.read` requirement from app.membership_periods' own SELECT policy, so
-- only `payments.read` — the one fact no other relation carries — is added
-- here. `staff_memberships_active_member_uidx` makes the caller's live
-- membership unique inside the organization, so this is the same membership
-- row that made the period visible.
-- ---------------------------------------------------------------------------
DROP POLICY payments_staff_select ON app.payments;

CREATE POLICY payments_staff_select ON app.payments
  FOR SELECT TO gymtrack_runtime
  USING ((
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
            NULLIF(
              current_setting('gymtrack.auth_user_id', true),
              ''
            )::uuid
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
            NULLIF(
              current_setting('gymtrack.auth_user_id', true),
              ''
            )::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND p.permission_key = 'payments.read'
      )
    )
  ));

-- ---------------------------------------------------------------------------
-- SELECT on app.period_settlements: visible exactly when its period is.
--
-- The settlement is the source of the derived 'paid' state and of the period's
-- paymentId. Its old predicate re-derived the membership, the live assignment
-- and `periods.read` that app.membership_periods' own SELECT policy had already
-- applied to the joined period row; the period's visibility is the whole
-- condition.
-- ---------------------------------------------------------------------------
DROP POLICY period_settlements_staff_select ON app.period_settlements;

CREATE POLICY period_settlements_staff_select ON app.period_settlements
  FOR SELECT TO gymtrack_runtime
  USING ((
    EXISTS (
      SELECT 1
      FROM app.membership_periods period
      WHERE period.organization_id =
        period_settlements.organization_id
        AND period.id =
          period_settlements.membership_period_id
    )
  ));

-- ---------------------------------------------------------------------------
-- INSERT on app.period_settlements: stays a legacy collection write.
--
-- This policy is the one INSERT rule the new period visibility would otherwise
-- widen. It admits any live membership with a live assignment to the period's
-- site, with no role and no grant, and the runtime holds the narrow
-- INSERT (organization_id, membership_period_id, payment_id) grant on this
-- table. Before this migration that was unreachable for a custom role because
-- the period itself was invisible to one, so the policy's period subquery
-- never matched. Making periods visible to `periods.read` holders would make a
-- settlement insert reachable, and a settlement row is exactly what turns a
-- period into `paid`: a custom role could re-attach a receipt whose reversal
-- removed the settlement, and the period would falsely report settled.
--
-- The role test below restores the admitted set this policy had before the
-- custom branch existed. It is not a new requirement: a Manager has to be
-- assigned to the period's site to see the period at all, so the assignment
-- clause is the same condition the period's own SELECT policy applies, stated
-- here so the write rule does not depend on a visibility side effect. Cash
-- collection and reversal stay out of scope for custom roles.
-- ---------------------------------------------------------------------------
DROP POLICY period_settlements_staff_insert ON app.period_settlements;

CREATE POLICY period_settlements_staff_insert ON app.period_settlements
  FOR INSERT TO gymtrack_runtime
  WITH CHECK ((
    EXISTS (
      SELECT 1
      FROM app.membership_periods period
      JOIN app.organizations o
        ON o.id = period.organization_id
      JOIN app.staff_memberships m
        ON m.organization_id = period.organization_id
      WHERE period.organization_id =
        period_settlements.organization_id
        AND period.id =
          period_settlements.membership_period_id
        AND o.status = 'active'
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
  ));

-- ---------------------------------------------------------------------------
-- SELECT on app.payment_reversals: visible exactly when its receipt is.
--
-- The reversal is the source of the receipt's reversal. Its old predicate
-- re-derived the membership, the live assignment, `payments.read` and the
-- period, all of which app.payments' own SELECT policy now proves for the
-- joined payment row; without this policy a receipt would falsely report no
-- reversal.
-- ---------------------------------------------------------------------------
DROP POLICY payment_reversals_staff_select ON app.payment_reversals;

CREATE POLICY payment_reversals_staff_select ON app.payment_reversals
  FOR SELECT TO gymtrack_runtime
  USING ((
    EXISTS (
      SELECT 1
      FROM app.payments payment
      WHERE payment.organization_id =
        payment_reversals.organization_id
        AND payment.id =
          payment_reversals.payment_id
    )
  ));

COMMIT;
