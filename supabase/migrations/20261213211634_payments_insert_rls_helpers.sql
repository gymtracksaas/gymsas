BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Move the single-row INSERT WITH CHECK predicates of app.payments and
-- app.period_settlements into SECURITY DEFINER helpers so PostgreSQL no longer
-- expands the nested SELECT policies of every joined table while planning each
-- INSERT. The helpers restate every predicate of
-- 20261128221426_staff_cash_pins_and_collect.sql unchanged; each explicit
-- membership, role, permission and site-assignment condition already implies
-- the SELECT visibility the invoker-rights subqueries relied on. The
-- RESTRICTIVE credential_gate_business_access policy stays enforced directly on
-- both tables, both helpers also fail closed under a blocked credential gate so
-- direct calls disclose nothing, and no SELECT policy changes.

CREATE FUNCTION private.can_insert_payment(
  p_organization_id uuid,
  p_membership_period_id uuid,
  p_collected_site_id uuid,
  p_recorded_by_auth_user_id uuid,
  p_received_at timestamptz,
  p_backdate_reason text
) RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(pg_catalog.current_setting('gymtrack.auth_user_id', true), '')::uuid;
BEGIN
  IF actor IS NULL
    OR p_recorded_by_auth_user_id IS DISTINCT FROM actor
    OR p_received_at IS NULL
    OR p_received_at > pg_catalog.now()
    OR NOT private.credential_gate_allows_business_access()
  THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM app.membership_periods period
    JOIN app.organizations o
      ON o.id = period.organization_id
    JOIN app.staff_memberships m
      ON m.organization_id = period.organization_id
    JOIN app.sites collection_site
      ON collection_site.organization_id = p_organization_id
      AND collection_site.id = p_collected_site_id
    WHERE period.organization_id = p_organization_id
      AND period.id = p_membership_period_id
      AND period.status = 'expected'
      AND o.status = 'active'
      AND m.auth_user_id = actor
      AND m.revoked_at IS NULL
      AND (
        (
          m.role = 'owner'
          AND (p_received_at AT TIME ZONE collection_site.timezone)::date
            BETWEEN (pg_catalog.now() AT TIME ZONE collection_site.timezone)::date - 7
            AND (pg_catalog.now() AT TIME ZONE collection_site.timezone)::date
          AND (
            (p_received_at AT TIME ZONE collection_site.timezone)::date =
              (pg_catalog.now() AT TIME ZONE collection_site.timezone)::date
            OR (p_backdate_reason IS NOT NULL AND pg_catalog.btrim(p_backdate_reason) <> '')
          )
        )
        OR (
          m.role = 'manager'
          AND (p_received_at AT TIME ZONE collection_site.timezone)::date =
            (pg_catalog.now() AT TIME ZONE collection_site.timezone)::date
          AND p_backdate_reason IS NULL
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments period_assignment
            WHERE period_assignment.organization_id = p_organization_id
              AND period_assignment.staff_membership_id = m.id
              AND period_assignment.site_id = period.site_id
              AND period_assignment.revoked_at IS NULL
          )
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments collection_assignment
            WHERE collection_assignment.organization_id = p_organization_id
              AND collection_assignment.staff_membership_id = m.id
              AND collection_assignment.site_id = p_collected_site_id
              AND collection_assignment.revoked_at IS NULL
          )
        )
        OR (
          m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'payments.collect'
          )
          AND p_backdate_reason IS NULL
          AND (p_received_at AT TIME ZONE collection_site.timezone)::date =
            (pg_catalog.now() AT TIME ZONE collection_site.timezone)::date
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments period_assignment
            WHERE period_assignment.organization_id = p_organization_id
              AND period_assignment.staff_membership_id = m.id
              AND period_assignment.site_id = period.site_id
              AND period_assignment.revoked_at IS NULL
          )
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments collection_assignment
            WHERE collection_assignment.organization_id = p_organization_id
              AND collection_assignment.staff_membership_id = m.id
              AND collection_assignment.site_id = p_collected_site_id
              AND collection_assignment.revoked_at IS NULL
          )
        )
      )
  );
END;
$$;

REVOKE ALL ON FUNCTION private.can_insert_payment(uuid, uuid, uuid, uuid, timestamptz, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.can_insert_payment(uuid, uuid, uuid, uuid, timestamptz, text)
  TO gymtrack_runtime;

CREATE FUNCTION private.can_insert_period_settlement(
  p_organization_id uuid,
  p_membership_period_id uuid
) RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(pg_catalog.current_setting('gymtrack.auth_user_id', true), '')::uuid;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN false;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM app.membership_periods period
    JOIN app.organizations o
      ON o.id = period.organization_id
    JOIN app.staff_memberships m
      ON m.organization_id = period.organization_id
    WHERE period.organization_id = p_organization_id
      AND period.id = p_membership_period_id
      AND o.status = 'active'
      AND m.auth_user_id = actor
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
        OR (
          m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'payments.collect'
          )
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
  );
END;
$$;

REVOKE ALL ON FUNCTION private.can_insert_period_settlement(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.can_insert_period_settlement(uuid, uuid)
  TO gymtrack_runtime;

DROP POLICY payments_staff_insert ON app.payments;

CREATE POLICY payments_staff_insert
ON app.payments
FOR INSERT
TO gymtrack_runtime
WITH CHECK (
  private.can_insert_payment(
    organization_id,
    membership_period_id,
    collected_site_id,
    recorded_by_auth_user_id,
    received_at,
    backdate_reason
  )
);

DROP POLICY period_settlements_staff_insert ON app.period_settlements;

CREATE POLICY period_settlements_staff_insert
ON app.period_settlements
FOR INSERT
TO gymtrack_runtime
WITH CHECK (
  private.can_insert_period_settlement(
    organization_id,
    membership_period_id
  )
);

COMMIT;
