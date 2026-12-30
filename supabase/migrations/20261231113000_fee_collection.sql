BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.payments DROP CONSTRAINT payments_line_count_check,
  ADD CONSTRAINT payments_line_count_check CHECK (line_count BETWEEN 1 AND 23);
ALTER TABLE app.payment_lines DROP CONSTRAINT payment_lines_position_check,
  ADD CONSTRAINT payment_lines_position_check CHECK (position BETWEEN 1 AND 23);

CREATE TABLE app.member_fee_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  fee_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  payment_position smallint NOT NULL,
  name text NOT NULL,
  quantity integer NOT NULL,
  unit_minor bigint NOT NULL,
  amount_minor bigint NOT NULL,
  once_only boolean NOT NULL,
  source_period_id uuid,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  CONSTRAINT member_fee_customer_fkey FOREIGN KEY (organization_id, customer_id) REFERENCES app.customers (organization_id,id) ON DELETE RESTRICT,
  CONSTRAINT member_fee_catalog_fkey FOREIGN KEY (organization_id, fee_id) REFERENCES app.organization_fees (organization_id,id) ON DELETE RESTRICT,
  CONSTRAINT member_fee_line_fkey FOREIGN KEY (organization_id, payment_id, payment_position) REFERENCES app.payment_lines (organization_id,payment_id,position) ON DELETE RESTRICT,
  CONSTRAINT member_fee_source_fkey FOREIGN KEY (organization_id,source_period_id) REFERENCES app.membership_periods (organization_id,id) ON DELETE RESTRICT,
  CONSTRAINT member_fee_payment_key UNIQUE (organization_id,payment_id,fee_id),
  CONSTRAINT member_fee_line_key UNIQUE (organization_id,payment_id,payment_position),
  CONSTRAINT member_fee_terms_check CHECK (btrim(name) <> '' AND char_length(name) <= 100 AND quantity BETWEEN 1 AND 999
    AND (NOT once_only OR quantity = 1) AND unit_minor BETWEEN 1 AND 999999999999 AND amount_minor = unit_minor * quantity)
);
CREATE UNIQUE INDEX member_fee_once_key ON app.member_fee_payments (organization_id,customer_id,fee_id)
  WHERE once_only AND cancelled_at IS NULL;
CREATE INDEX member_fee_history_idx ON app.member_fee_payments (organization_id,customer_id,recorded_at DESC,id DESC);
CREATE INDEX member_fee_availability_idx ON app.member_fee_payments (organization_id,customer_id,fee_id,cancelled_at);
CREATE INDEX member_fee_source_idx ON app.member_fee_payments (organization_id,source_period_id) WHERE source_period_id IS NOT NULL;
CREATE INDEX member_fee_totals_idx ON app.member_fee_payments (organization_id,recorded_at,fee_id);

ALTER TABLE app.member_fee_payments OWNER TO postgres;
ALTER TABLE app.member_fee_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.member_fee_payments FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.member_fee_payments FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (id,organization_id,customer_id,fee_id,payment_id,payment_position,name,quantity,unit_minor,amount_minor,once_only,source_period_id,recorded_at,cancelled_at)
  ON app.member_fee_payments TO gymtrack_runtime;
CREATE POLICY credential_gate_business_access ON app.member_fee_payments AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY member_fee_select ON app.member_fee_payments FOR SELECT TO gymtrack_runtime
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR EXISTS (SELECT 1 FROM app.customers customer WHERE customer.organization_id = member_fee_payments.organization_id AND customer.id = member_fee_payments.customer_id)
    OR EXISTS (SELECT 1 FROM app.payments payment WHERE payment.organization_id = member_fee_payments.organization_id AND payment.id = member_fee_payments.payment_id));
ALTER POLICY member_insurance_staff_select ON app.member_insurance_periods
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR EXISTS (SELECT 1 FROM app.customers AS customer
      WHERE customer.organization_id = member_insurance_periods.organization_id AND customer.id = member_insurance_periods.customer_id)
    OR EXISTS (SELECT 1 FROM app.payments AS payment
      WHERE payment.organization_id = member_insurance_periods.organization_id AND payment.id = member_insurance_periods.payment_id));

