BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.monthly_report_list(
  p_organization_id uuid, p_from date, p_until date, p_metrics text[],
  p_site_id uuid, p_item_id text, p_sources text[], p_offset integer, p_limit integer
) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  moment timestamptz := statement_timestamp();
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() OR NOT EXISTS (
    SELECT 1 FROM app.staff_memberships staff
    WHERE staff.organization_id = p_organization_id AND staff.auth_user_id = actor
      AND staff.role = 'owner' AND staff.revoked_at IS NULL
  ) OR (p_site_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM app.sites site WHERE site.organization_id = p_organization_id AND site.id = p_site_id
  )) THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;
  IF p_from IS NULL OR p_until IS NULL OR p_until <= p_from OR p_until > p_from + 31
    OR p_metrics IS NULL OR p_sources IS NULL
    OR p_offset IS NULL OR p_offset < 0 OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 THEN
    RETURN jsonb_build_object('state', 'invalid');
  END IF;

  RETURN (
    WITH event AS MATERIALIZED (
      SELECT row_event.* FROM private.monthly_report_events(p_organization_id, p_from, p_until, moment) row_event
      WHERE row_event.metric = ANY (p_metrics)
        AND (p_site_id IS NULL OR row_event.site_id = p_site_id)
        AND (p_item_id IS NULL OR row_event.item_id = p_item_id)
    ), page AS (
      SELECT * FROM event
      ORDER BY occurred_at DESC, source_id DESC, metric, item_id, item_count DESC, amount_minor DESC
      OFFSET p_offset LIMIT p_limit
    )
    SELECT jsonb_build_object(
      'state', 'ready',
      'available', NOT EXISTS (
        SELECT 1 FROM app.sites site
        JOIN private.report_sources source ON source.source = ANY (p_sources)
        WHERE site.organization_id = p_organization_id AND (p_site_id IS NULL OR site.id = p_site_id)
          AND source.available_from >= LEAST(p_until::timestamp AT TIME ZONE site.timezone, moment)
      ),
      'lines', (SELECT count(*) FROM event),
      'count', (SELECT COALESCE(sum(item_count), 0) FROM event),
      'amountMinor', (SELECT COALESCE(sum(amount_minor), 0)::text FROM event),
      'items', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'sourceId', page.source_id,
          'metric', page.metric,
          'siteId', page.site_id,
          'occurredAt', to_char(page.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'itemId', page.item_id,
          'label', page.item_label,
          'amountMinor', page.amount_minor::text,
          'member', CASE WHEN member.id IS NOT NULL THEN jsonb_build_object(
            'id', member.id, 'name', member.full_name, 'code', member.member_code::text) END,
          'person', CASE WHEN page.metric = 'cash_difference' THEN (
            SELECT staff.display_name FROM app.cash_sessions session
            JOIN app.staff_memberships staff
              ON staff.organization_id = session.organization_id AND staff.auth_user_id = session.person_auth_user_id
            WHERE session.organization_id = p_organization_id AND session.id = page.source_id::uuid
            ORDER BY staff.created_at DESC, staff.id DESC LIMIT 1) END
        ) ORDER BY page.occurred_at DESC, page.source_id DESC, page.metric, page.item_id,
          page.item_count DESC, page.amount_minor DESC)
        FROM page
        LEFT JOIN app.customers member
          ON member.organization_id = p_organization_id AND member.id = page.customer_id
      ), '[]'::jsonb)
    )
  );
END
$$;

REVOKE ALL ON FUNCTION private.monthly_report_list(uuid, date, date, text[], uuid, text, text[], integer, integer)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.monthly_report_list(uuid, date, date, text[], uuid, text, text[], integer, integer)
  TO gymtrack_runtime;

COMMIT;
