BEGIN;

-- Preserve the agreement currency as well as its price and interval. Legacy
-- rows are initialized from their plan; no historical currency is inferred.
ALTER TABLE app.memberships ADD COLUMN currency text;
UPDATE app.memberships m SET currency = p.currency
FROM app.membership_plans p
WHERE p.organization_id = m.organization_id AND p.id = m.membership_plan_id;
ALTER TABLE app.memberships ALTER COLUMN currency SET NOT NULL;
ALTER TABLE app.memberships ADD CONSTRAINT memberships_currency_check
  CHECK (currency ~ '^[A-Z]{3}$');

CREATE OR REPLACE FUNCTION private.sync_membership_payment_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  has_period boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT EXISTS (SELECT 1 FROM app.membership_periods p
      WHERE p.organization_id = OLD.organization_id AND p.membership_id = OLD.id)
      INTO has_period;
    IF has_period AND (
      NEW.membership_plan_id IS DISTINCT FROM OLD.membership_plan_id
      OR NEW.start_date IS DISTINCT FROM OLD.start_date
      OR NEW.end_date IS DISTINCT FROM OLD.end_date
      OR NEW.price_minor IS DISTINCT FROM OLD.price_minor
      OR NEW.interval_months IS DISTINCT FROM OLD.interval_months
      OR NEW.calendar_rule_id IS DISTINCT FROM OLD.calendar_rule_id
      OR NEW.currency IS DISTINCT FROM OLD.currency
    ) THEN
      RAISE EXCEPTION 'agreement has immutable coverage' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.membership_plan_id IS DISTINCT FROM OLD.membership_plan_id THEN
    SELECT round(p.price * 100)::bigint, p.duration_months, p.calendar_rule_id, p.currency
      INTO NEW.price_minor, NEW.interval_months, NEW.calendar_rule_id, NEW.currency
    FROM app.membership_plans p
    WHERE p.organization_id = NEW.organization_id AND p.id = NEW.membership_plan_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'plan unavailable' USING ERRCODE = '23503';
    END IF;
  ELSIF TG_OP = 'UPDATE' AND (
    NEW.price_minor IS DISTINCT FROM OLD.price_minor
    OR NEW.interval_months IS DISTINCT FROM OLD.interval_months
    OR NEW.calendar_rule_id IS DISTINCT FROM OLD.calendar_rule_id
    OR NEW.currency IS DISTINCT FROM OLD.currency
  ) THEN
    RAISE EXCEPTION 'agreement snapshot is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.sync_membership_payment_snapshot()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
DROP TRIGGER memberships_payment_snapshot_trigger ON app.memberships;
CREATE TRIGGER memberships_payment_snapshot_trigger
BEFORE INSERT OR UPDATE OF membership_plan_id, start_date, end_date,
  price_minor, interval_months, calendar_rule_id, currency
ON app.memberships FOR EACH ROW EXECUTE FUNCTION private.sync_membership_payment_snapshot();

-- The runtime has no period UPDATE/DELETE grant. This trigger also protects
-- historical coverage from maintenance writes after any receipt, even reversed.
CREATE FUNCTION private.validate_membership_period()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  agreement app.memberships%ROWTYPE;
  month_offset integer;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    IF EXISTS (SELECT 1 FROM app.payments p
      WHERE p.organization_id = OLD.organization_id AND p.membership_period_id = OLD.id) THEN
      RAISE EXCEPTION 'receipt coverage is immutable' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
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
CREATE TRIGGER membership_periods_validate_trigger
BEFORE INSERT OR UPDATE OR DELETE ON app.membership_periods
FOR EACH ROW EXECUTE FUNCTION private.validate_membership_period();

COMMIT;
