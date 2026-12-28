BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.membership_periods, app.payments IN ACCESS EXCLUSIVE MODE;

ALTER TABLE app.membership_periods
  ADD COLUMN origin text NOT NULL DEFAULT 'unpaid',
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_by_auth_user_id uuid,
  ADD COLUMN cancel_reason text,
  ADD CONSTRAINT membership_periods_origin_check
    CHECK (origin IN ('collected', 'unpaid', 'free')),
  ADD CONSTRAINT membership_periods_cancelled_by_fkey
    FOREIGN KEY (cancelled_by_auth_user_id)
    REFERENCES auth.users (id) ON DELETE RESTRICT;

ALTER TABLE app.membership_periods DISABLE TRIGGER membership_periods_validate_trigger;

UPDATE app.membership_periods p
SET origin = CASE
  WHEN p.status = 'exempt' OR p.exempt_reason IS NOT NULL OR p.price_minor = 0 THEN 'free'
  WHEN (
    SELECT pay.recorded_at FROM app.payments pay
    WHERE pay.organization_id = p.organization_id AND pay.membership_period_id = p.id
    ORDER BY pay.recorded_at, pay.id
    LIMIT 1
  ) = p.created_at THEN 'collected'
  ELSE 'unpaid'
END;

ALTER TABLE app.membership_periods
  ADD CONSTRAINT membership_periods_cancel_check CHECK (
    (
      status = 'cancelled'
      AND (
        (
          cancelled_at IS NULL
          AND cancelled_by_auth_user_id IS NULL
          AND cancel_reason IS NULL
        )
        OR (
          cancelled_at IS NOT NULL
          AND cancelled_by_auth_user_id IS NOT NULL
          AND cancel_reason IS NOT NULL
          AND length(btrim(cancel_reason)) > 0
        )
      )
    )
    OR (
      status <> 'cancelled'
      AND cancelled_at IS NULL
      AND cancelled_by_auth_user_id IS NULL
      AND cancel_reason IS NULL
    )
  );

CREATE OR REPLACE FUNCTION private.validate_membership_period()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  agreement app.memberships%ROWTYPE;
  month_offset integer;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.origin := CASE
      WHEN NEW.status = 'exempt' OR NEW.exempt_reason IS NOT NULL OR NEW.price_minor = 0 THEN 'free'
      ELSE 'unpaid'
    END;
    NEW.cancelled_at := NULL;
    NEW.cancelled_by_auth_user_id := NULL;
    NEW.cancel_reason := NULL;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.site_id IS DISTINCT FROM OLD.site_id
      AND to_jsonb(NEW) - 'site_id' = to_jsonb(OLD) - 'site_id'
    THEN RETURN NEW; END IF;

    IF NEW.origin IS DISTINCT FROM OLD.origin
      AND OLD.origin = 'unpaid' AND NEW.origin = 'collected'
      AND to_jsonb(NEW) - 'origin' = to_jsonb(OLD) - 'origin'
      AND EXISTS (
        SELECT 1 FROM app.payments p
        WHERE p.organization_id = OLD.organization_id AND p.membership_period_id = OLD.id
          AND p.recorded_at = OLD.created_at
          AND NOT EXISTS (
            SELECT 1 FROM app.payments e
            WHERE e.organization_id = OLD.organization_id
              AND e.membership_period_id = OLD.id
              AND (e.recorded_at, e.id) < (p.recorded_at, p.id)
          )
      )
    THEN RETURN NEW; END IF;

    IF OLD.status = 'expected' AND NEW.status = 'cancelled'
      AND NEW.cancelled_at IS NOT NULL
      AND NEW.cancelled_by_auth_user_id IS NOT NULL
      AND NEW.cancel_reason IS NOT NULL AND length(btrim(NEW.cancel_reason)) > 0
      AND to_jsonb(NEW) - ARRAY['status', 'cancelled_at', 'cancelled_by_auth_user_id', 'cancel_reason']
        = to_jsonb(OLD) - ARRAY['status', 'cancelled_at', 'cancelled_by_auth_user_id', 'cancel_reason']
      AND NOT EXISTS (
        SELECT 1 FROM app.period_settlements s
        WHERE s.organization_id = OLD.organization_id AND s.membership_period_id = OLD.id
      )
    THEN RETURN NEW; END IF;

    RAISE EXCEPTION 'receipt coverage is immutable' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM app.payments p
      WHERE p.organization_id = OLD.organization_id AND p.membership_period_id = OLD.id) THEN
      RAISE EXCEPTION 'receipt coverage is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  SELECT * INTO agreement FROM app.memberships m
  WHERE m.organization_id = NEW.organization_id AND m.site_id = NEW.site_id
    AND m.customer_id = NEW.customer_id AND m.id = NEW.membership_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'agreement unavailable' USING ERRCODE = '23503'; END IF;
  month_offset := (extract(year FROM NEW.starts_on)::integer - extract(year FROM agreement.start_date)::integer) * 12
    + extract(month FROM NEW.starts_on)::integer - extract(month FROM agreement.start_date)::integer;
  IF month_offset < 0 OR month_offset % agreement.interval_months <> 0
    OR NEW.starts_on <> (agreement.start_date + make_interval(months => month_offset))::date
    OR NEW.ends_on_exclusive <> (agreement.start_date + make_interval(months => month_offset + agreement.interval_months))::date
    OR NEW.ends_on_exclusive > agreement.end_date + 1
    OR NEW.due_date <> NEW.starts_on
    OR NEW.price_minor <> agreement.price_minor
    OR agreement.currency <> 'MAD'
  THEN RAISE EXCEPTION 'coverage conflicts with agreement' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION private.validate_membership_period()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
