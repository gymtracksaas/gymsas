BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE POLICY insurance_staff_select ON app.organization_insurance_settings FOR SELECT TO gymtrack_runtime
  USING (organization_id IN (
    SELECT staff.organization_id FROM app.staff_memberships staff
    WHERE staff.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND staff.revoked_at IS NULL
      AND (staff.role = 'manager' OR EXISTS (
        SELECT 1 FROM app.staff_role_permissions permission
        WHERE permission.staff_role_id = staff.custom_role_id
          AND permission.permission_key IN ('memberships.create', 'payments.collect')
      ))
      AND EXISTS (
        SELECT 1 FROM app.site_assignments assignment
        WHERE assignment.organization_id = staff.organization_id AND assignment.staff_membership_id = staff.id
          AND assignment.revoked_at IS NULL
      )
  ));

ALTER TABLE app.member_insurance_periods ADD COLUMN source_period_id uuid,
  ADD CONSTRAINT member_insurance_source_period_fkey FOREIGN KEY (organization_id, source_period_id)
    REFERENCES app.membership_periods (organization_id, id) ON DELETE RESTRICT;
GRANT SELECT (source_period_id) ON app.member_insurance_periods TO gymtrack_runtime;

CREATE INDEX member_insurance_source_period_idx ON app.member_insurance_periods (organization_id, source_period_id)
  WHERE source_period_id IS NOT NULL;

CREATE POLICY standalone_payments_staff_select ON app.payments FOR SELECT TO gymtrack_runtime
  USING (customer_id IS NOT NULL AND (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR (
      EXISTS (SELECT 1 FROM app.customers customer WHERE customer.organization_id = payments.organization_id AND customer.id = payments.customer_id)
      AND (organization_id, collected_site_id) IN (
        SELECT assignment.organization_id, assignment.site_id
        FROM app.staff_memberships staff
        JOIN app.site_assignments assignment ON assignment.organization_id = staff.organization_id AND assignment.staff_membership_id = staff.id
        WHERE staff.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
          AND staff.revoked_at IS NULL AND assignment.revoked_at IS NULL
          AND (staff.role = 'manager' OR EXISTS (
            SELECT 1 FROM app.staff_role_permissions permission
            WHERE permission.staff_role_id = staff.custom_role_id
              AND permission.permission_key IN ('payments.collect', 'payments.read')
          ))
      )
    )
  ));

