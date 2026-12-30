BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.staff_role_permissions, app.payments, app.payment_lines IN ACCESS EXCLUSIVE MODE;

ALTER TABLE app.staff_role_permissions
  DROP CONSTRAINT staff_role_permissions_key_check;
ALTER TABLE app.staff_role_permissions
  ADD CONSTRAINT staff_role_permissions_key_check CHECK (permission_key IN (
    'members.read', 'members.create', 'members.update', 'members.move', 'members.archive',
    'plans.read',
    'memberships.read', 'memberships.create', 'memberships.update',
    'periods.read', 'periods.generate',
    'payments.read', 'payments.collect', 'payments.price.change', 'payments.summary.read',
    'closures.manage'
  ));

ALTER TABLE app.payment_lines
  DROP CONSTRAINT payment_lines_kind_check;
ALTER TABLE app.payment_lines
  ADD CONSTRAINT payment_lines_kind_check
  CHECK (kind IN ('membership', 'discount', 'supplement', 'insurance', 'fee'));

ALTER TABLE app.payments
  ADD COLUMN original_price_minor bigint,
  ADD COLUMN changed_price_minor bigint,
  ADD COLUMN price_change_reason text,
  ADD CONSTRAINT payments_price_change_check CHECK (
    num_nonnulls(original_price_minor, changed_price_minor, price_change_reason) = 0
    OR (
      num_nonnulls(original_price_minor, changed_price_minor, price_change_reason, membership_period_id) = 4
      AND original_price_minor > 0
      AND changed_price_minor > 0
      AND changed_price_minor <> original_price_minor
      AND btrim(price_change_reason) <> ''
      AND char_length(price_change_reason) <= 500
    )
  );

CREATE OR REPLACE FUNCTION private.check_payment_lines()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  target_payment_id uuid;
  payment app.payments%ROWTYPE;
  found_lines integer;
  first_position smallint;
  last_position smallint;
  total_minor numeric;
  membership_minor numeric;
  change_minor numeric;
