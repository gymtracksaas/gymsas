BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.payments IN SHARE ROW EXCLUSIVE MODE;

ALTER TABLE app.payment_reversals
  ADD COLUMN cash_return_tracked boolean NOT NULL DEFAULT false;

CREATE TABLE app.cash_movements (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  kind text NOT NULL,
  amount_minor bigint NOT NULL,
  person_auth_user_id uuid NOT NULL,
  source text,
  recorded_by_auth_user_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT cash_movements_pkey PRIMARY KEY (id),
  CONSTRAINT cash_movements_payment_kind_key UNIQUE (organization_id, payment_id, kind),
  CONSTRAINT cash_movements_payment_fkey
    FOREIGN KEY (organization_id, payment_id)
    REFERENCES app.payments (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_movements_site_fkey
    FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT cash_movements_person_fkey
    FOREIGN KEY (person_auth_user_id) REFERENCES auth.users (id) ON DELETE RESTRICT,
  CONSTRAINT cash_movements_recorded_by_fkey
    FOREIGN KEY (recorded_by_auth_user_id) REFERENCES auth.users (id) ON DELETE RESTRICT,
  CONSTRAINT cash_movements_kind_check
    CHECK (kind IN ('received', 'returned')),
  CONSTRAINT cash_movements_amount_check
    CHECK (amount_minor <> 0 AND (kind = 'received') = (amount_minor > 0)),
  CONSTRAINT cash_movements_source_check
    CHECK ((kind = 'returned') = (source IS NOT NULL) AND source IN ('drawer', 'other'))
);

INSERT INTO app.cash_movements (
  organization_id, site_id, payment_id, kind, amount_minor,
  person_auth_user_id, recorded_by_auth_user_id, occurred_at, recorded_at
)
SELECT p.organization_id, p.collected_site_id, p.id, 'received', p.amount_minor,
  p.recorded_by_auth_user_id, p.recorded_by_auth_user_id, p.received_at, p.recorded_at
FROM app.payments p;

CREATE FUNCTION private.record_payment_cash_movement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  INSERT INTO app.cash_movements (
    organization_id, site_id, payment_id, kind, amount_minor,
    person_auth_user_id, recorded_by_auth_user_id, occurred_at, recorded_at
  ) VALUES (
    NEW.organization_id, NEW.collected_site_id, NEW.id, 'received', NEW.amount_minor,
    NEW.recorded_by_auth_user_id, NEW.recorded_by_auth_user_id, NEW.received_at, NEW.recorded_at
  );
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION private.record_payment_cash_movement()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER payments_cash_movement_trigger
AFTER INSERT ON app.payments
FOR EACH ROW EXECUTE FUNCTION private.record_payment_cash_movement();

CREATE TRIGGER cash_movements_append_only_trigger
BEFORE UPDATE OR DELETE ON app.cash_movements
FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();

ALTER TABLE app.cash_movements OWNER TO postgres;
ALTER TABLE app.cash_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.cash_movements FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.cash_movements
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT ON app.cash_movements TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.cash_movements
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY cash_movements_owner_select ON app.cash_movements
  FOR SELECT TO gymtrack_runtime
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[]));

CREATE OR REPLACE FUNCTION private.apply_payment_reversal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  settlement_id uuid;
  payment app.payments%ROWTYPE;
  period app.membership_periods%ROWTYPE;