CREATE FUNCTION private.record_insurance_collection(
  p_organization_id uuid, p_member_id uuid, p_site_id uuid, p_payment_id uuid,
  p_period_id uuid, p_pay_membership boolean, p_kind text, p_price_minor bigint,
  p_starts_on date, p_ends_on date, p_changed_minor bigint, p_reason text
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

  SELECT * INTO policy FROM app.organization_insurance_settings
    WHERE organization_id = p_organization_id AND enabled;
  IF NOT FOUND OR policy.kind IS DISTINCT FROM p_kind OR policy.price_minor IS DISTINCT FROM p_price_minor
    OR p_pay_membership IS NULL OR p_payment_id IS NULL OR p_starts_on IS NULL THEN RETURN 'conflict'; END IF;

  IF EXISTS (SELECT 1 FROM app.member_insurance_periods
    WHERE organization_id = p_organization_id AND customer_id = p_member_id AND cancelled_at IS NULL
      AND starts_on <= target_day AND (ends_on IS NULL OR ends_on >= target_day)) THEN RETURN 'conflict'; END IF;
  SELECT ends_on INTO previous_end FROM app.member_insurance_periods
    WHERE organization_id = p_organization_id AND customer_id = p_member_id AND cancelled_at IS NULL
      AND starts_on <= target_day ORDER BY starts_on DESC, id DESC LIMIT 1;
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
    CASE WHEN p_pay_membership THEN NULL ELSE p_member_id END, membership_minor + change_minor + p_price_minor, line_position,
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
  INSERT INTO app.payment_lines (organization_id,payment_id,position,kind,label,amount_minor)
    VALUES (p_organization_id,p_payment_id,line_position,'insurance','Assurance',p_price_minor);
  INSERT INTO app.member_insurance_periods (organization_id,customer_id,payment_id,payment_position,kind,price_minor,
    starts_on,ends_on,source_period_id)
    VALUES (p_organization_id,p_member_id,p_payment_id,line_position,p_kind,p_price_minor,p_starts_on,p_ends_on,p_period_id);
  RETURN 'recorded';
END;
$$;
REVOKE ALL ON FUNCTION private.record_insurance_collection(uuid,uuid,uuid,uuid,uuid,boolean,text,bigint,date,date,bigint,text)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.record_insurance_collection(uuid,uuid,uuid,uuid,uuid,boolean,text,bigint,date,date,bigint,text)
  TO gymtrack_runtime;

CREATE OR REPLACE FUNCTION private.payment_ledger_first_page(p_organization_id uuid, p_limit integer)
RETURNS TABLE (
  id uuid, organization_id uuid, membership_period_id uuid, amount_minor bigint,
  currency text, method text, received_at timestamptz, recorded_at timestamptz,
  recorded_by_auth_user_id uuid, collected_site_id uuid, backdate_reason text,
  site_id uuid, member_id uuid, membership_id uuid, period_state text,
  reversal_id uuid, reversed_by_auth_user_id uuid, reason text, reversed_at timestamptz,
  contact_email text, display_name text, collector_role text, collector_id uuid
)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
SET plan_cache_mode = force_generic_plan
AS $$
BEGIN
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 101 OR NOT EXISTS (
    SELECT 1 FROM app.staff_memberships AS sm
    WHERE sm.organization_id = p_organization_id
      AND sm.auth_user_id = nullif((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND sm.revoked_at IS NULL AND sm.role = 'owner'
  ) THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT p.id, p.organization_id, p.membership_period_id, p.amount_minor,
    p.currency::text, p.method::text, p.received_at, p.recorded_at,
    p.recorded_by_auth_user_id, p.collected_site_id, p.backdate_reason,
    COALESCE(mp.site_id, p.collected_site_id), COALESCE(mp.customer_id, p.customer_id), mp.membership_id,
    CASE WHEN p.membership_period_id IS NULL THEN CASE WHEN r.id IS NULL THEN 'paid' ELSE 'cancelled' END
      WHEN mp.status = 'cancelled' THEN 'cancelled'
      WHEN mp.status = 'exempt' THEN 'exempt'
      WHEN ps.id IS NOT NULL THEN 'paid'
      WHEN mp.due_date < (now() AT TIME ZONE s.timezone)::date THEN 'overdue'
      ELSE 'unpaid' END,
    r.id, r.reversed_by_auth_user_id, r.reason, r.reversed_at,
    c.contact_email::text, c.display_name::text, c.role::text, c.id
  FROM (
    SELECT t.id, t.organization_id, t.membership_period_id, t.customer_id, t.amount_minor,
      t.currency, t.method, t.received_at, t.recorded_at,
      t.recorded_by_auth_user_id, t.collected_site_id, t.backdate_reason
    FROM app.payments AS t
    WHERE t.organization_id = p_organization_id
    ORDER BY t.recorded_at DESC, t.id DESC LIMIT p_limit
  ) AS p
  LEFT JOIN app.membership_periods AS mp ON mp.organization_id = p.organization_id AND mp.id = p.membership_period_id
  LEFT JOIN app.sites AS s ON s.organization_id = p.organization_id AND s.id = COALESCE(mp.site_id, p.collected_site_id)
  LEFT JOIN app.period_settlements AS ps ON ps.organization_id = mp.organization_id AND ps.membership_period_id = mp.id
  LEFT JOIN app.payment_reversals AS r ON r.organization_id = p.organization_id AND r.payment_id = p.id
  LEFT JOIN LATERAL (
    SELECT sm.id, sm.contact_email, sm.display_name, sm.role
    FROM app.staff_memberships AS sm
    WHERE sm.organization_id = p.organization_id AND sm.auth_user_id = p.recorded_by_auth_user_id
    ORDER BY (sm.revoked_at IS NULL) DESC, sm.created_at DESC, sm.id DESC LIMIT 1
  ) AS c ON true
  ORDER BY p.recorded_at DESC, p.id DESC;
END
$$;

REVOKE ALL ON FUNCTION private.payment_ledger_first_page(uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.payment_ledger_first_page(uuid, integer) TO gymtrack_runtime;

COMMIT;