BEGIN
  IF TG_TABLE_NAME = 'payments' THEN
    target_payment_id := NEW.id;
  ELSE
    target_payment_id := NEW.payment_id;
  END IF;

  SELECT * INTO payment
  FROM app.payments p
  WHERE p.organization_id = NEW.organization_id
    AND p.id = target_payment_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF TG_TABLE_NAME = 'payments'
    AND payment.membership_period_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM app.payment_lines l
      WHERE l.organization_id = payment.organization_id
        AND l.payment_id = payment.id
    )
  THEN
    INSERT INTO app.payment_lines (
      organization_id, payment_id, position, kind, label, amount_minor, membership_period_id
    )
    SELECT payment.organization_id, payment.id, 1, 'membership',
      COALESCE(NULLIF(btrim(plan.name), ''), 'Abonnement'),
      payment.amount_minor, payment.membership_period_id
    FROM app.membership_periods period
    LEFT JOIN app.memberships membership
      ON membership.organization_id = period.organization_id
     AND membership.id = period.membership_id
    LEFT JOIN app.membership_plans plan
      ON plan.organization_id = membership.organization_id
     AND plan.id = membership.membership_plan_id
    WHERE period.organization_id = payment.organization_id
      AND period.id = payment.membership_period_id;
    RETURN NULL;
  END IF;

  SELECT count(*)::integer, min(l.position), max(l.position), sum(l.amount_minor),
    sum(l.amount_minor) FILTER (WHERE l.kind = 'membership'),
    COALESCE(sum(l.amount_minor) FILTER (WHERE l.kind IN ('discount', 'supplement')), 0)
  INTO found_lines, first_position, last_position, total_minor, membership_minor, change_minor
  FROM app.payment_lines l
  WHERE l.organization_id = payment.organization_id
    AND l.payment_id = payment.id;

  IF found_lines <> payment.line_count
    OR first_position IS DISTINCT FROM 1
    OR last_position IS DISTINCT FROM payment.line_count
    OR total_minor IS DISTINCT FROM payment.amount_minor::numeric
    OR (membership_minor IS NULL) <> (payment.membership_period_id IS NULL)
  THEN
    RAISE EXCEPTION 'payment lines must equal the payment'
      USING ERRCODE = '23514';
  END IF;

  IF payment.original_price_minor IS NOT NULL AND (
    membership_minor IS DISTINCT FROM payment.original_price_minor::numeric
    OR change_minor <> payment.changed_price_minor::numeric - payment.original_price_minor::numeric
  ) THEN
    RAISE EXCEPTION 'payment lines must show the price change'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM app.period_settlements settlement
    JOIN app.membership_periods period
      ON period.organization_id = settlement.organization_id
     AND period.id = settlement.membership_period_id
    WHERE settlement.organization_id = payment.organization_id
      AND settlement.payment_id = payment.id
      AND period.price_minor <> membership_minor
  ) THEN
    RAISE EXCEPTION 'membership line must equal period price'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION private.check_payment_lines()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.record_changed_price_payment(
  p_organization_id uuid,
  p_payment_id uuid,
  p_period_id uuid,
  p_site_id uuid,
  p_original_minor bigint,
  p_changed_minor bigint,
  p_reason text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  reason text := btrim(COALESCE(p_reason, ''));
  period_price bigint;
  plan_name text;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN 'denied';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  PERFORM 1 FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.auth_user_id = actor
    AND m.revoked_at IS NULL
    AND (
      m.role = 'owner'
      OR EXISTS (
        SELECT 1 FROM app.staff_role_permissions granted
        WHERE granted.staff_role_id = m.custom_role_id
          AND granted.permission_key = 'payments.price.change'
      )
    )
  FOR SHARE;
  IF NOT FOUND
    OR NOT private.can_insert_payment(p_organization_id, p_period_id, p_site_id, actor, now(), NULL)
  THEN
    RETURN 'denied';
  END IF;

  SELECT period.price_minor, COALESCE(NULLIF(btrim(plan.name), ''), 'Abonnement')
  INTO period_price, plan_name
  FROM app.membership_periods period
  LEFT JOIN app.memberships membership
    ON membership.organization_id = period.organization_id
   AND membership.id = period.membership_id
  LEFT JOIN app.membership_plans plan
    ON plan.organization_id = membership.organization_id
   AND plan.id = membership.membership_plan_id
  WHERE period.organization_id = p_organization_id
    AND period.id = p_period_id;

  IF p_payment_id IS NULL
    OR period_price IS DISTINCT FROM p_original_minor
    OR p_changed_minor IS NULL
    OR p_changed_minor <= 0
    OR p_changed_minor = period_price
    OR reason = ''
    OR char_length(reason) > 500
  THEN
    RETURN 'conflict';
  END IF;

  INSERT INTO app.payments (
    id, organization_id, membership_period_id, line_count, amount_minor, received_at,
    recorded_by_auth_user_id, collected_site_id, original_price_minor, changed_price_minor, price_change_reason
  ) VALUES (
    p_payment_id, p_organization_id, p_period_id, 2, p_changed_minor, now(),
    actor, p_site_id, period_price, p_changed_minor, reason
  );

  INSERT INTO app.payment_lines (
    organization_id, payment_id, position, kind, label, amount_minor, membership_period_id
  ) VALUES
    (p_organization_id, p_payment_id, 1, 'membership', plan_name, period_price, p_period_id),
    (p_organization_id, p_payment_id, 2,
      CASE WHEN p_changed_minor < period_price THEN 'discount' ELSE 'supplement' END,
      CASE WHEN p_changed_minor < period_price THEN 'Réduction' ELSE 'Supplément' END,
      p_changed_minor - period_price, NULL);

  RETURN 'recorded';
END
$$;

REVOKE ALL ON FUNCTION private.record_changed_price_payment(uuid, uuid, uuid, uuid, bigint, bigint, text)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.record_changed_price_payment(uuid, uuid, uuid, uuid, bigint, bigint, text)
  TO gymtrack_runtime;

COMMIT;
