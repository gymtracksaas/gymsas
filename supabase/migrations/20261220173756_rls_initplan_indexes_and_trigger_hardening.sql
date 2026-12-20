BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER POLICY dashboard_cash_collectors_summary_select ON app.dashboard_cash_collectors
  TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = dashboard_cash_collectors.organization_id
        AND m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
        AND m.revoked_at IS NULL
        AND o.status IN ('active', 'suspended')
        AND (
          (m.role = 'owner' AND m.custom_role_id IS NULL)
          OR (
            m.custom_role_id IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM app.staff_role_permissions p
              WHERE p.staff_role_id = m.custom_role_id
                AND p.permission_key = 'payments.summary.read'
            )
            AND EXISTS (
              SELECT 1
              FROM app.site_assignments a
              WHERE a.organization_id = dashboard_cash_collectors.organization_id
                AND a.staff_membership_id = m.id
                AND a.site_id = dashboard_cash_collectors.site_id
                AND a.revoked_at IS NULL
            )
          )
        )
    )
  );

ALTER POLICY dashboard_cash_daily_summary_select ON app.dashboard_cash_daily
  TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = dashboard_cash_daily.organization_id
        AND m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
        AND m.revoked_at IS NULL
        AND o.status IN ('active', 'suspended')
        AND (
          (m.role = 'owner' AND m.custom_role_id IS NULL)
          OR (
            m.custom_role_id IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM app.staff_role_permissions p
              WHERE p.staff_role_id = m.custom_role_id
                AND p.permission_key = 'payments.summary.read'
            )
            AND EXISTS (
              SELECT 1
              FROM app.site_assignments a
              WHERE a.organization_id = dashboard_cash_daily.organization_id
                AND a.staff_membership_id = m.id
                AND a.site_id = dashboard_cash_daily.site_id
                AND a.revoked_at IS NULL
            )
          )
        )
    )
  );

ALTER POLICY dashboard_cash_site_state_summary_select ON app.dashboard_cash_site_state
  TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = dashboard_cash_site_state.organization_id
        AND m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
        AND m.revoked_at IS NULL
        AND o.status IN ('active', 'suspended')
        AND (
          (m.role = 'owner' AND m.custom_role_id IS NULL)
          OR (
            m.custom_role_id IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM app.staff_role_permissions p
              WHERE p.staff_role_id = m.custom_role_id
                AND p.permission_key = 'payments.summary.read'
            )
            AND EXISTS (
              SELECT 1
              FROM app.site_assignments a
              WHERE a.organization_id = dashboard_cash_site_state.organization_id
                AND a.staff_membership_id = m.id
                AND a.site_id = dashboard_cash_site_state.site_id
                AND a.revoked_at IS NULL
            )
          )
        )
    )
  );

ALTER POLICY credential_gate_business_access ON app.customers
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.dashboard_cash_collectors
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.dashboard_cash_daily
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.dashboard_cash_site_state
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.membership_periods
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.membership_plans
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.memberships
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.organizations
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.payment_reversals
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.payments
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.period_settlements
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.site_assignments
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.sites
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.staff_memberships
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.staff_role_permissions
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