BEGIN
  NEW.cash_return_tracked := true;

  SELECT s.id
  INTO settlement_id
  FROM app.period_settlements s
  WHERE s.organization_id = NEW.organization_id
    AND s.payment_id = NEW.payment_id
  FOR UPDATE;

  SELECT * INTO payment
  FROM app.payments p
  WHERE p.organization_id = NEW.organization_id
    AND p.id = NEW.payment_id;

  IF settlement_id IS NULL THEN
    IF payment.id IS NOT NULL AND payment.membership_period_id IS NULL THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'payment has no current settlement'
      USING ERRCODE = '23514';
  END IF;

  DELETE FROM app.period_settlements
  WHERE id = settlement_id;

  SELECT * INTO period
  FROM app.membership_periods p
  WHERE p.organization_id = NEW.organization_id
    AND p.id = payment.membership_period_id
  FOR UPDATE;

  IF period.origin <> 'collected' OR EXISTS (
    SELECT 1 FROM app.payments e
    WHERE e.organization_id = NEW.organization_id
      AND e.membership_period_id = period.id
      AND (e.recorded_at, e.id) < (payment.recorded_at, payment.id)
  ) THEN
    RETURN NEW;
  END IF;

  UPDATE app.membership_periods p
  SET status = 'cancelled',
      cancelled_at = NEW.reversed_at,
      cancelled_by_auth_user_id = NEW.reversed_by_auth_user_id,
      cancel_reason = NEW.reason
  WHERE p.organization_id = NEW.organization_id
    AND p.id = period.id;

  UPDATE app.memberships m
  SET status = 'cancelled', updated_at = NEW.reversed_at
  WHERE m.organization_id = NEW.organization_id
    AND m.id = period.membership_id
    AND m.created_at = period.created_at
    AND m.status <> 'cancelled'
    AND NOT EXISTS (
      SELECT 1 FROM app.membership_periods o
      WHERE o.organization_id = m.organization_id
        AND o.membership_id = m.id
        AND o.status <> 'cancelled'
    );

  RETURN NEW;
END
$$;

CREATE FUNCTION private.record_payment_return(
  p_organization_id uuid,
  p_payment_id uuid,
  p_amount_minor bigint,
  p_staff_membership_id uuid,
  p_source text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  organization_status text;
  payment app.payments%ROWTYPE;
  person uuid;
  held numeric;
  member_id uuid;
  agreement_id uuid;
  code integer;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  PERFORM 1 FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.auth_user_id = actor
    AND m.role = 'owner'
    AND m.revoked_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  SELECT o.status INTO organization_status
  FROM app.organizations o
  WHERE o.id = p_organization_id
  FOR SHARE;
  IF organization_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;

  SELECT * INTO payment
  FROM app.payments p
  WHERE p.organization_id = p_organization_id
    AND p.id = p_payment_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  SELECT m.auth_user_id INTO person
  FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.id = p_staff_membership_id
    AND m.revoked_at IS NULL
    AND (
      m.role = 'owner'
      OR EXISTS (
        SELECT 1 FROM app.site_assignments a
        WHERE a.organization_id = m.organization_id
          AND a.staff_membership_id = m.id
          AND a.site_id = payment.collected_site_id
          AND a.revoked_at IS NULL
      )
    )
  FOR SHARE;
  IF person IS NULL THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM app.payment_reversals r
    WHERE r.organization_id = p_organization_id
      AND r.payment_id = p_payment_id
  ) THEN
    RETURN jsonb_build_object('state', 'conflict');
  END IF;

  SELECT COALESCE(sum(c.amount_minor), 0) INTO held
  FROM app.cash_movements c
  WHERE c.organization_id = p_organization_id
    AND c.payment_id = p_payment_id;
  IF held <= 0
    OR p_amount_minor IS DISTINCT FROM held::bigint
    OR p_source IS NULL
    OR p_source NOT IN ('drawer', 'other')
  THEN
    RETURN jsonb_build_object('state', 'conflict');
  END IF;

  INSERT INTO app.cash_movements (
    organization_id, site_id, payment_id, kind, amount_minor,
    person_auth_user_id, source, recorded_by_auth_user_id, occurred_at
  ) VALUES (
    p_organization_id, payment.collected_site_id, p_payment_id, 'returned', -p_amount_minor,
    person, p_source, actor, now()
  );

  SELECT c.id, c.member_code, p.membership_id
  INTO member_id, code, agreement_id
  FROM app.customers c
  LEFT JOIN app.membership_periods p
    ON p.organization_id = c.organization_id
   AND p.id = payment.membership_period_id
  WHERE c.organization_id = p_organization_id
    AND c.id = COALESCE(p.customer_id, payment.customer_id);

  RETURN jsonb_build_object(
    'state', 'returned',
    'siteId', payment.collected_site_id,
    'memberId', member_id,
    'memberCode', code::text,
    'membershipId', agreement_id
  );
END
$$;

REVOKE ALL ON FUNCTION private.record_payment_return(uuid, uuid, bigint, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.record_payment_return(uuid, uuid, bigint, uuid, text)
  TO gymtrack_runtime;

COMMIT;
