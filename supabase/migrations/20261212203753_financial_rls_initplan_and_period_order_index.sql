BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER POLICY credential_gate_business_access ON app.payments
  USING ((SELECT private.credential_gate_allows_business_access()));
ALTER POLICY credential_gate_business_access ON app.payment_reversals
  USING ((SELECT private.credential_gate_allows_business_access()));
ALTER POLICY credential_gate_business_access ON app.staff_roles
  USING ((SELECT private.credential_gate_allows_business_access()));
ALTER POLICY credential_gate_business_access ON app.staff_role_permissions
  USING ((SELECT private.credential_gate_allows_business_access()));
ALTER POLICY credential_gate_business_access ON app.organizations
  USING ((SELECT private.credential_gate_allows_business_access()));
ALTER POLICY credential_gate_business_access ON app.site_assignments
  USING ((SELECT private.credential_gate_allows_business_access()));

CREATE INDEX membership_periods_org_starts_on_idx
  ON app.membership_periods (organization_id, starts_on DESC, id DESC);

COMMIT;