CREATE FUNCTION private.check_member_fee_payment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.cancelled_at IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM app.payment_lines line JOIN app.payments payment
      ON payment.organization_id = line.organization_id AND payment.id = line.payment_id
    LEFT JOIN app.membership_periods period ON period.organization_id = payment.organization_id AND period.id = payment.membership_period_id
    WHERE line.organization_id = NEW.organization_id AND line.payment_id = NEW.payment_id AND line.position = NEW.payment_position
      AND line.kind = 'fee' AND line.label = NEW.name AND line.amount_minor = NEW.amount_minor
      AND COALESCE(payment.customer_id,period.customer_id) = NEW.customer_id
      AND NOT EXISTS (SELECT 1 FROM app.payment_reversals reversal WHERE reversal.organization_id = payment.organization_id AND reversal.payment_id = payment.id)
  ) THEN RAISE EXCEPTION 'invalid paid fee' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.check_member_fee_payment() FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
CREATE TRIGGER check_member_fee_payment BEFORE INSERT ON app.member_fee_payments FOR EACH ROW EXECUTE FUNCTION private.check_member_fee_payment();

CREATE FUNCTION private.cancel_member_fee_payment() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  UPDATE app.member_fee_payments SET cancelled_at = NEW.reversed_at
    WHERE organization_id = NEW.organization_id AND payment_id = NEW.payment_id AND cancelled_at IS NULL;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.cancel_member_fee_payment() FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
CREATE TRIGGER payment_reversal_cancel_fee AFTER INSERT ON app.payment_reversals FOR EACH ROW EXECUTE FUNCTION private.cancel_member_fee_payment();

CREATE FUNCTION private.fee_candidates(p_organization_id uuid,p_site_id uuid,p_member_id uuid,p_current_membership_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT jsonb_build_object('first', NOT (
    COALESCE(member.import_draft_id IS NOT NULL,false) OR EXISTS (
      SELECT 1 FROM app.memberships earlier WHERE earlier.organization_id = site.organization_id AND earlier.customer_id = member.id
        AND earlier.id IS DISTINCT FROM p_current_membership_id
    )), 'candidates', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id',fee.id,'name',fee.name,'priceMinor',fee.price_minor::text,
        'required',fee.required,'repeatable',fee.repeatable,
        'paid',EXISTS (SELECT 1 FROM app.member_fee_payments paid WHERE paid.organization_id = fee.organization_id
          AND paid.customer_id = member.id AND paid.fee_id = fee.id AND paid.cancelled_at IS NULL),
        'cancelled',EXISTS (SELECT 1 FROM app.member_fee_payments cancelled WHERE cancelled.organization_id = fee.organization_id
          AND cancelled.customer_id = member.id AND cancelled.fee_id = fee.id AND cancelled.cancelled_at IS NOT NULL))
        ORDER BY fee.id)
      FROM app.organization_fees fee WHERE fee.organization_id = site.organization_id AND fee.active
    ),'[]'::jsonb))
  FROM app.sites site
  LEFT JOIN app.customers member ON member.organization_id = site.organization_id AND member.site_id = site.id AND member.id = p_member_id
  WHERE site.organization_id = p_organization_id AND site.id = p_site_id AND (p_member_id IS NULL OR member.id IS NOT NULL)
    AND private.credential_gate_allows_business_access()
    AND EXISTS (SELECT 1 FROM app.staff_memberships staff WHERE staff.organization_id = site.organization_id
      AND staff.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid AND staff.revoked_at IS NULL
      AND (staff.role = 'owner' OR ((staff.role = 'manager' OR EXISTS (
        SELECT 1 FROM app.staff_role_permissions permission WHERE permission.staff_role_id = staff.custom_role_id
        AND permission.permission_key IN ('memberships.create','payments.collect'))
        AND (p_member_id IS NULL OR EXISTS (SELECT 1 FROM app.staff_role_permissions permission
          WHERE permission.staff_role_id = staff.custom_role_id AND permission.permission_key = 'members.read')))
        AND EXISTS (SELECT 1 FROM app.site_assignments assignment WHERE assignment.organization_id = staff.organization_id
          AND assignment.staff_membership_id = staff.id AND assignment.site_id = site.id AND assignment.revoked_at IS NULL))));
