BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.sites, app.payment_reversals IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE app.dashboard_cash_daily
  ADD COLUMN cancelled_later_count bigint NOT NULL DEFAULT 0,
  ADD COLUMN cancelled_later_amount_minor numeric(30,0) NOT NULL DEFAULT 0,
  ADD COLUMN prior_reversed_amount_minor numeric(30,0) NOT NULL DEFAULT 0,
  ADD CONSTRAINT dashboard_cash_daily_cancellation_days_check
    CHECK (
      cancelled_later_count >= 0
      AND cancelled_later_amount_minor >= 0
      AND prior_reversed_amount_minor >= 0
      AND prior_reversed_amount_minor <= reversed_amount_minor
    );

CREATE OR REPLACE FUNCTION private.dashboard_cash_apply_reversal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_site_id uuid;
  v_collector_auth_user_id uuid;
  v_amount numeric(30,0);
  v_received_at timestamptz;
  v_ready boolean;
  v_timezone text;
  v_received_day date;
  v_reversal_day date;
BEGIN
  SELECT payment.collected_site_id,
         payment.recorded_by_auth_user_id,
         payment.amount_minor::numeric(30,0),
         payment.received_at
  INTO v_site_id,
       v_collector_auth_user_id,
       v_amount,
       v_received_at
  FROM app.payments payment
  WHERE payment.organization_id = NEW.organization_id
    AND payment.id = NEW.payment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment not found'
      USING ERRCODE = '23503';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'gymtrack:dashboard_cash:' || NEW.organization_id::text || ':' || v_site_id::text,
      0
    )
  );

  SELECT state.ready, site.timezone
  INTO v_ready, v_timezone
  FROM app.dashboard_cash_site_state state
  JOIN app.sites site
    ON site.organization_id = state.organization_id
   AND site.id = state.site_id
  WHERE state.organization_id = NEW.organization_id
    AND state.site_id = v_site_id;

  IF NOT COALESCE(v_ready, false) THEN
    RETURN NULL;
  END IF;

  v_received_day := (v_received_at AT TIME ZONE v_timezone)::date;
  v_reversal_day := (NEW.reversed_at AT TIME ZONE v_timezone)::date;

  IF v_received_day = v_reversal_day THEN
    UPDATE app.dashboard_cash_daily AS daily
    SET net_count = daily.net_count - 1,
        net_amount_minor = daily.net_amount_minor - v_amount,
        reversed_count = daily.reversed_count + 1,
        reversed_amount_minor = daily.reversed_amount_minor + v_amount
    WHERE daily.organization_id = NEW.organization_id
      AND daily.site_id = v_site_id
      AND daily.event_day = v_received_day
      AND daily.collector_auth_user_id = v_collector_auth_user_id
      AND daily.net_count >= 1
      AND daily.net_amount_minor >= v_amount;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'dashboard cash projection is inconsistent'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    UPDATE app.dashboard_cash_daily AS daily
    SET net_count = daily.net_count - 1,
        net_amount_minor = daily.net_amount_minor - v_amount,
        cancelled_later_count = daily.cancelled_later_count + 1,
        cancelled_later_amount_minor = daily.cancelled_later_amount_minor + v_amount
    WHERE daily.organization_id = NEW.organization_id
      AND daily.site_id = v_site_id
      AND daily.event_day = v_received_day
      AND daily.collector_auth_user_id = v_collector_auth_user_id
      AND daily.net_count >= 1
      AND daily.net_amount_minor >= v_amount;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'dashboard cash projection is inconsistent'
        USING ERRCODE = '23514';
    END IF;

    INSERT INTO app.dashboard_cash_daily AS daily (
      organization_id,
      site_id,
      event_day,
      collector_auth_user_id,
      net_count,
      net_amount_minor,
      reversed_count,
      reversed_amount_minor,
      prior_reversed_amount_minor
    ) VALUES (
      NEW.organization_id,
      v_site_id,
      v_reversal_day,
      v_collector_auth_user_id,
      0,
      0,
      1,
      v_amount,
      v_amount
    )
    ON CONFLICT (organization_id, site_id, event_day, collector_auth_user_id)
    DO UPDATE SET
      reversed_count = daily.reversed_count + 1,
      reversed_amount_minor = daily.reversed_amount_minor + EXCLUDED.reversed_amount_minor,
      prior_reversed_amount_minor = daily.prior_reversed_amount_minor + EXCLUDED.prior_reversed_amount_minor;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.dashboard_cash_apply_reversal()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE OR REPLACE FUNCTION private.rebuild_dashboard_cash_site(
  p_organization_id uuid,
  p_site_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_timezone text;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'gymtrack:dashboard_cash:' || p_organization_id::text || ':' || p_site_id::text,
      0
    )
  );

  SELECT site.timezone
  INTO v_timezone
  FROM app.sites site
  WHERE site.organization_id = p_organization_id
    AND site.id = p_site_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'site not found'
      USING ERRCODE = '23503';
  END IF;

  DELETE FROM app.dashboard_cash_daily daily
  WHERE daily.organization_id = p_organization_id
    AND daily.site_id = p_site_id;

  DELETE FROM app.dashboard_cash_collectors collector
  WHERE collector.organization_id = p_organization_id
    AND collector.site_id = p_site_id;

  INSERT INTO app.dashboard_cash_collectors (
    organization_id,
    site_id,
    collector_auth_user_id
  )
  SELECT DISTINCT
    payment.organization_id,
    payment.collected_site_id,
    payment.recorded_by_auth_user_id
  FROM app.payments payment
  WHERE payment.organization_id = p_organization_id
    AND payment.collected_site_id = p_site_id;

  WITH event_days AS (
    SELECT
      payment.organization_id,
      payment.collected_site_id AS site_id,
      (payment.received_at AT TIME ZONE v_timezone)::date AS event_day,
      payment.recorded_by_auth_user_id AS collector_auth_user_id
    FROM app.payments payment
    WHERE payment.organization_id = p_organization_id
      AND payment.collected_site_id = p_site_id
    UNION
    SELECT
      payment.organization_id,
      payment.collected_site_id,
      (reversal.reversed_at AT TIME ZONE v_timezone)::date,
      payment.recorded_by_auth_user_id
    FROM app.payment_reversals reversal
    JOIN app.payments payment
      ON payment.organization_id = reversal.organization_id
     AND payment.id = reversal.payment_id
    WHERE payment.organization_id = p_organization_id
      AND payment.collected_site_id = p_site_id
  ),
  received_events AS (
    SELECT
      payment.organization_id,
      payment.collected_site_id AS site_id,
      (payment.received_at AT TIME ZONE v_timezone)::date AS event_day,
      payment.recorded_by_auth_user_id AS collector_auth_user_id,
      payment.amount_minor,
      reversal.payment_id IS NOT NULL AS cancelled,
      (reversal.reversed_at AT TIME ZONE v_timezone)::date
        <> (payment.received_at AT TIME ZONE v_timezone)::date AS cancelled_later
    FROM app.payments payment
    LEFT JOIN app.payment_reversals reversal
      ON reversal.organization_id = payment.organization_id
     AND reversal.payment_id = payment.id
    WHERE payment.organization_id = p_organization_id
      AND payment.collected_site_id = p_site_id
  ),
  net_events AS (
    SELECT
      received.organization_id,
      received.site_id,
      received.event_day,
      received.collector_auth_user_id,
      pg_catalog.count(*) FILTER (WHERE NOT received.cancelled)::bigint AS net_count,
      pg_catalog.sum(received.amount_minor) FILTER (WHERE NOT received.cancelled)::numeric(30,0) AS net_amount_minor,
      pg_catalog.count(*) FILTER (WHERE received.cancelled_later)::bigint AS cancelled_later_count,
      pg_catalog.sum(received.amount_minor) FILTER (WHERE received.cancelled_later)::numeric(30,0) AS cancelled_later_amount_minor
    FROM received_events received
    GROUP BY
      received.organization_id,
      received.site_id,
      received.event_day,
      received.collector_auth_user_id
  ),
  reversal_events AS (
    SELECT
      payment.organization_id,
      payment.collected_site_id AS site_id,
      (reversal.reversed_at AT TIME ZONE v_timezone)::date AS event_day,
      payment.recorded_by_auth_user_id AS collector_auth_user_id,
      pg_catalog.count(*)::bigint AS reversed_count,
      pg_catalog.sum(payment.amount_minor)::numeric(30,0) AS reversed_amount_minor,
      pg_catalog.sum(payment.amount_minor) FILTER (
        WHERE (reversal.reversed_at AT TIME ZONE v_timezone)::date
          <> (payment.received_at AT TIME ZONE v_timezone)::date
      )::numeric(30,0) AS prior_reversed_amount_minor
    FROM app.payment_reversals reversal
    JOIN app.payments payment
      ON payment.organization_id = reversal.organization_id
     AND payment.id = reversal.payment_id
    WHERE payment.organization_id = p_organization_id
      AND payment.collected_site_id = p_site_id
    GROUP BY
      payment.organization_id,
      payment.collected_site_id,
      (reversal.reversed_at AT TIME ZONE v_timezone)::date,
      payment.recorded_by_auth_user_id
  )
  INSERT INTO app.dashboard_cash_daily (
    organization_id,
    site_id,
    event_day,
    collector_auth_user_id,
    net_count,
    net_amount_minor,
    reversed_count,
    reversed_amount_minor,
    cancelled_later_count,
    cancelled_later_amount_minor,
    prior_reversed_amount_minor
  )
  SELECT
    days.organization_id,
    days.site_id,
    days.event_day,
    days.collector_auth_user_id,
    COALESCE(net.net_count, 0)::bigint,
    COALESCE(net.net_amount_minor, 0)::numeric(30,0),
    COALESCE(reversed.reversed_count, 0)::bigint,
    COALESCE(reversed.reversed_amount_minor, 0)::numeric(30,0),
    COALESCE(net.cancelled_later_count, 0)::bigint,
    COALESCE(net.cancelled_later_amount_minor, 0)::numeric(30,0),
    COALESCE(reversed.prior_reversed_amount_minor, 0)::numeric(30,0)
  FROM event_days days
  LEFT JOIN net_events net
    ON net.organization_id = days.organization_id
   AND net.site_id = days.site_id
   AND net.event_day = days.event_day
   AND net.collector_auth_user_id = days.collector_auth_user_id
  LEFT JOIN reversal_events reversed
    ON reversed.organization_id = days.organization_id
   AND reversed.site_id = days.site_id
   AND reversed.event_day = days.event_day
   AND reversed.collector_auth_user_id = days.collector_auth_user_id;

  INSERT INTO app.dashboard_cash_site_state (
    organization_id,
    site_id,
    ready,
    rebuilt_at
  ) VALUES (
    p_organization_id,
    p_site_id,
    true,
    pg_catalog.now()
  )
  ON CONFLICT (organization_id, site_id)
  DO UPDATE SET
    ready = true,
    rebuilt_at = pg_catalog.now();
