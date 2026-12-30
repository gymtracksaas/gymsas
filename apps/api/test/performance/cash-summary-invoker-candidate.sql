CREATE OR REPLACE FUNCTION app.cash_summary_rows_candidate(p_organization_id uuid, p_site_ids uuid[])
RETURNS TABLE (
  "siteId" uuid,
  "siteName" text,
  "authUserId" uuid,
  email text,
  "todayCount" text,
  "todayNet" text,
  "todayReversedCount" text,
  "todayReversedAmount" text,
  "weekCount" text,
  "weekNet" text,
  "weekReversedCount" text,
  "weekReversedAmount" text,
  "monthCount" text,
  "monthNet" text,
  "monthReversedCount" text,
  "monthReversedAmount" text
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
#variable_conflict use_column
BEGIN
  IF p_site_ids IS NULL THEN
    RETURN QUERY
    WITH RECURSIVE collector_groups AS (
      (SELECT g.collected_site_id AS site_id, g.recorded_by_auth_user_id AS collector
        FROM app.payments g WHERE g.organization_id = p_organization_id AND g.amount_minor > 0
        ORDER BY g.collected_site_id, g.recorded_by_auth_user_id LIMIT 1)
      UNION ALL
      SELECT next_group.site_id, next_group.collector
      FROM collector_groups previous
      CROSS JOIN LATERAL (
        SELECT n.collected_site_id AS site_id, n.recorded_by_auth_user_id AS collector
        FROM app.payments n
        WHERE n.organization_id = p_organization_id AND n.amount_minor > 0
          AND (n.collected_site_id, n.recorded_by_auth_user_id) > (previous.site_id, previous.collector)
        ORDER BY n.collected_site_id, n.recorded_by_auth_user_id LIMIT 1
      ) next_group
    ), site_clock AS MATERIALIZED (
      SELECT s.id AS site_id, s.name AS name, s.timezone AS timezone, now() AT TIME ZONE s.timezone AS local_now
      FROM app.sites s
      WHERE s.organization_id = p_organization_id
    ), window_start AS MATERIALIZED (
      SELECT min(least(date_trunc('week', site_clock.local_now), date_trunc('month', site_clock.local_now))
        AT TIME ZONE site_clock.timezone) AS since
      FROM site_clock
    ), recent_payments AS MATERIALIZED (
      SELECT r.id AS id, r.collected_site_id AS site_id, r.recorded_by_auth_user_id AS collector,
        r.received_at AS received_at, r.amount_minor AS amount
      FROM app.payments r
      WHERE r.organization_id = p_organization_id AND r.received_at >= (SELECT window_start.since FROM window_start)
    ), reversed AS MATERIALIZED (
      SELECT pr.payment_id AS payment_id, pr.reversed_at AS reversed_at
      FROM app.payment_reversals pr
      WHERE pr.organization_id = p_organization_id
        AND (pr.reversed_at >= (SELECT window_start.since FROM window_start)
          OR pr.payment_id = ANY (ARRAY(SELECT recent_payments.id FROM recent_payments)))
    ), recent AS MATERIALIZED (
      SELECT recent_payments.site_id, recent_payments.collector, recent_payments.received_at AS event_time,
        reversed.reversed_at AS other_time, false AS reversed, recent_payments.amount
      FROM recent_payments
      LEFT JOIN reversed ON reversed.payment_id = recent_payments.id
      UNION ALL
      SELECT recent_payments.site_id, recent_payments.collector, reversed.reversed_at,
        recent_payments.received_at, true, recent_payments.amount
      FROM recent_payments
      JOIN reversed ON reversed.payment_id = recent_payments.id
      WHERE reversed.reversed_at >= (SELECT window_start.since FROM window_start)
      UNION ALL
      SELECT late.collected_site_id, late.recorded_by_auth_user_id, reversed.reversed_at,
        late.received_at, true, late.amount_minor
      FROM app.payments late
      JOIN reversed ON reversed.payment_id = late.id
      WHERE late.organization_id = p_organization_id
        AND reversed.reversed_at >= (SELECT window_start.since FROM window_start)
        AND NOT EXISTS (SELECT 1 FROM recent_payments WHERE recent_payments.id = late.id)
    ), events AS (
      SELECT recent.site_id, recent.collector, recent.reversed, recent.amount,
        (recent.event_time AT TIME ZONE site_clock.timezone)::date AS event_day,
        COALESCE((recent.event_time AT TIME ZONE site_clock.timezone)::date
          = (recent.other_time AT TIME ZONE site_clock.timezone)::date, false) AS same_day,
        site_clock.local_now
      FROM recent
      JOIN site_clock ON site_clock.site_id = recent.site_id
    ), recent_totals AS (
      SELECT events.site_id AS recent_site, events.collector AS recent_collector,
          count(*) FILTER (WHERE NOT events.reversed AND NOT events.same_day AND events.event_day >= date_trunc('day', events.local_now)) AS "todayCount",
          COALESCE(sum(CASE WHEN events.reversed THEN -events.amount ELSE events.amount END) FILTER (WHERE NOT events.same_day AND events.event_day >= date_trunc('day', events.local_now)), 0) AS "todayNet",
          count(*) FILTER (WHERE events.reversed AND events.event_day >= date_trunc('day', events.local_now)) AS "todayReversedCount",
          COALESCE(sum(events.amount) FILTER (WHERE events.reversed AND events.event_day >= date_trunc('day', events.local_now)), 0) AS "todayReversedAmount",
          count(*) FILTER (WHERE NOT events.reversed AND NOT events.same_day AND events.event_day >= date_trunc('week', events.local_now)) AS "weekCount",
          COALESCE(sum(CASE WHEN events.reversed THEN -events.amount ELSE events.amount END) FILTER (WHERE NOT events.same_day AND events.event_day >= date_trunc('week', events.local_now)), 0) AS "weekNet",
          count(*) FILTER (WHERE events.reversed AND events.event_day >= date_trunc('week', events.local_now)) AS "weekReversedCount",
          COALESCE(sum(events.amount) FILTER (WHERE events.reversed AND events.event_day >= date_trunc('week', events.local_now)), 0) AS "weekReversedAmount",
          count(*) FILTER (WHERE NOT events.reversed AND NOT events.same_day AND events.event_day >= date_trunc('month', events.local_now)) AS "monthCount",
          COALESCE(sum(CASE WHEN events.reversed THEN -events.amount ELSE events.amount END) FILTER (WHERE NOT events.same_day AND events.event_day >= date_trunc('month', events.local_now)), 0) AS "monthNet",
          count(*) FILTER (WHERE events.reversed AND events.event_day >= date_trunc('month', events.local_now)) AS "monthReversedCount",
          COALESCE(sum(events.amount) FILTER (WHERE events.reversed AND events.event_day >= date_trunc('month', events.local_now)), 0) AS "monthReversedAmount"
      FROM events GROUP BY events.site_id, events.collector
    ), totals AS (
      SELECT collector_groups.site_id, collector_groups.collector, recent_totals.*
      FROM collector_groups
      LEFT JOIN recent_totals ON recent_totals.recent_site = collector_groups.site_id
        AND recent_totals.recent_collector = collector_groups.collector
    )
    SELECT totals.site_id, site_clock.name::text, totals.collector, sm.contact_email,
      COALESCE(sum(totals."todayCount"), 0)::text, COALESCE(sum(totals."todayNet"), 0)::text, COALESCE(sum(totals."todayReversedCount"), 0)::text, COALESCE(sum(totals."todayReversedAmount"), 0)::text,
      COALESCE(sum(totals."weekCount"), 0)::text, COALESCE(sum(totals."weekNet"), 0)::text, COALESCE(sum(totals."weekReversedCount"), 0)::text, COALESCE(sum(totals."weekReversedAmount"), 0)::text,
      COALESCE(sum(totals."monthCount"), 0)::text, COALESCE(sum(totals."monthNet"), 0)::text, COALESCE(sum(totals."monthReversedCount"), 0)::text, COALESCE(sum(totals."monthReversedAmount"), 0)::text
    FROM totals
    JOIN site_clock ON site_clock.site_id = totals.site_id
    LEFT JOIN app.staff_memberships sm ON sm.organization_id = p_organization_id
      AND sm.auth_user_id = totals.collector AND sm.revoked_at IS NULL
    GROUP BY totals.site_id, site_clock.name, totals.collector, sm.contact_email;
  ELSE
    RETURN QUERY
    WITH RECURSIVE collector_groups AS (
      (SELECT g.collected_site_id AS site_id, g.recorded_by_auth_user_id AS collector
        FROM app.payments g WHERE g.organization_id = p_organization_id AND g.collected_site_id = ANY (p_site_ids) AND g.amount_minor > 0
        ORDER BY g.collected_site_id, g.recorded_by_auth_user_id LIMIT 1)
      UNION ALL
      SELECT next_group.site_id, next_group.collector
      FROM collector_groups previous
      CROSS JOIN LATERAL (
        SELECT n.collected_site_id AS site_id, n.recorded_by_auth_user_id AS collector
        FROM app.payments n
        WHERE n.organization_id = p_organization_id AND n.collected_site_id = ANY (p_site_ids) AND n.amount_minor > 0
          AND (n.collected_site_id, n.recorded_by_auth_user_id) > (previous.site_id, previous.collector)
        ORDER BY n.collected_site_id, n.recorded_by_auth_user_id LIMIT 1
      ) next_group
    ), site_clock AS MATERIALIZED (
      SELECT s.id AS site_id, s.name AS name, s.timezone AS timezone, now() AT TIME ZONE s.timezone AS local_now
      FROM app.sites s
      WHERE s.organization_id = p_organization_id AND s.id = ANY (p_site_ids)
    ), window_start AS MATERIALIZED (
      SELECT min(least(date_trunc('week', site_clock.local_now), date_trunc('month', site_clock.local_now))
        AT TIME ZONE site_clock.timezone) AS since
      FROM site_clock
    ), recent_payments AS MATERIALIZED (
      SELECT r.id AS id, r.collected_site_id AS site_id, r.recorded_by_auth_user_id AS collector,
        r.received_at AS received_at, r.amount_minor AS amount
      FROM app.payments r
      WHERE r.organization_id = p_organization_id AND r.collected_site_id = ANY (p_site_ids) AND r.received_at >= (SELECT window_start.since FROM window_start)
    ), reversed AS MATERIALIZED (
      SELECT pr.payment_id AS payment_id, pr.reversed_at AS reversed_at
      FROM app.payment_reversals pr
      WHERE pr.organization_id = p_organization_id
        AND (pr.reversed_at >= (SELECT window_start.since FROM window_start)
          OR pr.payment_id = ANY (ARRAY(SELECT recent_payments.id FROM recent_payments)))
    ), recent AS MATERIALIZED (
      SELECT recent_payments.site_id, recent_payments.collector, recent_payments.received_at AS event_time,
        reversed.reversed_at AS other_time, false AS reversed, recent_payments.amount
      FROM recent_payments
      LEFT JOIN reversed ON reversed.payment_id = recent_payments.id
      UNION ALL
      SELECT recent_payments.site_id, recent_payments.collector, reversed.reversed_at,
        recent_payments.received_at, true, recent_payments.amount
      FROM recent_payments
      JOIN reversed ON reversed.payment_id = recent_payments.id
      WHERE reversed.reversed_at >= (SELECT window_start.since FROM window_start)
      UNION ALL
      SELECT late.collected_site_id, late.recorded_by_auth_user_id, reversed.reversed_at,
        late.received_at, true, late.amount_minor
      FROM app.payments late
      JOIN reversed ON reversed.payment_id = late.id
      WHERE late.organization_id = p_organization_id AND late.collected_site_id = ANY (p_site_ids)
        AND reversed.reversed_at >= (SELECT window_start.since FROM window_start)
        AND late.id = ANY (ARRAY(
            SELECT reversed.payment_id FROM reversed
            WHERE reversed.reversed_at >= (SELECT window_start.since FROM window_start)
              AND NOT EXISTS (SELECT 1 FROM recent_payments WHERE recent_payments.id = reversed.payment_id)
          ))
    ), events AS (
      SELECT recent.site_id, recent.collector, recent.reversed, recent.amount,
        (recent.event_time AT TIME ZONE site_clock.timezone)::date AS event_day,
        COALESCE((recent.event_time AT TIME ZONE site_clock.timezone)::date
          = (recent.other_time AT TIME ZONE site_clock.timezone)::date, false) AS same_day,
        site_clock.local_now
      FROM recent
      JOIN site_clock ON site_clock.site_id = recent.site_id
    ), recent_totals AS (
      SELECT events.site_id AS recent_site, events.collector AS recent_collector,
          count(*) FILTER (WHERE NOT events.reversed AND NOT events.same_day AND events.event_day >= date_trunc('day', events.local_now)) AS "todayCount",
          COALESCE(sum(CASE WHEN events.reversed THEN -events.amount ELSE events.amount END) FILTER (WHERE NOT events.same_day AND events.event_day >= date_trunc('day', events.local_now)), 0) AS "todayNet",
          count(*) FILTER (WHERE events.reversed AND events.event_day >= date_trunc('day', events.local_now)) AS "todayReversedCount",
          COALESCE(sum(events.amount) FILTER (WHERE events.reversed AND events.event_day >= date_trunc('day', events.local_now)), 0) AS "todayReversedAmount",
          count(*) FILTER (WHERE NOT events.reversed AND NOT events.same_day AND events.event_day >= date_trunc('week', events.local_now)) AS "weekCount",
          COALESCE(sum(CASE WHEN events.reversed THEN -events.amount ELSE events.amount END) FILTER (WHERE NOT events.same_day AND events.event_day >= date_trunc('week', events.local_now)), 0) AS "weekNet",
          count(*) FILTER (WHERE events.reversed AND events.event_day >= date_trunc('week', events.local_now)) AS "weekReversedCount",
          COALESCE(sum(events.amount) FILTER (WHERE events.reversed AND events.event_day >= date_trunc('week', events.local_now)), 0) AS "weekReversedAmount",
          count(*) FILTER (WHERE NOT events.reversed AND NOT events.same_day AND events.event_day >= date_trunc('month', events.local_now)) AS "monthCount",
          COALESCE(sum(CASE WHEN events.reversed THEN -events.amount ELSE events.amount END) FILTER (WHERE NOT events.same_day AND events.event_day >= date_trunc('month', events.local_now)), 0) AS "monthNet",
          count(*) FILTER (WHERE events.reversed AND events.event_day >= date_trunc('month', events.local_now)) AS "monthReversedCount",
          COALESCE(sum(events.amount) FILTER (WHERE events.reversed AND events.event_day >= date_trunc('month', events.local_now)), 0) AS "monthReversedAmount"
      FROM events GROUP BY events.site_id, events.collector
    ), totals AS (
      SELECT collector_groups.site_id, collector_groups.collector, recent_totals.*
      FROM collector_groups
      LEFT JOIN recent_totals ON recent_totals.recent_site = collector_groups.site_id
        AND recent_totals.recent_collector = collector_groups.collector
    )
    SELECT totals.site_id, site_clock.name::text, totals.collector, sm.contact_email,
      COALESCE(sum(totals."todayCount"), 0)::text, COALESCE(sum(totals."todayNet"), 0)::text, COALESCE(sum(totals."todayReversedCount"), 0)::text, COALESCE(sum(totals."todayReversedAmount"), 0)::text,
      COALESCE(sum(totals."weekCount"), 0)::text, COALESCE(sum(totals."weekNet"), 0)::text, COALESCE(sum(totals."weekReversedCount"), 0)::text, COALESCE(sum(totals."weekReversedAmount"), 0)::text,
      COALESCE(sum(totals."monthCount"), 0)::text, COALESCE(sum(totals."monthNet"), 0)::text, COALESCE(sum(totals."monthReversedCount"), 0)::text, COALESCE(sum(totals."monthReversedAmount"), 0)::text
    FROM totals
    JOIN site_clock ON site_clock.site_id = totals.site_id
    LEFT JOIN app.staff_memberships sm ON sm.organization_id = p_organization_id
      AND sm.auth_user_id = totals.collector AND sm.revoked_at IS NULL
    GROUP BY totals.site_id, site_clock.name, totals.collector, sm.contact_email;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION app.cash_summary_rows_candidate(uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cash_summary_rows_candidate(uuid, uuid[]) TO gymtrack_runtime;
