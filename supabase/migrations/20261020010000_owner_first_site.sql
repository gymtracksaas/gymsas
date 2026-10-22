-- GYM-80: one narrow command, no new direct business-table privileges.
-- SECURITY DEFINER is required because provisioning Owners deliberately cannot
-- insert sites, activate organizations, inspect private provenance or audit.
-- Identity is transaction-local, set by the verified API. PostgreSQL cannot
-- verify a JWT; signed generation/iat remain the API trust boundary.
BEGIN;
CREATE TABLE private.owner_first_sites (
  organization_id uuid PRIMARY KEY REFERENCES app.organizations(id),
  operation_id uuid NOT NULL UNIQUE REFERENCES private.provisioning_operations(id),
  site_id uuid NOT NULL UNIQUE REFERENCES app.sites(id),
  name varchar(150) NOT NULL,
  timezone varchar(50) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.owner_first_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.owner_first_sites FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.owner_first_sites FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.owner_first_site(p_generation integer, p_issued_at bigint,
  p_name text DEFAULT NULL, p_timezone text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  gate private.credential_gates%ROWTYPE;
  operation private.provisioning_operations%ROWTYPE;
  organization app.organizations%ROWTYPE;
  receipt private.owner_first_sites%ROWTYPE;
  owner_count integer;
  site uuid;
  zone text;
BEGIN
  SELECT * INTO gate FROM private.credential_gates WHERE auth_user_id = actor;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'denied'); END IF;
  -- Same mutex/key as acquireOrganizationMutex. Re-read every prerequisite
  -- after acquisition; the first lookup is only an organization locator.
  PERFORM pg_advisory_xact_lock(hashtextextended(gate.organization_id::text, 230026));
  SELECT * INTO gate FROM private.credential_gates WHERE auth_user_id = actor FOR SHARE;
  IF NOT FOUND OR gate.state <> 'completed' OR gate.completed_at IS NULL
    OR p_generation IS DISTINCT FROM gate.generation
    OR p_issued_at IS NULL OR p_issued_at <= floor(extract(epoch FROM gate.invalid_before))
  THEN RETURN jsonb_build_object('state', 'denied'); END IF;
  SELECT * INTO operation FROM private.provisioning_operations
    WHERE id = gate.operation_id AND organization_id = gate.organization_id
      AND auth_user_id = actor AND reserved_principal_id = actor FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'denied'); END IF;
  SELECT * INTO organization FROM app.organizations WHERE id = gate.organization_id FOR UPDATE;
  IF NOT FOUND OR organization.status = 'suspended' THEN RETURN jsonb_build_object('state', 'denied'); END IF;
  PERFORM 1 FROM app.staff_memberships WHERE organization_id = organization.id FOR SHARE;
  SELECT count(*) INTO owner_count FROM app.staff_memberships
    WHERE organization_id = organization.id AND role = 'owner' AND revoked_at IS NULL;
  IF NOT EXISTS (SELECT 1 FROM app.staff_memberships WHERE id = operation.membership_id
      AND organization_id = organization.id AND auth_user_id = actor
      AND role = 'owner' AND revoked_at IS NULL)
  THEN RETURN jsonb_build_object('state', 'denied'); END IF;
  IF operation.held_at IS NOT NULL OR operation.status = 'held'
    THEN RETURN jsonb_build_object('state', 'blocked', 'reason', 'hold'); END IF;
  PERFORM 1 FROM private.demo_requests WHERE id = operation.application_id
    AND status = 'approved' AND decision_version = operation.claimed_decision_version FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'denied'); END IF;
  IF operation.status <> 'finalized' OR operation.stage <> 'finalized'
    THEN RETURN jsonb_build_object('state', 'denied'); END IF;
  IF owner_count <> 1 THEN RETURN jsonb_build_object('state', 'blocked', 'reason', 'owner_count'); END IF;
  SELECT * INTO receipt FROM private.owner_first_sites WHERE organization_id = organization.id;
  IF FOUND THEN
    IF organization.status <> 'active' THEN RETURN jsonb_build_object('state', 'denied'); END IF;
    IF p_name IS NOT NULL AND (btrim(p_name) IS DISTINCT FROM receipt.name
      OR COALESCE(p_timezone, receipt.timezone) IS DISTINCT FROM receipt.timezone)
      THEN RETURN jsonb_build_object('state', 'blocked', 'reason', 'already_completed'); END IF;
    RETURN jsonb_build_object('state', 'completed', 'siteId', receipt.site_id);
  END IF;
  IF organization.status <> 'provisioning' THEN RETURN jsonb_build_object('state', 'denied'); END IF;
  IF EXISTS (SELECT 1 FROM app.sites WHERE organization_id = organization.id)
    THEN RETURN jsonb_build_object('state', 'blocked', 'reason', 'site_exists'); END IF;
  IF p_name IS NULL THEN RETURN jsonb_build_object('state', 'ready', 'timezone', organization.timezone); END IF;
  zone := COALESCE(p_timezone, organization.timezone);
  IF length(btrim(p_name)) = 0 OR length(p_name) > 150 OR length(zone) > 50
    OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = zone)
    THEN RETURN jsonb_build_object('state', 'invalid'); END IF;
  INSERT INTO app.sites(organization_id, name, timezone)
    VALUES (organization.id, btrim(p_name), zone) RETURNING id INTO site;
  INSERT INTO private.owner_first_sites(organization_id, operation_id, site_id, name, timezone)
    VALUES (organization.id, operation.id, site, btrim(p_name), zone);
  UPDATE app.organizations SET status = 'active', updated_at = now()
    WHERE id = organization.id AND status = 'provisioning';
  -- Same event vocabulary/envelope as AdminAuditService and lifecycle service.
  INSERT INTO private.audit_events(actor_auth_user_id, event_type, organization_id, resource_type, resource_id, metadata)
    VALUES (actor, 'site.created', organization.id, 'site', site, '{}'::jsonb),
      (actor, 'organization.activated', organization.id, 'organization', organization.id,
        '{"previousStatus":"provisioning","status":"active"}'::jsonb);
  RETURN jsonb_build_object('state', 'completed', 'siteId', site);
END;
$$;
REVOKE ALL ON FUNCTION private.owner_first_site(integer, bigint, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.owner_first_site(integer, bigint, text, text) TO gymtrack_runtime;
COMMIT;
