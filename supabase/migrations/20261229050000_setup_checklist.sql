BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.organizations IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE app.organization_setup_checklists (
  organization_id uuid NOT NULL,
  hidden boolean NOT NULL DEFAULT false,
  skipped_staff boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organization_setup_checklists_pkey PRIMARY KEY (organization_id),
  CONSTRAINT organization_setup_checklists_organization_fkey FOREIGN KEY (organization_id)
    REFERENCES app.organizations (id) ON DELETE CASCADE
);

INSERT INTO app.organization_setup_checklists (organization_id, hidden)
SELECT organization.id, true
FROM app.organizations AS organization
ON CONFLICT (organization_id) DO NOTHING;

ALTER TABLE app.organization_setup_checklists OWNER TO postgres;
ALTER TABLE app.organization_setup_checklists ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.organization_setup_checklists FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.organization_setup_checklists
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (organization_id, hidden, skipped_staff),
  INSERT (organization_id, hidden, skipped_staff),
  UPDATE (hidden, skipped_staff, updated_at)
  ON app.organization_setup_checklists TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.organization_setup_checklists
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY organization_setup_checklists_owner_select ON app.organization_setup_checklists
  FOR SELECT TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = organization_setup_checklists.organization_id
        AND organization.status = 'active'
    )
  );

CREATE POLICY organization_setup_checklists_owner_insert ON app.organization_setup_checklists
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = organization_setup_checklists.organization_id
        AND organization.status = 'active'
    )
  );

CREATE POLICY organization_setup_checklists_owner_update ON app.organization_setup_checklists
  FOR UPDATE TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = organization_setup_checklists.organization_id
        AND organization.status = 'active'
    )
  )
  WITH CHECK (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = organization_setup_checklists.organization_id
        AND organization.status = 'active'
    )
  );

COMMIT;
