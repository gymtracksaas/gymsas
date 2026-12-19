CREATE FUNCTION private.dashboard_deadline_rows(p_organization_id uuid, p_site_ids uuid[], p_expired boolean)
RETURNS TABLE (
  "membershipId" uuid, "periodId" uuid, name text, "memberNumber" text, phone text,
  site text, plan text, "planId" uuid, date text, "paymentState" text
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog
SET plan_cache_mode = force_generic_plan
AS $function$
BEGIN
  RETURN QUERY
  SELECT m.id, mp.id, c.first_name || ' ' || c.last_name,
    'GT-' || lpad(c.member_number::text, greatest(6, length(c.member_number::text)), '0'),
    c.phone::text, s.name::text, pl.name::text, m.membership_plan_id, m.end_date::text,
    CASE WHEN mp.id IS NULL THEN 'review'
         WHEN mp.status = 'exempt' THEN 'exempt'
         WHEN ps.id IS NOT NULL THEN 'paid'
         WHEN mp.due_date < (now() AT TIME ZONE s.timezone)::date THEN 'overdue'
         ELSE 'unpaid' END
  FROM app.memberships m
  JOIN app.sites s ON s.organization_id = m.organization_id AND s.id = m.site_id
  JOIN app.customers c ON c.organization_id = m.organization_id AND c.site_id = m.site_id AND c.id = m.customer_id
  LEFT JOIN app.membership_plans pl ON pl.organization_id = m.organization_id AND pl.id = m.membership_plan_id
  LEFT JOIN app.membership_periods mp ON mp.organization_id = m.organization_id AND mp.membership_id = m.id
    AND mp.status <> 'cancelled' AND mp.starts_on <= m.end_date AND mp.ends_on_exclusive > m.end_date
  LEFT JOIN app.period_settlements ps ON ps.organization_id = mp.organization_id AND ps.membership_period_id = mp.id
  WHERE m.organization_id = p_organization_id AND (p_site_ids IS NULL OR m.site_id = ANY(p_site_ids))
    AND m.status IN ('active', 'expired')
    AND CASE WHEN p_expired THEN
      (m.status = 'expired' OR m.end_date < (now() AT TIME ZONE s.timezone)::date)
      AND NOT EXISTS (
        SELECT 1 FROM app.memberships successor
        WHERE successor.organization_id = m.organization_id AND successor.site_id = m.site_id
          AND successor.customer_id = m.customer_id AND successor.id <> m.id
          AND successor.status = 'active' AND successor.end_date >= (now() AT TIME ZONE s.timezone)::date
      )
    ELSE m.status = 'active' AND m.end_date > (now() AT TIME ZONE s.timezone)::date
      AND m.end_date <= (now() AT TIME ZONE s.timezone)::date + 7 END
  ORDER BY CASE WHEN p_expired THEN m.end_date END DESC, CASE WHEN p_expired THEN m.id END DESC,
    m.end_date, m.id, mp.id
  LIMIT 7;
END;
$function$;

REVOKE ALL ON FUNCTION private.dashboard_deadline_rows(uuid, uuid[], boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.dashboard_deadline_rows(uuid, uuid[], boolean) TO gymtrack_runtime;