$$;
REVOKE ALL ON FUNCTION private.fee_candidates(uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.fee_candidates(uuid,uuid,uuid,uuid) TO gymtrack_runtime;

CREATE FUNCTION private.record_fee_collection(
  p_organization_id uuid, p_member_id uuid, p_site_id uuid, p_payment_id uuid,
  p_period_id uuid, p_pay_membership boolean, p_kind text, p_price_minor bigint,
  p_starts_on date, p_ends_on date, p_changed_minor bigint, p_reason text, p_fees jsonb, p_mode text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  policy app.organization_insurance_settings%ROWTYPE;
  period app.membership_periods%ROWTYPE;
  paid_on date;
  target_day date;
  previous_end date;
  expected_start date;
  expected_end date;
  membership_minor bigint := 0;
  change_minor bigint := 0;
  plan_name text;
  line_position smallint := 1;
  fee_row record;
  choices jsonb;
  fee_total bigint := 0;
  fee_count integer;
  choice jsonb;
  reason text := btrim(COALESCE(p_reason, ''));
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN 'denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));
  SELECT (now() AT TIME ZONE site.timezone)::date INTO paid_on
  FROM app.customers member
  JOIN app.sites site ON site.organization_id = member.organization_id AND site.id = member.site_id
  JOIN app.organizations organization ON organization.id = member.organization_id AND organization.status = 'active'
  WHERE member.organization_id = p_organization_id AND member.id = p_member_id AND member.site_id = p_site_id
    AND member.status = 'active' AND member.archived_at IS NULL
    AND EXISTS (
      SELECT 1 FROM app.staff_memberships staff
      WHERE staff.organization_id = member.organization_id AND staff.auth_user_id = actor AND staff.revoked_at IS NULL
        AND (staff.role = 'owner' OR (
          (staff.role = 'manager' OR (
            EXISTS (SELECT 1 FROM app.staff_role_permissions permission
              WHERE permission.staff_role_id = staff.custom_role_id AND permission.permission_key = 'payments.collect')
            AND EXISTS (SELECT 1 FROM app.staff_role_permissions permission
              WHERE permission.staff_role_id = staff.custom_role_id AND permission.permission_key = 'members.read')
          )) AND EXISTS (
            SELECT 1 FROM app.site_assignments assignment
            WHERE assignment.organization_id = staff.organization_id AND assignment.staff_membership_id = staff.id
              AND assignment.site_id = p_site_id AND assignment.revoked_at IS NULL
          )
        ))
    );
  IF NOT FOUND THEN RETURN 'denied'; END IF;

  target_day := paid_on;
  IF p_period_id IS NOT NULL THEN
    SELECT * INTO period FROM app.membership_periods
    WHERE organization_id = p_organization_id AND id = p_period_id AND customer_id = p_member_id AND site_id = p_site_id;
    IF NOT FOUND OR period.status NOT IN ('expected', 'exempt') OR NOT EXISTS (
      SELECT 1 FROM app.memberships membership WHERE membership.organization_id = p_organization_id
        AND membership.id = period.membership_id AND membership.status NOT IN ('cancelled', 'suspended')
    ) THEN RETURN 'conflict'; END IF;
    target_day := period.starts_on;
  END IF;

  IF p_pay_membership IS NULL OR p_payment_id IS NULL OR p_mode IS NULL OR p_mode NOT IN ('membership','debt','standalone')
    OR (p_mode = 'standalone') IS DISTINCT FROM (p_period_id IS NULL)
    OR jsonb_typeof(p_fees) IS DISTINCT FROM 'array' THEN RETURN 'conflict'; END IF;
  fee_count := jsonb_array_length(p_fees);
  IF fee_count NOT BETWEEN 1 AND 20 THEN RETURN 'conflict'; END IF;
  choices := private.fee_candidates(p_organization_id,p_site_id,p_member_id,
    CASE WHEN p_mode = 'membership' THEN period.membership_id ELSE NULL END);
  IF choices IS NULL THEN RETURN 'denied'; END IF;
  IF (SELECT count(DISTINCT entry->>'id') FROM jsonb_array_elements(p_fees) entry) <> fee_count
    THEN RETURN 'conflict'; END IF;
  FOR fee_row IN SELECT * FROM jsonb_to_recordset(p_fees) AS x(id uuid,quantity integer,"unitMinor" bigint,name text)
  LOOP
    SELECT candidate INTO choice FROM jsonb_array_elements(choices->'candidates') candidate WHERE candidate->>'id' = fee_row.id::text;
    IF choice IS NULL OR (NOT (choice->>'repeatable')::boolean AND (choice->>'paid')::boolean)
      OR fee_row.quantity IS NULL OR fee_row.quantity < 1 OR fee_row.quantity > (CASE WHEN (choice->>'repeatable')::boolean THEN 999 ELSE 1 END)
      OR fee_row."unitMinor" IS DISTINCT FROM (choice->>'priceMinor')::bigint OR fee_row.name IS DISTINCT FROM choice->>'name'
      THEN RETURN 'conflict'; END IF;
    fee_total := fee_total + fee_row.quantity * fee_row."unitMinor";
  END LOOP;
  IF p_mode = 'membership' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(choices->'candidates') candidate
    WHERE (candidate->>'required')::boolean
      AND ((choices->>'first')::boolean OR (NOT (candidate->>'repeatable')::boolean AND (candidate->>'cancelled')::boolean))
      AND ((candidate->>'repeatable')::boolean OR NOT (candidate->>'paid')::boolean)
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(p_fees) entry WHERE entry->>'id' = candidate->>'id')
  ) THEN RETURN 'conflict'; END IF;

  IF p_kind IS NOT NULL THEN
  SELECT * INTO policy FROM app.organization_insurance_settings
    WHERE organization_id = p_organization_id AND enabled;
  IF NOT FOUND OR policy.kind IS DISTINCT FROM p_kind OR policy.price_minor IS DISTINCT FROM p_price_minor
    OR p_pay_membership IS NULL OR p_payment_id IS NULL OR p_starts_on IS NULL THEN RETURN 'conflict'; END IF;

  SELECT ends_on INTO previous_end FROM app.member_insurance_periods
    WHERE organization_id = p_organization_id AND customer_id = p_member_id AND cancelled_at IS NULL
      AND starts_on <= target_day ORDER BY starts_on DESC, id DESC LIMIT 1;
  IF FOUND AND (previous_end IS NULL OR (previous_end >= target_day
    AND (p_period_id IS NOT NULL OR previous_end > paid_on + 30))) THEN RETURN 'conflict'; END IF;
  expected_start := CASE WHEN previous_end >= paid_on THEN previous_end + 1 ELSE target_day END;
  expected_end := CASE policy.kind
    WHEN 'once' THEN NULL
    WHEN 'calendar' THEN make_date(EXTRACT(year FROM expected_start)::integer, 12, 31)
    ELSE CASE WHEN EXTRACT(month FROM expected_start) = 2 AND EXTRACT(day FROM expected_start) = 29
      THEN (expected_start + interval '1 year')::date ELSE (expected_start + interval '1 year')::date - 1 END
  END;
  IF p_starts_on IS DISTINCT FROM expected_start OR p_ends_on IS DISTINCT FROM expected_end
    OR (previous_end IS NOT NULL AND expected_start <= previous_end)
    OR EXISTS (SELECT 1 FROM app.member_insurance_periods
      WHERE organization_id = p_organization_id AND customer_id = p_member_id AND cancelled_at IS NULL
        AND daterange(starts_on, ends_on, '[]') && daterange(expected_start, expected_end, '[]'))
    THEN RETURN 'conflict'; END IF;

  ELSE
    IF p_price_minor IS NOT NULL OR p_starts_on IS NOT NULL OR p_ends_on IS NOT NULL THEN RETURN 'conflict'; END IF;
  END IF;

  IF p_pay_membership THEN
    IF p_period_id IS NULL OR NOT private.can_insert_payment(p_organization_id, p_period_id, p_site_id, actor, now(), NULL)
      OR NOT private.can_insert_period_settlement(p_organization_id, p_period_id) OR period.price_minor <= 0
      THEN RETURN 'denied'; END IF;
    membership_minor := period.price_minor;
    SELECT COALESCE(NULLIF(btrim(plan.name), ''), 'Abonnement') INTO plan_name
      FROM app.memberships membership JOIN app.membership_plans plan
        ON plan.organization_id = membership.organization_id AND plan.id = membership.membership_plan_id
      WHERE membership.organization_id = p_organization_id AND membership.id = period.membership_id;
    IF NOT FOUND THEN RETURN 'conflict'; END IF;
    IF p_changed_minor IS NOT NULL THEN
      IF period.offer_id IS NOT NULL OR p_changed_minor <= 0 OR p_changed_minor = membership_minor
        OR reason = '' OR char_length(reason) > 500 THEN RETURN 'conflict'; END IF;
      IF NOT EXISTS (SELECT 1 FROM app.staff_memberships staff
        WHERE staff.organization_id = p_organization_id AND staff.auth_user_id = actor AND staff.revoked_at IS NULL
          AND (staff.role = 'owner' OR EXISTS (SELECT 1 FROM app.staff_role_permissions permission
            WHERE permission.staff_role_id = staff.custom_role_id AND permission.permission_key = 'payments.price.change')))
        THEN RETURN 'denied'; END IF;
      change_minor := p_changed_minor - membership_minor;
    ELSIF p_reason IS NOT NULL THEN RETURN 'conflict';
    END IF;
    line_position := CASE WHEN change_minor <> 0 THEN 3 ELSE 2 END;
  ELSIF p_changed_minor IS NOT NULL OR p_reason IS NOT NULL THEN RETURN 'conflict';
  END IF;

  INSERT INTO app.payments (id, organization_id, membership_period_id, customer_id, amount_minor, line_count,
    received_at, recorded_by_auth_user_id, collected_site_id, original_price_minor, changed_price_minor, price_change_reason)
  VALUES (p_payment_id, p_organization_id, CASE WHEN p_pay_membership THEN p_period_id ELSE NULL END,
    CASE WHEN p_pay_membership THEN NULL ELSE p_member_id END, membership_minor + change_minor + COALESCE(p_price_minor,0) + fee_total,
    line_position - 1 + fee_count + CASE WHEN p_kind IS NULL THEN 0 ELSE 1 END,
    now(), actor, p_site_id, CASE WHEN change_minor <> 0 THEN membership_minor ELSE NULL END, p_changed_minor,
    CASE WHEN change_minor <> 0 THEN reason ELSE NULL END);

  IF p_pay_membership THEN
    INSERT INTO app.payment_lines (organization_id,payment_id,position,kind,label,amount_minor,membership_period_id)
    VALUES (p_organization_id,p_payment_id,1,'membership',plan_name,membership_minor,p_period_id);
    IF change_minor <> 0 THEN
      INSERT INTO app.payment_lines (organization_id,payment_id,position,kind,label,amount_minor)
      VALUES (p_organization_id,p_payment_id,2,CASE WHEN change_minor < 0 THEN 'discount' ELSE 'supplement' END,
        CASE WHEN change_minor < 0 THEN 'Réduction' ELSE 'Supplément' END,change_minor);
    END IF;
    INSERT INTO app.period_settlements (organization_id,membership_period_id,payment_id)
      VALUES (p_organization_id,p_period_id,p_payment_id);
  END IF;
  IF p_kind IS NOT NULL THEN
  INSERT INTO app.payment_lines (organization_id,payment_id,position,kind,label,amount_minor)
    VALUES (p_organization_id,p_payment_id,line_position,'insurance','Assurance',p_price_minor);
  INSERT INTO app.member_insurance_periods (organization_id,customer_id,payment_id,payment_position,kind,price_minor,
    starts_on,ends_on,source_period_id)
    VALUES (p_organization_id,p_member_id,p_payment_id,line_position,p_kind,p_price_minor,p_starts_on,p_ends_on,p_period_id);
    line_position := line_position + 1;
  END IF;
  FOR fee_row IN SELECT * FROM jsonb_to_recordset(p_fees) AS x(id uuid,quantity integer,"unitMinor" bigint,name text) ORDER BY id
  LOOP
    SELECT candidate INTO choice FROM jsonb_array_elements(choices->'candidates') candidate WHERE candidate->>'id' = fee_row.id::text;
    INSERT INTO app.payment_lines (organization_id,payment_id,position,kind,label,amount_minor)
      VALUES (p_organization_id,p_payment_id,line_position,'fee',fee_row.name,fee_row.quantity*fee_row."unitMinor");
    INSERT INTO app.member_fee_payments (organization_id,customer_id,fee_id,payment_id,payment_position,name,quantity,unit_minor,amount_minor,once_only,source_period_id)
      VALUES (p_organization_id,p_member_id,fee_row.id,p_payment_id,line_position,fee_row.name,fee_row.quantity,fee_row."unitMinor",
        fee_row.quantity*fee_row."unitMinor",NOT (choice->>'repeatable')::boolean,
        CASE WHEN p_mode = 'membership' THEN p_period_id ELSE NULL END);
    line_position := line_position + 1;
  END LOOP;
  RETURN 'recorded';
END;
$$;
REVOKE ALL ON FUNCTION private.record_fee_collection(uuid,uuid,uuid,uuid,uuid,boolean,text,bigint,date,date,bigint,text,jsonb,text)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.record_fee_collection(uuid,uuid,uuid,uuid,uuid,boolean,text,bigint,date,date,bigint,text,jsonb,text)
  TO gymtrack_runtime;

COMMIT;