END;
$$;

REVOKE ALL ON FUNCTION private.rebuild_dashboard_cash_site(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

DO $$
DECLARE
  v_expected bigint;
  v_updated bigint;
BEGIN
  WITH cancellations AS (
    SELECT
      payment.organization_id,
      payment.collected_site_id AS site_id,
      payment.recorded_by_auth_user_id AS collector_auth_user_id,
      payment.amount_minor,
      (payment.received_at AT TIME ZONE site.timezone)::date AS received_day,
      (reversal.reversed_at AT TIME ZONE site.timezone)::date AS reversal_day
    FROM app.payment_reversals reversal
    JOIN app.payments payment
      ON payment.organization_id = reversal.organization_id
     AND payment.id = reversal.payment_id
    JOIN app.sites site
      ON site.organization_id = payment.organization_id
     AND site.id = payment.collected_site_id
    JOIN app.dashboard_cash_site_state state
      ON state.organization_id = site.organization_id
     AND state.site_id = site.id
     AND state.ready
  ),
  changed AS (
    SELECT
      cancellation.organization_id,
      cancellation.site_id,
      day.event_day,
      cancellation.collector_auth_user_id,
      pg_catalog.count(*) FILTER (WHERE day.received)::bigint AS later_count,
      COALESCE(pg_catalog.sum(cancellation.amount_minor) FILTER (WHERE day.received), 0)::numeric(30,0) AS later_amount,
      COALESCE(pg_catalog.sum(cancellation.amount_minor) FILTER (WHERE NOT day.received), 0)::numeric(30,0) AS prior_amount
    FROM cancellations cancellation
    CROSS JOIN LATERAL (
      VALUES (cancellation.received_day, true), (cancellation.reversal_day, false)
    ) AS day(event_day, received)
    WHERE cancellation.received_day <> cancellation.reversal_day
    GROUP BY
      cancellation.organization_id,
      cancellation.site_id,
      day.event_day,
      cancellation.collector_auth_user_id
  ),
  updated AS (
    UPDATE app.dashboard_cash_daily daily
    SET cancelled_later_count = changed.later_count,
        cancelled_later_amount_minor = changed.later_amount,
        prior_reversed_amount_minor = changed.prior_amount
    FROM changed
    WHERE daily.organization_id = changed.organization_id
      AND daily.site_id = changed.site_id
      AND daily.event_day = changed.event_day
      AND daily.collector_auth_user_id = changed.collector_auth_user_id
    RETURNING 1
  )
  SELECT
    (SELECT pg_catalog.count(*) FROM changed),
    (SELECT pg_catalog.count(*) FROM updated)
  INTO v_expected, v_updated;

  IF v_updated <> v_expected THEN
    RAISE EXCEPTION 'dashboard cash projection is inconsistent'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

COMMIT;