ALTER POLICY credential_gate_business_access ON app.staff_roles
  TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY credential_gate_business_access ON app.organization_cash_settings
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY credential_gate_business_access ON private.staff_cash_pins
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE OR REPLACE FUNCTION private.dashboard_cash_rebuild_site_timezone()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_was_ready boolean;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'gymtrack:dashboard_cash:' || NEW.organization_id::text || ':' || NEW.id::text,
      0
    )
  );

  SELECT state.ready
  INTO v_was_ready
  FROM app.dashboard_cash_site_state state
  WHERE state.organization_id = NEW.organization_id
    AND state.site_id = NEW.id;

  IF NOT COALESCE(v_was_ready, false) THEN
    RETURN NULL;
  END IF;

  PERFORM private.rebuild_dashboard_cash_site(NEW.organization_id, NEW.id);

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.dashboard_cash_rebuild_site_timezone()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE OR REPLACE FUNCTION private.payment_ledger_first_page(p_organization_id uuid, p_limit integer)
RETURNS TABLE (
  id uuid, organization_id uuid, membership_period_id uuid, amount_minor bigint,
  currency text, method text, received_at timestamptz, recorded_at timestamptz,
  recorded_by_auth_user_id uuid, collected_site_id uuid, backdate_reason text,
  site_id uuid, member_id uuid, membership_id uuid, period_state text,
  reversal_id uuid, reversed_by_auth_user_id uuid, reason text, reversed_at timestamptz,
  contact_email text, display_name text, collector_role text, collector_id uuid
)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
SET plan_cache_mode = force_generic_plan
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101 OR NOT EXISTS (
    SELECT 1 FROM app.staff_memberships AS sm
    WHERE sm.organization_id = p_organization_id
      AND sm.auth_user_id = nullif((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND sm.revoked_at IS NULL AND sm.role = 'owner'
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT p.id, p.organization_id, p.membership_period_id, p.amount_minor,
    p.currency::text, p.method::text, p.received_at, p.recorded_at,
    p.recorded_by_auth_user_id, p.collected_site_id, p.backdate_reason,
    mp.site_id, mp.customer_id, mp.membership_id,
    CASE WHEN mp.status = 'cancelled' THEN 'cancelled'
      WHEN mp.status = 'exempt' THEN 'exempt'
      WHEN ps.id IS NOT NULL THEN 'paid'
      WHEN mp.due_date < (now() AT TIME ZONE s.timezone)::date THEN 'overdue'
      ELSE 'unpaid' END,
    r.id, r.reversed_by_auth_user_id, r.reason, r.reversed_at,
    c.contact_email::text, c.display_name::text, c.role::text, c.id
  FROM (
    SELECT t.id, t.organization_id, t.membership_period_id, t.amount_minor,
      t.currency, t.method, t.received_at, t.recorded_at,
      t.recorded_by_auth_user_id, t.collected_site_id, t.backdate_reason
    FROM app.payments AS t
    WHERE t.organization_id = p_organization_id
    ORDER BY t.recorded_at DESC, t.id DESC LIMIT p_limit
  ) AS p
  JOIN app.membership_periods AS mp ON mp.organization_id = p.organization_id AND mp.id = p.membership_period_id
  JOIN app.sites AS s ON s.organization_id = mp.organization_id AND s.id = mp.site_id
  LEFT JOIN app.period_settlements AS ps ON ps.organization_id = mp.organization_id AND ps.membership_period_id = mp.id
  LEFT JOIN app.payment_reversals AS r ON r.organization_id = p.organization_id AND r.payment_id = p.id
  LEFT JOIN LATERAL (
    SELECT sm.id, sm.contact_email, sm.display_name, sm.role
    FROM app.staff_memberships AS sm
    WHERE sm.organization_id = p.organization_id AND sm.auth_user_id = p.recorded_by_auth_user_id
    ORDER BY (sm.revoked_at IS NULL) DESC, sm.created_at DESC, sm.id DESC LIMIT 1
  ) AS c ON true
  ORDER BY p.recorded_at DESC, p.id DESC;
END
$$;

REVOKE ALL ON FUNCTION private.payment_ledger_first_page(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.payment_ledger_first_page(uuid, integer) TO gymtrack_runtime;

DROP TRIGGER staff_memberships_sync_announcement_realtime_channels ON app.staff_memberships;

CREATE TRIGGER staff_memberships_sync_announcement_realtime_channels_ins_del
AFTER INSERT OR DELETE ON app.staff_memberships
FOR EACH ROW
EXECUTE FUNCTION private.sync_announcement_realtime_channels();

CREATE TRIGGER staff_memberships_sync_announcement_realtime_channels_update
AFTER UPDATE ON app.staff_memberships
FOR EACH ROW
WHEN (
  OLD.role IS DISTINCT FROM NEW.role
  OR OLD.custom_role_id IS DISTINCT FROM NEW.custom_role_id
  OR OLD.revoked_at IS DISTINCT FROM NEW.revoked_at
  OR OLD.auth_user_id IS DISTINCT FROM NEW.auth_user_id
  OR OLD.organization_id IS DISTINCT FROM NEW.organization_id
)
EXECUTE FUNCTION private.sync_announcement_realtime_channels();

DROP INDEX IF EXISTS app.memberships_customer_idx;
DROP INDEX IF EXISTS app.sites_organization_id_idx;
DROP INDEX IF EXISTS private.credential_delivery_intents_identity_idx;

CREATE INDEX customers_org_lower_first_name_idx
  ON app.customers (organization_id, lower(first_name) text_pattern_ops);

CREATE INDEX customers_org_lower_last_name_idx
  ON app.customers (organization_id, lower(last_name) text_pattern_ops);

CREATE INDEX customers_org_lower_phone_idx
  ON app.customers (organization_id, lower(phone) text_pattern_ops)
  WHERE phone IS NOT NULL;

CREATE INDEX staff_memberships_org_user_created_idx
  ON app.staff_memberships (organization_id, auth_user_id, created_at DESC);

CREATE INDEX announcement_sites_org_site_idx
  ON app.announcement_sites (organization_id, site_id, announcement_id);

COMMIT;
