BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.organization_insurance_settings (
  organization_id uuid PRIMARY KEY REFERENCES app.organizations(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false,
  kind text NOT NULL DEFAULT 'once',
  price_minor bigint,
  required boolean NOT NULL DEFAULT false,
  CONSTRAINT insurance_kind_check CHECK (kind IN ('once', 'yearly', 'calendar')),
  CONSTRAINT insurance_price_check CHECK ((price_minor IS NULL AND NOT enabled) OR (price_minor IS NOT NULL AND price_minor BETWEEN 1 AND 999999999999))
);

ALTER TABLE app.organization_insurance_settings OWNER TO postgres;
ALTER TABLE app.organization_insurance_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.organization_insurance_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.organization_insurance_settings FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (organization_id, enabled, kind, price_minor, required),
  INSERT (organization_id, enabled, kind, price_minor, required),
  UPDATE (enabled, kind, price_minor, required)
  ON app.organization_insurance_settings TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.organization_insurance_settings
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY insurance_owner_select ON app.organization_insurance_settings FOR SELECT TO gymtrack_runtime
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[]));
CREATE POLICY insurance_owner_insert ON app.organization_insurance_settings FOR INSERT TO gymtrack_runtime
  WITH CHECK (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (SELECT 1 FROM app.organizations AS organization WHERE organization.id = organization_insurance_settings.organization_id AND organization.status = 'active'));
CREATE POLICY insurance_owner_update ON app.organization_insurance_settings FOR UPDATE TO gymtrack_runtime
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (SELECT 1 FROM app.organizations AS organization WHERE organization.id = organization_insurance_settings.organization_id AND organization.status = 'active'))
  WITH CHECK (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (SELECT 1 FROM app.organizations AS organization WHERE organization.id = organization_insurance_settings.organization_id AND organization.status = 'active'));

ALTER TABLE app.organization_setup_checklists ADD COLUMN skipped_insurance boolean NOT NULL DEFAULT false;
GRANT SELECT (skipped_insurance), INSERT (skipped_insurance), UPDATE (skipped_insurance) ON app.organization_setup_checklists TO gymtrack_runtime;

COMMIT;
