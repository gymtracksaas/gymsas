BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.can_read_standalone_payment(
  p_organization_id uuid, p_customer_id uuid, p_collected_site_id uuid
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT private.credential_gate_allows_business_access() AND EXISTS (
    SELECT 1 FROM app.customers customer
    JOIN app.staff_memberships staff ON staff.organization_id = customer.organization_id
    WHERE customer.organization_id = p_organization_id AND customer.id = p_customer_id
      AND staff.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND staff.revoked_at IS NULL
      AND (staff.role = 'manager' OR (
        staff.custom_role_id IS NOT NULL
        AND EXISTS (SELECT 1 FROM app.staff_role_permissions permission
          WHERE permission.staff_role_id = staff.custom_role_id AND permission.permission_key = 'members.read')
        AND EXISTS (SELECT 1 FROM app.staff_role_permissions permission
          WHERE permission.staff_role_id = staff.custom_role_id AND permission.permission_key IN ('payments.collect', 'payments.read'))
      ))
      AND EXISTS (SELECT 1 FROM app.site_assignments assignment
        WHERE assignment.organization_id = staff.organization_id AND assignment.staff_membership_id = staff.id
          AND assignment.site_id = customer.site_id AND assignment.revoked_at IS NULL)
      AND EXISTS (SELECT 1 FROM app.site_assignments assignment
        WHERE assignment.organization_id = staff.organization_id AND assignment.staff_membership_id = staff.id
          AND assignment.site_id = p_collected_site_id AND assignment.revoked_at IS NULL)
  )
$$;
REVOKE ALL ON FUNCTION private.can_read_standalone_payment(uuid,uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.can_read_standalone_payment(uuid,uuid,uuid) TO gymtrack_runtime;

ALTER POLICY standalone_payments_staff_select ON app.payments
  USING (CASE
    WHEN customer_id IS NULL THEN false
    WHEN organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[]) THEN true
    ELSE private.can_read_standalone_payment(organization_id, customer_id, collected_site_id)
  END);

COMMIT;
