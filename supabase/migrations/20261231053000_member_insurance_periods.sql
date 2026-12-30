BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.member_insurance_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  payment_position smallint NOT NULL,
  kind text NOT NULL,
  price_minor bigint NOT NULL,
  starts_on date NOT NULL,
  ends_on date,
  cancelled_at timestamptz,
  CONSTRAINT member_insurance_customer_fkey FOREIGN KEY (organization_id, customer_id)
    REFERENCES app.customers (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT member_insurance_line_fkey FOREIGN KEY (organization_id, payment_id, payment_position)
    REFERENCES app.payment_lines (organization_id, payment_id, position) ON DELETE RESTRICT,
  CONSTRAINT member_insurance_payment_key UNIQUE (organization_id, payment_id),
  CONSTRAINT member_insurance_terms_check CHECK (kind IN ('once', 'yearly', 'calendar') AND price_minor > 0
    AND ((kind = 'once' AND ends_on IS NULL) OR (kind <> 'once' AND ends_on IS NOT NULL AND ends_on >= starts_on))),
  CONSTRAINT member_insurance_no_overlap EXCLUDE USING gist (
    organization_id WITH =, customer_id WITH =, daterange(starts_on, ends_on, '[]') WITH &&
  ) WHERE (cancelled_at IS NULL)
);

CREATE INDEX member_insurance_history_idx ON app.member_insurance_periods (organization_id, customer_id, starts_on DESC, id DESC);

ALTER TABLE app.member_insurance_periods OWNER TO postgres;
ALTER TABLE app.member_insurance_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.member_insurance_periods FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.member_insurance_periods FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (id, organization_id, customer_id, payment_id, payment_position, kind, price_minor, starts_on, ends_on, cancelled_at)
  ON app.member_insurance_periods TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.member_insurance_periods
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY member_insurance_staff_select ON app.member_insurance_periods FOR SELECT TO gymtrack_runtime
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR EXISTS (SELECT 1 FROM app.customers AS customer
      WHERE customer.organization_id = member_insurance_periods.organization_id AND customer.id = member_insurance_periods.customer_id));

CREATE FUNCTION private.check_member_insurance_payment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM 1 FROM app.payments payment
    WHERE payment.organization_id = NEW.organization_id AND payment.id = NEW.payment_id FOR UPDATE;
  IF NEW.cancelled_at IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM app.payment_lines line
    JOIN app.payments payment ON payment.organization_id = line.organization_id AND payment.id = line.payment_id
    LEFT JOIN app.membership_periods period ON period.organization_id = payment.organization_id AND period.id = payment.membership_period_id
    WHERE line.organization_id = NEW.organization_id AND line.payment_id = NEW.payment_id AND line.position = NEW.payment_position
      AND line.kind = 'insurance' AND line.amount_minor = NEW.price_minor
      AND COALESCE(payment.customer_id, period.customer_id) = NEW.customer_id
      AND NOT EXISTS (SELECT 1 FROM app.payment_reversals reversal WHERE reversal.organization_id = payment.organization_id AND reversal.payment_id = payment.id)
  ) THEN
    RAISE EXCEPTION 'invalid paid insurance' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.check_member_insurance_payment() FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
CREATE TRIGGER check_member_insurance_payment BEFORE INSERT ON app.member_insurance_periods
  FOR EACH ROW EXECUTE FUNCTION private.check_member_insurance_payment();

CREATE FUNCTION private.cancel_member_insurance_payment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM 1 FROM app.payments payment
    WHERE payment.organization_id = NEW.organization_id AND payment.id = NEW.payment_id FOR UPDATE;
  UPDATE app.member_insurance_periods SET cancelled_at = NEW.reversed_at
  WHERE organization_id = NEW.organization_id AND payment_id = NEW.payment_id AND cancelled_at IS NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.cancel_member_insurance_payment() FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
CREATE TRIGGER payment_reversal_cancel_insurance AFTER INSERT ON app.payment_reversals
  FOR EACH ROW EXECUTE FUNCTION private.cancel_member_insurance_payment();

COMMIT;
