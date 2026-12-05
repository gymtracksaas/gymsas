BEGIN;

ALTER POLICY credential_gate_business_access ON app.memberships
  USING ((SELECT private.credential_gate_allows_business_access()));
ALTER POLICY credential_gate_business_access ON app.customers
  USING ((SELECT private.credential_gate_allows_business_access()));
ALTER POLICY credential_gate_business_access ON app.sites
  USING ((SELECT private.credential_gate_allows_business_access()));
ALTER POLICY credential_gate_business_access ON app.membership_plans
  USING ((SELECT private.credential_gate_allows_business_access()));
ALTER POLICY credential_gate_business_access ON app.membership_periods
  USING ((SELECT private.credential_gate_allows_business_access()));
ALTER POLICY credential_gate_business_access ON app.period_settlements
  USING ((SELECT private.credential_gate_allows_business_access()));
ALTER POLICY credential_gate_business_access ON app.staff_memberships
  USING ((SELECT private.credential_gate_allows_business_access()));

COMMIT;
