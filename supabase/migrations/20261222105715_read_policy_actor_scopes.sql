BEGIN;

SET LOCAL lock_timeout = '5s';

SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.actor_member_organization_ids() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN ARRAY(
    SELECT m.organization_id FROM app.staff_memberships m
    WHERE m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND m.revoked_at IS NULL
  );
END
$$;

CREATE FUNCTION private.actor_operational_organization_ids() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN ARRAY(
    SELECT m.organization_id FROM app.staff_memberships m
    JOIN app.organizations o ON o.id = m.organization_id
    WHERE m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND m.revoked_at IS NULL
      AND o.status IN ('active', 'suspended')
  );
END
$$;

CREATE FUNCTION private.actor_owner_organization_ids() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN ARRAY(
    SELECT m.organization_id FROM app.staff_memberships m
    WHERE m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND m.revoked_at IS NULL
      AND m.role = 'owner'
  );
END
$$;

CREATE FUNCTION private.actor_manager_organization_ids() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN ARRAY(
    SELECT m.organization_id FROM app.staff_memberships m
    WHERE m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND m.revoked_at IS NULL
      AND m.role = 'manager'
  );
END
$$;

CREATE FUNCTION private.actor_manager_site_ids() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN ARRAY(
    SELECT a.site_id FROM app.staff_memberships m
    JOIN app.site_assignments a
      ON a.organization_id = m.organization_id AND a.staff_membership_id = m.id
    WHERE m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND m.revoked_at IS NULL
      AND m.role = 'manager'
      AND a.revoked_at IS NULL
  );
END
$$;

CREATE FUNCTION private.actor_permission_organization_ids(p_permissions text[]) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
SET plan_cache_mode = force_generic_plan
AS $$
BEGIN
  RETURN ARRAY(
    SELECT m.organization_id FROM app.staff_memberships m
    WHERE m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND m.revoked_at IS NULL
      AND m.custom_role_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM app.staff_role_permissions p
        WHERE p.staff_role_id = m.custom_role_id
          AND p.permission_key = ANY (p_permissions)
      )
  );
END
$$;

CREATE FUNCTION private.actor_permission_site_ids(p_permissions text[]) RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
SET plan_cache_mode = force_generic_plan
AS $$
BEGIN
  RETURN ARRAY(
    SELECT a.site_id FROM app.staff_memberships m
    JOIN app.site_assignments a
      ON a.organization_id = m.organization_id AND a.staff_membership_id = m.id
    WHERE m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND m.revoked_at IS NULL
      AND m.custom_role_id IS NOT NULL
      AND a.revoked_at IS NULL
      AND EXISTS (
        SELECT 1 FROM app.staff_role_permissions p
        WHERE p.staff_role_id = m.custom_role_id
          AND p.permission_key = ANY (p_permissions)
      )
  );
END
$$;

CREATE FUNCTION private.actor_visible_organization_ids() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN ARRAY(
    SELECT DISTINCT m.organization_id FROM app.staff_memberships m
    WHERE (
      (m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid AND m.revoked_at IS NULL)
      OR m.organization_id IN (
        NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id', true)), '')::uuid,
        NULLIF((SELECT current_setting('gymtrack.invitation_organization_id', true)), '')::uuid
      )
    )
  );
END
$$;

CREATE FUNCTION private.actor_visible_owner_organization_ids() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN ARRAY(
    SELECT DISTINCT m.organization_id FROM app.staff_memberships m
    WHERE m.role = 'owner' AND (
      (m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid AND m.revoked_at IS NULL)
      OR m.organization_id IN (
        NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id', true)), '')::uuid,
        NULLIF((SELECT current_setting('gymtrack.invitation_organization_id', true)), '')::uuid
      )
    )
  );
END
$$;

CREATE FUNCTION private.actor_visible_assigned_site_ids() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN ARRAY(
    SELECT DISTINCT a.site_id FROM app.staff_memberships m
    JOIN app.site_assignments a
      ON a.organization_id = m.organization_id AND a.staff_membership_id = m.id
    WHERE (m.role = 'manager' OR m.custom_role_id IS NOT NULL) AND (
      (m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid AND m.revoked_at IS NULL)
      OR m.organization_id IN (
        NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id', true)), '')::uuid,
        NULLIF((SELECT current_setting('gymtrack.invitation_organization_id', true)), '')::uuid
      )
    )
  );
END
$$;

REVOKE ALL ON FUNCTION
  private.actor_member_organization_ids(),
  private.actor_operational_organization_ids(),
  private.actor_owner_organization_ids(),
  private.actor_manager_organization_ids(),
  private.actor_manager_site_ids(),
  private.actor_permission_organization_ids(text[]),
  private.actor_permission_site_ids(text[]),
  private.actor_visible_organization_ids(),
  private.actor_visible_owner_organization_ids(),
  private.actor_visible_assigned_site_ids()
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  private.actor_member_organization_ids(),
  private.actor_operational_organization_ids(),
  private.actor_owner_organization_ids(),
  private.actor_manager_organization_ids(),
  private.actor_manager_site_ids(),
  private.actor_permission_organization_ids(text[]),
  private.actor_permission_site_ids(text[]),
  private.actor_visible_organization_ids(),
  private.actor_visible_owner_organization_ids(),
  private.actor_visible_assigned_site_ids()
  TO gymtrack_runtime;

