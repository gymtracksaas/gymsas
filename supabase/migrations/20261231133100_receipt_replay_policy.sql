BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX payment_receipts_source_idx ON app.payment_receipts (organization_id,source_period_id) WHERE source_period_id IS NOT NULL;

ALTER POLICY payment_receipts_visible_select ON app.payment_receipts
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR (EXISTS (SELECT 1 FROM app.customers member WHERE member.organization_id=payment_receipts.organization_id AND member.id=payment_receipts.member_id)
      AND EXISTS (SELECT 1 FROM app.payments payment WHERE payment.organization_id=payment_receipts.organization_id
        AND payment.id=payment_receipts.payment_id)));

DROP FUNCTION private.payment_receipt_details(uuid, uuid[]);

CREATE FUNCTION private.payment_receipt_details(p_organization_id uuid, p_payment_ids uuid[])
RETURNS TABLE (
  payment_id uuid,
  collected_site_id uuid,
  site_name text,
  timezone text,
  member_code integer,
  full_name text,
  first_name text,
  last_name text,
  period_start date,
  period_end date,
  receipt_number bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
  permissions text[] := ARRAY[]::text[];
  site_ids uuid[];
  reads_all boolean;
  reads_members boolean;
  reads_payments boolean;
  collects boolean;
BEGIN
  IF actor IS NULL OR cardinality(p_payment_ids) > 101
    OR NOT private.credential_gate_allows_business_access()
  THEN RETURN; END IF;

  SELECT * INTO staff FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id AND m.auth_user_id = actor
      AND m.revoked_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;

  IF staff.custom_role_id IS NOT NULL THEN
    permissions := ARRAY(SELECT p.permission_key FROM app.staff_role_permissions p
      WHERE p.staff_role_id = staff.custom_role_id);
  END IF;
  site_ids := ARRAY(SELECT a.site_id FROM app.site_assignments a
    WHERE a.organization_id = p_organization_id AND a.staff_membership_id = staff.id
      AND a.revoked_at IS NULL);
  reads_all := staff.role IS NOT DISTINCT FROM 'owner';
  reads_members := reads_all OR staff.role IS NOT DISTINCT FROM 'manager'
    OR 'members.read' = ANY (permissions);
  reads_payments := staff.role IS NOT DISTINCT FROM 'manager'
    OR permissions @> ARRAY['payments.read', 'periods.read'];
  collects := 'payments.collect' = ANY (permissions);

  RETURN QUERY
    SELECT payment.id, payment.collected_site_id, receipt.site_name, site.timezone::text,
      CASE WHEN reads_members THEN receipt.member_code END,
      CASE WHEN reads_members THEN receipt.member_name END,
      CASE WHEN reads_members THEN COALESCE(receipt.member_first_name, receipt.member_name) END,
      CASE WHEN reads_members THEN COALESCE(receipt.member_last_name, '') END,
      receipt.period_start, receipt.period_end, receipt.receipt_number
    FROM app.payments payment
    JOIN app.payment_receipts receipt
      ON receipt.organization_id = payment.organization_id AND receipt.payment_id = payment.id
    LEFT JOIN app.membership_periods period
      ON period.organization_id = payment.organization_id AND period.id = payment.membership_period_id
    JOIN app.sites site
      ON site.organization_id = payment.organization_id AND site.id = payment.collected_site_id
    WHERE payment.organization_id = p_organization_id
      AND payment.id = ANY (p_payment_ids)
      AND (
        reads_all
        OR (
          (payment.collected_site_id = ANY (site_ids) OR period.site_id = ANY (site_ids))
          AND (reads_payments OR (collects AND payment.recorded_by_auth_user_id = actor))
        )
      );
END;
$$;
REVOKE ALL ON FUNCTION private.payment_receipt_details(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.payment_receipt_details(uuid, uuid[])
  TO gymtrack_runtime;

COMMIT;
