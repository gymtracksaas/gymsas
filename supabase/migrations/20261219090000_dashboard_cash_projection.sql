BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.dashboard_cash_collectors (
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  collector_auth_user_id uuid NOT NULL,
  CONSTRAINT dashboard_cash_collectors_pkey
    PRIMARY KEY (organization_id, site_id, collector_auth_user_id),
  CONSTRAINT dashboard_cash_collectors_site_fkey
    FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites (organization_id, id)
    ON DELETE CASCADE
);

CREATE TABLE app.dashboard_cash_daily (
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  event_day date NOT NULL,
  collector_auth_user_id uuid NOT NULL,
  net_count bigint NOT NULL DEFAULT 0,
  net_amount_minor numeric(30,0) NOT NULL DEFAULT 0,
  reversed_count bigint NOT NULL DEFAULT 0,
  reversed_amount_minor numeric(30,0) NOT NULL DEFAULT 0,
  CONSTRAINT dashboard_cash_daily_pkey
    PRIMARY KEY (organization_id, site_id, event_day, collector_auth_user_id),
  CONSTRAINT dashboard_cash_daily_counts_check
    CHECK (net_count >= 0 AND reversed_count >= 0),
  CONSTRAINT dashboard_cash_daily_amounts_check
    CHECK (net_amount_minor >= 0 AND reversed_amount_minor >= 0),
  CONSTRAINT dashboard_cash_daily_collector_fkey
    FOREIGN KEY (organization_id, site_id, collector_auth_user_id)
    REFERENCES app.dashboard_cash_collectors (
      organization_id,
      site_id,
      collector_auth_user_id
    )
    ON DELETE CASCADE
);

CREATE TABLE app.dashboard_cash_site_state (
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  ready boolean NOT NULL,
  rebuilt_at timestamptz NOT NULL,
  CONSTRAINT dashboard_cash_site_state_pkey
    PRIMARY KEY (organization_id, site_id),
  CONSTRAINT dashboard_cash_site_state_site_fkey
    FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites (organization_id, id)
    ON DELETE CASCADE
);

INSERT INTO app.dashboard_cash_site_state (
  organization_id,
  site_id,
  ready,
  rebuilt_at
)
SELECT site.organization_id, site.id, false, pg_catalog.now()
FROM app.sites site
ON CONFLICT (organization_id, site_id) DO NOTHING;

