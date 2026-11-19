-- GYM-91 — custom-role permissions for the existing Plan operations.
--
-- Forward RLS alteration only. Adds one custom branch to the SELECT policy on
-- app.membership_plans, keyed on its exact action (plans.read). The API binds
-- GET /membership-plans and GET /membership-plans/:planId to that action
-- (apps/api/src/membership-plans/membership-plans-read.service.ts); without a
-- matching database predicate an authorized custom role would pass the API
-- checks and still see zero rows.
--
-- Plans are ORGANIZATION-WIDE, not site-scoped. The custom branch therefore
-- carries no site-assignment clause: a custom role that grants plans.read
-- reads its own organization's plans whether or not it holds a site
-- assignment. This matches the existing approved contract for legacy staff —
-- a zero-site Manager already reads organization plans — and it matches the
-- catalogue's declared boundary for plans.read ('organization',
-- apps/api/src/authorization/permission-catalog.ts). Requiring an assigned
-- site here would silently narrow an organization-scoped permission.
--
-- The custom branch is conjunctive and narrow:
--   * a LIVE membership (revoked_at IS NULL) in the PLAN's organization, and
--   * the same membership's actual custom role, and
--   * that role's actual plans.read grant.
-- The organization comes from the membership row, never from a request value
-- or a transaction-local scope an unprivileged caller could set, so a forged
-- organization header cannot widen it.
--
-- Preserved unchanged:
--   * the legacy Owner and Manager branches, including zero-site Manager reads;
--   * the Owner-only INSERT/UPDATE policies (pricing authority was never
--     delegated; plans.create/plans.update are Owner-locked and not storable
--     on a custom role, so the Plan write policies are deliberately untouched);
--   * the active-organization requirement on writes, FORCE RLS, every CHECK
--     constraint (currency, duration, price), and every runtime GRANT (no
--     GRANT changes: the read path already has SELECT).
-- No sibling-domain policy is touched: memberships, periods and payments keep
-- exactly the predicates GYM-81 left them, so a custom principal still reads
-- zero rows there.
BEGIN;

DROP POLICY membership_plans_staff_select ON app.membership_plans;

CREATE POLICY membership_plans_staff_select ON app.membership_plans
  FOR SELECT TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM app.staff_memberships m
    WHERE m.organization_id = membership_plans.organization_id
      AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND m.revoked_at IS NULL
      AND (
        m.role = 'owner'
        OR m.role = 'manager'
        OR (m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'plans.read'))
      )));

COMMIT;
