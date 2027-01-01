BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- Acquire the shared organization lock before the existing projection obtains
-- its site lock. Direct runtime writes and application commands use one order.
CREATE FUNCTION private.lock_cash_session_organization()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.organization_id::text,230026));
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.lock_cash_session_organization()
FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
CREATE TRIGGER aa_cash_session_payment_lock BEFORE INSERT ON app.payments
FOR EACH ROW EXECUTE FUNCTION private.lock_cash_session_organization();
CREATE TRIGGER aa_cash_session_reversal_lock BEFORE INSERT ON app.payment_reversals
FOR EACH ROW EXECUTE FUNCTION private.lock_cash_session_organization();

CREATE OR REPLACE FUNCTION private.record_payment_return(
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
  due bigint;
  member_id uuid;
  agreement_id uuid;
  code integer;
  authorized jsonb;
  result_state text:='returned';
  authorization_id uuid;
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

  SELECT cash.due_minor INTO due
  FROM private.payment_cash_position(p_organization_id, p_payment_id) AS cash;
  IF due <= 0
    OR p_amount_minor IS DISTINCT FROM due
    OR p_source IS NULL
    OR p_source NOT IN ('drawer', 'other')
  THEN
    RETURN jsonb_build_object('state', 'conflict');
  END IF;

  IF p_source='drawer' THEN
    IF EXISTS(SELECT 1 FROM app.cash_return_authorizations a WHERE a.organization_id=p_organization_id AND a.payment_id=p_payment_id AND a.state='pending') THEN RETURN jsonb_build_object('state','conflict'); END IF;
    authorization_id:=gen_random_uuid();
    authorized:=private.authorize_cash_drawer_return(p_organization_id,p_payment_id,p_staff_membership_id,payment.collected_site_id,p_amount_minor,authorization_id);
    IF authorized->>'state' NOT IN ('pending','confirmed') THEN RETURN jsonb_build_object('state','conflict'); END IF;
    IF person=actor THEN
      authorized:=private.confirm_cash_drawer_return(p_organization_id,authorization_id,0);
      IF authorized->>'state'<>'confirmed' THEN RETURN jsonb_build_object('state','conflict'); END IF;
    ELSE
      result_state:='authorized';
    END IF;
  ELSE
    IF person<>actor THEN RETURN jsonb_build_object('state','denied'); END IF;
    INSERT INTO app.cash_movements (
      organization_id, site_id, payment_id, kind, amount_minor,
      person_auth_user_id, source, recorded_by_auth_user_id, occurred_at
    ) VALUES (
      p_organization_id, payment.collected_site_id, p_payment_id, 'returned', -p_amount_minor,
      person, p_source, actor, now()
    );
  END IF;

  SELECT c.id, c.member_code, p.membership_id
  INTO member_id, code, agreement_id
  FROM app.customers c
  LEFT JOIN app.membership_periods p
    ON p.organization_id = c.organization_id
   AND p.id = payment.membership_period_id
  WHERE c.organization_id = p_organization_id
    AND c.id = COALESCE(p.customer_id, payment.customer_id);

  RETURN jsonb_build_object(
    'state', result_state,
    'siteId', payment.collected_site_id,
    'memberId', member_id,
    'memberCode', code::text,
    'membershipId', agreement_id
  );
END
$$;

COMMIT;
