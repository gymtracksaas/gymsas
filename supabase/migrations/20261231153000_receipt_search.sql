BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.staff_role_permissions DROP CONSTRAINT staff_role_permissions_key_check;
ALTER TABLE app.staff_role_permissions ADD CONSTRAINT staff_role_permissions_key_check CHECK (permission_key IN (
  'members.read','members.create','members.update','members.move','members.archive',
  'plans.read','memberships.read','memberships.create','memberships.update',
  'periods.read','periods.generate','payments.read','payments.collect','payments.price.change','payments.summary.read',
  'closures.manage','receipts.find'
));

INSERT INTO app.staff_role_permissions(staff_role_id,permission_key)
SELECT role.id,'receipts.find'
FROM app.staff_roles role
JOIN app.staff_role_permissions permission ON permission.staff_role_id=role.id
WHERE lower(btrim(role.name))='caissier'
GROUP BY role.id
HAVING count(*)=8 AND count(*) FILTER (WHERE permission.permission_key IN (
  'members.create','members.read','memberships.create','memberships.read','payments.collect','periods.generate','periods.read','plans.read'))=8
ON CONFLICT DO NOTHING;

CREATE FUNCTION private.find_payment_receipts(p_organization_id uuid,p_number bigint,p_member_id uuid,p_before bigint,p_limit integer)
RETURNS TABLE(receipt jsonb) LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  WITH actor AS MATERIALIZED (
    SELECT staff.id,staff.role,
      COALESCE(staff.role IN ('owner','manager'),false) OR EXISTS (
        SELECT 1 FROM app.staff_role_permissions permission WHERE permission.staff_role_id=staff.custom_role_id AND permission.permission_key='members.read'
      ) AS can_read_members,
      ARRAY(SELECT assignment.site_id FROM app.site_assignments assignment
        WHERE assignment.organization_id=staff.organization_id AND assignment.staff_membership_id=staff.id AND assignment.revoked_at IS NULL) AS sites
    FROM app.staff_memberships staff
    WHERE staff.organization_id=p_organization_id
      AND staff.auth_user_id=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid
      AND staff.revoked_at IS NULL AND private.credential_gate_allows_business_access()
      AND (staff.role IN ('owner','manager') OR EXISTS (
        SELECT 1 FROM app.staff_role_permissions permission WHERE permission.staff_role_id=staff.custom_role_id AND permission.permission_key='receipts.find'
      ) OR (EXISTS (SELECT 1 FROM app.staff_role_permissions permission WHERE permission.staff_role_id=staff.custom_role_id AND permission.permission_key='payments.read')
        AND EXISTS (SELECT 1 FROM app.staff_role_permissions permission WHERE permission.staff_role_id=staff.custom_role_id AND permission.permission_key='periods.read')))
  ), selected AS MATERIALIZED (
    (SELECT saved.* FROM app.payment_receipts saved CROSS JOIN actor
      WHERE saved.organization_id=p_organization_id AND saved.receipt_number=p_number AND p_number>=100
        AND p_member_id IS NULL AND p_before IS NULL AND p_limit BETWEEN 1 AND 26
        AND (actor.role='owner' OR saved.collected_site_id=ANY(actor.sites)))
    UNION ALL
    (SELECT saved.* FROM app.payment_receipts saved CROSS JOIN actor
      WHERE saved.organization_id=p_organization_id AND saved.member_id=p_member_id
        AND saved.receipt_number<=COALESCE(p_before-1,9223372036854775807)
        AND p_number IS NULL AND p_limit BETWEEN 1 AND 26 AND actor.can_read_members
        AND (actor.role='owner' OR (saved.collected_site_id=ANY(actor.sites) AND EXISTS (
          SELECT 1 FROM app.customers current_member WHERE current_member.organization_id=p_organization_id
            AND current_member.id=p_member_id AND current_member.site_id=ANY(actor.sites))))
      ORDER BY saved.receipt_number DESC LIMIT least(greatest(COALESCE(p_limit,0),0),26))
  )
  SELECT jsonb_build_object(
    'receiptNumber',saved.receipt_number::text,'paymentId',saved.payment_id,'memberId',saved.member_id,
    'memberName',saved.member_name,'memberCode',saved.member_code::text,'gymName',saved.gym_name,'siteName',saved.site_name,
    'collectorName',saved.collector_name,'planName',saved.plan_name,'periodStart',saved.period_start::text,'periodEnd',saved.period_end::text,
    'membershipFree',saved.membership_free,'membershipPaid',payment.membership_period_id IS NOT NULL,
    'namesCopiedOn',saved.names_copied_on::text,'amountMinor',payment.amount_minor::text,'recordedAt',payment.recorded_at,
    'receivedAt',payment.received_at,'timezone',site.timezone,'cancelledAt',reversal.reversed_at,
    'replacementNumber',CASE WHEN actor.role='owner' OR replacement.collected_site_id=ANY(actor.sites) THEN replacement.receipt_number::text END,
    'phone',CASE WHEN actor.can_read_members AND (actor.role='owner' OR current_member.site_id=ANY(actor.sites)) THEN current_member.phone END,
    'lines',COALESCE((
      SELECT jsonb_agg(lines.data ORDER BY lines.position,lines.extra) FROM (
        SELECT line.position,0 AS extra,jsonb_build_object('kind',line.kind,'label',line.label,
          'quantity',COALESCE(fee.quantity,1),
          'unitMinor',COALESCE(fee.unit_minor,CASE WHEN line.kind='membership' AND payment.original_price_minor IS NULL
            AND period.normal_price_minor>line.amount_minor THEN period.normal_price_minor ELSE line.amount_minor END)::text,
          'amountMinor',CASE WHEN line.kind='membership' AND payment.original_price_minor IS NULL
            AND period.normal_price_minor>line.amount_minor THEN period.normal_price_minor::text ELSE line.amount_minor::text END,
          'startsOn',insurance.starts_on::text,'endsOn',insurance.ends_on::text) AS data
        FROM app.payment_lines line
        LEFT JOIN app.member_fee_payments fee ON fee.organization_id=line.organization_id AND fee.payment_id=line.payment_id AND fee.payment_position=line.position
        LEFT JOIN app.member_insurance_periods insurance ON insurance.organization_id=line.organization_id AND insurance.payment_id=line.payment_id AND insurance.payment_position=line.position
        WHERE line.organization_id=saved.organization_id AND line.payment_id=saved.payment_id
        UNION ALL
        SELECT line.position,1,jsonb_build_object('kind','discount','label',COALESCE(period.offer_name,'Réduction'),'quantity',1,
          'unitMinor',(line.amount_minor-period.normal_price_minor)::text,'amountMinor',(line.amount_minor-period.normal_price_minor)::text,
          'startsOn',NULL,'endsOn',NULL)
        FROM app.payment_lines line WHERE line.organization_id=saved.organization_id AND line.payment_id=saved.payment_id
          AND line.kind='membership' AND payment.original_price_minor IS NULL AND period.normal_price_minor>line.amount_minor
      ) lines),'[]'::jsonb)
  )
  FROM selected saved CROSS JOIN actor
  JOIN app.payments payment ON payment.organization_id=saved.organization_id AND payment.id=saved.payment_id
  JOIN app.customers current_member ON current_member.organization_id=saved.organization_id AND current_member.id=saved.member_id
  JOIN app.sites site ON site.organization_id=saved.organization_id AND site.id=saved.collected_site_id
  LEFT JOIN app.membership_periods period ON period.organization_id=payment.organization_id AND period.id=payment.membership_period_id
  LEFT JOIN app.payment_reversals reversal ON reversal.organization_id=payment.organization_id AND reversal.payment_id=payment.id
  LEFT JOIN app.payment_replacements replaced ON replaced.organization_id=payment.organization_id AND replaced.replaces_payment_id=payment.id
  LEFT JOIN app.payment_receipts replacement ON replacement.organization_id=replaced.organization_id AND replacement.payment_id=replaced.payment_id
  ORDER BY saved.receipt_number DESC;
$$;
REVOKE ALL ON FUNCTION private.find_payment_receipts(uuid,bigint,uuid,bigint,integer) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.find_payment_receipts(uuid,bigint,uuid,bigint,integer) TO gymtrack_runtime;

COMMIT;