ALTER TABLE app.membership_periods ENABLE TRIGGER membership_periods_validate_trigger;

CREATE FUNCTION private.sync_membership_period_origin()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE app.membership_periods p
  SET origin = 'collected'
  WHERE p.organization_id = NEW.organization_id
    AND p.id = NEW.membership_period_id
    AND p.origin = 'unpaid'
    AND p.created_at = NEW.recorded_at
    AND NOT EXISTS (
      SELECT 1 FROM app.payments e
      WHERE e.organization_id = NEW.organization_id
        AND e.membership_period_id = NEW.membership_period_id
        AND (e.recorded_at, e.id) < (NEW.recorded_at, NEW.id)
    );
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION private.sync_membership_period_origin()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
CREATE TRIGGER membership_periods_payment_origin_trigger
AFTER INSERT ON app.payments
FOR EACH ROW EXECUTE FUNCTION private.sync_membership_period_origin();

CREATE FUNCTION private.cancel_unpaid_membership(
  p_organization_id uuid, p_membership_id uuid, p_cancel_reason text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
  organization_status text;
  agreement app.memberships%ROWTYPE;
  expected_count integer;
  cancelled_count integer;
  cancelled_at_value timestamptz;
  reason text := btrim(coalesce(p_cancel_reason, ''));
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  SELECT * INTO staff FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id AND m.auth_user_id = actor
      AND m.revoked_at IS NULL
    FOR SHARE;
  IF NOT FOUND OR staff.role IS DISTINCT FROM 'owner' THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  SELECT o.status INTO organization_status FROM app.organizations o
    WHERE o.id = p_organization_id FOR SHARE;
  IF organization_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;

  IF p_membership_id IS NULL OR length(reason) = 0 THEN
    RETURN jsonb_build_object('state', 'conflict');
  END IF;

  SELECT * INTO agreement FROM app.memberships m
    WHERE m.organization_id = p_organization_id AND m.id = p_membership_id
    FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;

  PERFORM 1 FROM app.membership_periods p
    WHERE p.organization_id = p_organization_id AND p.membership_id = p_membership_id
    FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM app.period_settlements s
    JOIN app.membership_periods p
      ON p.organization_id = s.organization_id AND p.id = s.membership_period_id
    WHERE p.organization_id = p_organization_id AND p.membership_id = p_membership_id
  ) THEN RETURN jsonb_build_object('state', 'conflict'); END IF;

  SELECT count(*) FILTER (WHERE p.status = 'expected')
  INTO expected_count
  FROM app.membership_periods p
  WHERE p.organization_id = p_organization_id AND p.membership_id = p_membership_id;
  IF expected_count = 0 THEN RETURN jsonb_build_object('state', 'conflict'); END IF;

  cancelled_at_value := clock_timestamp();

  UPDATE app.membership_periods p
  SET status = 'cancelled',
      cancelled_at = cancelled_at_value,
      cancelled_by_auth_user_id = actor,
      cancel_reason = reason
  WHERE p.organization_id = p_organization_id
    AND p.membership_id = p_membership_id
    AND p.status = 'expected';
  GET DIAGNOSTICS cancelled_count = ROW_COUNT;

  UPDATE app.memberships m
  SET status = 'cancelled', updated_at = cancelled_at_value
  WHERE m.organization_id = p_organization_id AND m.id = p_membership_id;

  RETURN jsonb_build_object(
    'state', 'cancelled',
    'membershipId', p_membership_id,
    'cancelledPeriods', cancelled_count,
    'cancelledAt', cancelled_at_value
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION private.cancel_unpaid_membership(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.cancel_unpaid_membership(uuid, uuid, text)
  TO gymtrack_runtime;

COMMIT;