ALTER POLICY context_organizations_select ON app.organizations
  TO gymtrack_runtime
  USING (
    id = ANY ((SELECT private.actor_visible_organization_ids())::uuid[])
  );

ALTER POLICY context_sites_select ON app.sites
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_visible_owner_organization_ids())::uuid[])
    OR id = ANY ((SELECT private.actor_visible_assigned_site_ids())::uuid[])
  );

ALTER POLICY customers_staff_select ON app.customers
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR site_id = ANY ((SELECT private.actor_manager_site_ids())::uuid[])
    OR site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['members.read']))::uuid[])
  );

ALTER POLICY memberships_staff_select ON app.memberships
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR site_id = ANY ((SELECT private.actor_manager_site_ids())::uuid[])
    OR site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['memberships.read']))::uuid[])
  );

ALTER POLICY membership_periods_staff_select ON app.membership_periods
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR site_id = ANY ((SELECT private.actor_manager_site_ids())::uuid[])
    OR site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['periods.read', 'payments.collect']))::uuid[])
  );

ALTER POLICY membership_plans_staff_select ON app.membership_plans
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR organization_id = ANY ((SELECT private.actor_manager_organization_ids())::uuid[])
    OR organization_id = ANY ((SELECT private.actor_permission_organization_ids(ARRAY['plans.read']))::uuid[])
  );

ALTER POLICY payments_staff_select ON app.payments
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR collected_site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['payments.summary.read']))::uuid[])
    OR (
      (
        organization_id = ANY ((SELECT private.actor_manager_organization_ids())::uuid[])
        OR organization_id = ANY ((SELECT private.actor_permission_organization_ids(ARRAY['payments.read', 'payments.collect']))::uuid[])
      )
      AND EXISTS (
        SELECT 1 FROM app.membership_periods period
        WHERE period.organization_id = payments.organization_id
          AND period.id = payments.membership_period_id
      )
    )
  );

ALTER POLICY period_settlements_staff_select ON app.period_settlements
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR EXISTS (
      SELECT 1 FROM app.membership_periods period
      WHERE period.organization_id = period_settlements.organization_id
        AND period.id = period_settlements.membership_period_id
    )
  );

ALTER POLICY payment_reversals_staff_select ON app.payment_reversals
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR EXISTS (
      SELECT 1 FROM app.payments payment
      WHERE payment.organization_id = payment_reversals.organization_id
        AND payment.id = payment_reversals.payment_id
    )
  );

ALTER POLICY dashboard_cash_collectors_summary_select ON app.dashboard_cash_collectors
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_operational_organization_ids())::uuid[])
    AND (
      organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['payments.summary.read']))::uuid[])
    )
  );

ALTER POLICY dashboard_cash_daily_summary_select ON app.dashboard_cash_daily
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_operational_organization_ids())::uuid[])
    AND (
      organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['payments.summary.read']))::uuid[])
    )
  );

ALTER POLICY dashboard_cash_site_state_summary_select ON app.dashboard_cash_site_state
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_operational_organization_ids())::uuid[])
    AND (
      organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['payments.summary.read']))::uuid[])
    )
  );

ALTER POLICY organization_cash_settings_staff_select ON app.organization_cash_settings
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_operational_organization_ids())::uuid[])
  );

ALTER POLICY staff_roles_member_select ON app.staff_roles
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_member_organization_ids())::uuid[])
  );

ALTER POLICY staff_role_permissions_member_select ON app.staff_role_permissions
  TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1 FROM app.staff_roles r
      WHERE r.id = staff_role_permissions.staff_role_id
        AND r.organization_id = ANY ((SELECT private.actor_member_organization_ids())::uuid[])
    )
  );

ALTER POLICY announcements_owner_history ON app.announcements
  TO gymtrack_runtime
  USING (
    (SELECT private.credential_gate_allows_business_access())
    AND organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcements.organization_id AND o.status = 'active'
    )
  );

ALTER POLICY announcements_staff_read ON app.announcements
  TO gymtrack_runtime
  USING (
    withdrawn_at IS NULL
    AND published_at <= now()
    AND (expires_at IS NULL OR expires_at > now())
    AND (SELECT private.credential_gate_allows_business_access())
    AND (
      organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR organization_id = ANY ((SELECT private.actor_manager_organization_ids())::uuid[])
    )
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcements.organization_id AND o.status = 'active'
    )
    AND (
      NOT targeted
      OR EXISTS (
        SELECT 1 FROM app.announcement_sites s
        WHERE s.organization_id = announcements.organization_id
          AND s.announcement_id = announcements.id
      )
    )
  );

ALTER POLICY announcement_sites_read ON app.announcement_sites
  TO gymtrack_runtime
  USING (
    (SELECT private.credential_gate_allows_business_access())
    AND (
      organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR site_id = ANY ((SELECT private.actor_manager_site_ids())::uuid[])
    )
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcement_sites.organization_id AND o.status = 'active'
    )
  );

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
    SELECT newest.* FROM (
      SELECT t.id, t.organization_id, t.membership_period_id, t.amount_minor,
        t.currency, t.method, t.received_at, t.recorded_at,
        t.recorded_by_auth_user_id, t.collected_site_id, t.backdate_reason
      FROM app.payments AS t
      WHERE t.organization_id = p_organization_id
      ORDER BY t.recorded_at DESC, t.id DESC LIMIT 101
    ) AS newest
    ORDER BY newest.recorded_at DESC, newest.id DESC LIMIT p_limit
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

COMMIT;
