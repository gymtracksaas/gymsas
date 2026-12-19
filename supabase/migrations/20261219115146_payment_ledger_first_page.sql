CREATE FUNCTION private.payment_ledger_first_page(p_organization_id uuid, p_limit integer)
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
      AND sm.auth_user_id = nullif(current_setting('gymtrack.auth_user_id', true), '')::uuid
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
  JOIN app.sites AS cs ON cs.organization_id = p.organization_id AND cs.id = p.collected_site_id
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