CREATE FUNCTION private.dashboard_cash_apply_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_ready boolean;
  v_timezone text;
  v_event_day date;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'gymtrack:dashboard_cash:' || NEW.organization_id::text || ':' || NEW.collected_site_id::text,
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
    AND state.site_id = NEW.collected_site_id;

  IF NOT COALESCE(v_ready, false) THEN
    RETURN NULL;
  END IF;

  v_event_day := (NEW.received_at AT TIME ZONE v_timezone)::date;

  INSERT INTO app.dashboard_cash_collectors (
    organization_id,
    site_id,
    collector_auth_user_id
  ) VALUES (
    NEW.organization_id,
    NEW.collected_site_id,
    NEW.recorded_by_auth_user_id
  )
  ON CONFLICT (organization_id, site_id, collector_auth_user_id) DO NOTHING;

  INSERT INTO app.dashboard_cash_daily AS daily (
    organization_id,
    site_id,
    event_day,
    collector_auth_user_id,
    net_count,
    net_amount_minor,
    reversed_count,
    reversed_amount_minor
  ) VALUES (
    NEW.organization_id,
    NEW.collected_site_id,
    v_event_day,
    NEW.recorded_by_auth_user_id,
    1,
    NEW.amount_minor::numeric(30,0),
    0,
    0
  )
  ON CONFLICT (organization_id, site_id, event_day, collector_auth_user_id)
  DO UPDATE SET
    net_count = daily.net_count + 1,
    net_amount_minor = daily.net_amount_minor + EXCLUDED.net_amount_minor;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.dashboard_cash_apply_payment()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.dashboard_cash_apply_reversal()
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
        net_amount_minor = daily.net_amount_minor - v_amount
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
      reversed_amount_minor
    ) VALUES (
      NEW.organization_id,
      v_site_id,
      v_reversal_day,
      v_collector_auth_user_id,
      0,
      0,
      1,
      v_amount
    )
    ON CONFLICT (organization_id, site_id, event_day, collector_auth_user_id)
    DO UPDATE SET
      reversed_count = daily.reversed_count + 1,
      reversed_amount_minor = daily.reversed_amount_minor + EXCLUDED.reversed_amount_minor;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.dashboard_cash_apply_reversal()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.dashboard_cash_initialize_site()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      'gymtrack:dashboard_cash:' || NEW.organization_id::text || ':' || NEW.id::text,
      0
    )
  );

  INSERT INTO app.dashboard_cash_site_state (
    organization_id,
    site_id,
    ready,
    rebuilt_at
  ) VALUES (
    NEW.organization_id,
    NEW.id,
    true,
    pg_catalog.now()
  )
  ON CONFLICT (organization_id, site_id)
  DO UPDATE SET
    ready = true,
    rebuilt_at = pg_catalog.now();

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.dashboard_cash_initialize_site()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.dashboard_cash_rebuild_site_timezone()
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

  PERFORM private.rebuild_dashboard_cash_site(NEW.organization_id, NEW.id);

  IF NOT COALESCE(v_was_ready, false) THEN
    UPDATE app.dashboard_cash_site_state state
    SET ready = false
    WHERE state.organization_id = NEW.organization_id
      AND state.site_id = NEW.id;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.dashboard_cash_rebuild_site_timezone()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.rebuild_dashboard_cash_site(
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
  net_events AS (
    SELECT
      payment.organization_id,
      payment.collected_site_id AS site_id,
      (payment.received_at AT TIME ZONE v_timezone)::date AS event_day,
      payment.recorded_by_auth_user_id AS collector_auth_user_id,
      pg_catalog.count(*)::bigint AS net_count,
      pg_catalog.sum(payment.amount_minor)::numeric(30,0) AS net_amount_minor
    FROM app.payments payment
    WHERE payment.organization_id = p_organization_id
      AND payment.collected_site_id = p_site_id
      AND NOT EXISTS (
        SELECT 1
        FROM app.payment_reversals reversal
        WHERE reversal.organization_id = payment.organization_id
          AND reversal.payment_id = payment.id
      )
    GROUP BY
      payment.organization_id,
      payment.collected_site_id,
      (payment.received_at AT TIME ZONE v_timezone)::date,
      payment.recorded_by_auth_user_id
  ),
  reversal_events AS (
    SELECT
      payment.organization_id,
      payment.collected_site_id AS site_id,
      (reversal.reversed_at AT TIME ZONE v_timezone)::date AS event_day,
      payment.recorded_by_auth_user_id AS collector_auth_user_id,
      pg_catalog.count(*)::bigint AS reversed_count,
      pg_catalog.sum(payment.amount_minor)::numeric(30,0) AS reversed_amount_minor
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
    reversed_amount_minor
  )
  SELECT
    days.organization_id,
    days.site_id,
    days.event_day,
    days.collector_auth_user_id,
    COALESCE(net.net_count, 0)::bigint,
    COALESCE(net.net_amount_minor, 0)::numeric(30,0),
    COALESCE(reversed.reversed_count, 0)::bigint,
    COALESCE(reversed.reversed_amount_minor, 0)::numeric(30,0)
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

CREATE TRIGGER payments_dashboard_cash_projection
AFTER INSERT ON app.payments
FOR EACH ROW
EXECUTE FUNCTION private.dashboard_cash_apply_payment();

CREATE TRIGGER payment_reversals_dashboard_cash_projection
AFTER INSERT ON app.payment_reversals
FOR EACH ROW
EXECUTE FUNCTION private.dashboard_cash_apply_reversal();

CREATE TRIGGER sites_dashboard_cash_initialize
AFTER INSERT ON app.sites
FOR EACH ROW
EXECUTE FUNCTION private.dashboard_cash_initialize_site();

CREATE TRIGGER sites_dashboard_cash_timezone_rebuild
AFTER UPDATE OF timezone ON app.sites
FOR EACH ROW
WHEN (OLD.timezone IS DISTINCT FROM NEW.timezone)
EXECUTE FUNCTION private.dashboard_cash_rebuild_site_timezone();

ALTER TABLE app.dashboard_cash_collectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.dashboard_cash_collectors FORCE ROW LEVEL SECURITY;
ALTER TABLE app.dashboard_cash_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.dashboard_cash_daily FORCE ROW LEVEL SECURITY;
ALTER TABLE app.dashboard_cash_site_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.dashboard_cash_site_state FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.dashboard_cash_collectors, app.dashboard_cash_daily, app.dashboard_cash_site_state
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

GRANT SELECT ON app.dashboard_cash_collectors, app.dashboard_cash_daily, app.dashboard_cash_site_state
  TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.dashboard_cash_collectors
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY credential_gate_business_access ON app.dashboard_cash_daily
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY credential_gate_business_access ON app.dashboard_cash_site_state
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY dashboard_cash_collectors_summary_select ON app.dashboard_cash_collectors
  FOR SELECT TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = dashboard_cash_collectors.organization_id
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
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

CREATE POLICY dashboard_cash_daily_summary_select ON app.dashboard_cash_daily
  FOR SELECT TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = dashboard_cash_daily.organization_id
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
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

CREATE POLICY dashboard_cash_site_state_summary_select ON app.dashboard_cash_site_state
  FOR SELECT TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = dashboard_cash_site_state.organization_id
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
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

COMMIT;
