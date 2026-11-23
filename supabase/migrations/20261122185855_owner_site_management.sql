BEGIN;

CREATE FUNCTION private.owner_save_site(
  p_organization_id uuid, p_site_id uuid, p_name text, p_timezone text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  organization app.organizations%ROWTYPE;
  saved_site app.sites%ROWTYPE;
  zone text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));
  PERFORM 1 FROM app.staff_memberships
    WHERE organization_id = p_organization_id AND auth_user_id = actor
      AND role = 'owner' AND revoked_at IS NULL
    FOR SHARE;
  IF NOT FOUND OR NOT private.credential_gate_allows_business_access() THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  SELECT * INTO organization FROM app.organizations
    WHERE id = p_organization_id FOR SHARE;
  IF NOT FOUND OR organization.status <> 'active' THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;

  IF p_site_id IS NOT NULL THEN
    SELECT * INTO saved_site FROM app.sites
      WHERE id = p_site_id AND organization_id = p_organization_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;
  END IF;

  zone := COALESCE(p_timezone, saved_site.timezone, organization.timezone);
  IF p_name IS NULL OR btrim(p_name) = '' OR length(p_name) > 150
    OR length(zone) > 50 OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = zone)
  THEN RETURN jsonb_build_object('state', 'invalid'); END IF;

  IF p_site_id IS NULL THEN
    IF (SELECT count(*) FROM app.sites WHERE organization_id = p_organization_id) >= 2 THEN
      RETURN jsonb_build_object('state', 'limit');
    END IF;
    INSERT INTO app.sites(organization_id, name, timezone)
      VALUES (p_organization_id, btrim(p_name), zone) RETURNING * INTO saved_site;
  ELSE
    UPDATE app.sites SET name = btrim(p_name), timezone = zone, updated_at = now()
      WHERE id = p_site_id AND organization_id = p_organization_id RETURNING * INTO saved_site;
    IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;
  END IF;

  INSERT INTO private.audit_events(actor_auth_user_id, event_type, organization_id, resource_type, resource_id, metadata)
    VALUES (actor, CASE WHEN p_site_id IS NULL THEN 'site.created' ELSE 'site.updated' END,
      p_organization_id, 'site', saved_site.id, '{}'::jsonb);

  RETURN jsonb_build_object('state', 'saved', 'site', jsonb_build_object(
    'id', saved_site.id, 'organizationId', saved_site.organization_id,
    'name', saved_site.name, 'timezone', saved_site.timezone
  ));
END;
$$;

REVOKE EXECUTE ON FUNCTION private.owner_save_site(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.owner_save_site(uuid, uuid, text, text) TO gymtrack_runtime;

COMMIT;
