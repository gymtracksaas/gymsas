CREATE OR REPLACE FUNCTION private.dashboard_deadline_rows(p_organization_id uuid, p_site_ids uuid[], p_expired boolean)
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
  WITH visible AS NOT MATERIALIZED (
    SELECT m.id, m.organization_id, m.site_id, m.customer_id, m.membership_plan_id,
      m.end_date, m.status, s.timezone, s.name AS site_name, c.first_name, c.last_name, c.member_number, c.phone
    FROM app.memberships m
    JOIN app.sites s ON s.organization_id = m.organization_id AND s.id = m.site_id
    JOIN app.customers c ON c.organization_id = m.organization_id AND c.site_id = m.site_id AND c.id = m.customer_id
    WHERE m.organization_id = p_organization_id AND (p_site_ids IS NULL OR m.site_id = ANY(p_site_ids))
  ), page AS MATERIALIZED (
    (SELECT v.* FROM visible v
     WHERE NOT p_expired AND v.status = 'active'
       AND v.end_date BETWEEN (now() AT TIME ZONE 'UTC')::date AND (now() AT TIME ZONE 'UTC')::date + 8
       AND v.end_date > (now() AT TIME ZONE v.timezone)::date
       AND v.end_date <= (now() AT TIME ZONE v.timezone)::date + 7
     ORDER BY v.end_date, v.id LIMIT 7)
    UNION ALL
    (SELECT v.* FROM visible v
     WHERE p_expired AND v.status IN ('active', 'expired')
       AND (v.status = 'expired' OR v.end_date < (now() AT TIME ZONE v.timezone)::date)
       AND NOT EXISTS (
         SELECT 1 FROM app.memberships successor
         WHERE successor.organization_id = v.organization_id AND successor.site_id = v.site_id
           AND successor.customer_id = v.customer_id AND successor.id <> v.id
           AND successor.status = 'active' AND successor.end_date >= (now() AT TIME ZONE v.timezone)::date
       )
     ORDER BY v.end_date DESC, v.id DESC LIMIT 7)
  )
  SELECT m.id, mp.id, m.first_name || ' ' || m.last_name,
    'GT-' || lpad(m.member_number::text, greatest(6, length(m.member_number::text)), '0'),
    m.phone::text, m.site_name::text, pl.name::text, m.membership_plan_id, m.end_date::text,
    CASE WHEN mp.id IS NULL THEN 'review'
         WHEN mp.status = 'exempt' THEN 'exempt'
         WHEN ps.id IS NOT NULL THEN 'paid'
         WHEN mp.due_date < (now() AT TIME ZONE m.timezone)::date THEN 'overdue'
         ELSE 'unpaid' END
  FROM page m
  LEFT JOIN app.membership_plans pl ON pl.organization_id = m.organization_id AND pl.id = m.membership_plan_id
  LEFT JOIN app.membership_periods mp ON mp.organization_id = m.organization_id AND mp.membership_id = m.id
    AND mp.status <> 'cancelled' AND mp.starts_on <= m.end_date AND mp.ends_on_exclusive > m.end_date
  LEFT JOIN app.period_settlements ps ON ps.organization_id = mp.organization_id AND ps.membership_period_id = mp.id
  ORDER BY CASE WHEN p_expired THEN m.end_date END DESC, CASE WHEN p_expired THEN m.id END DESC,
    m.end_date, m.id, mp.id
  LIMIT 7;
END;
$function$;
