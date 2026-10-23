-- GYM-83 — allow an issued initial credential to be completed by any live
-- staff membership. This does not grant business access: the existing gate
-- remains restrictive until the trusted password-change transaction clears it.
BEGIN;

CREATE FUNCTION private.credential_membership_eligibility(p_auth_user_id uuid, p_organization_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  organization_status text;
  membership_exists boolean;
BEGIN
  IF NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid IS DISTINCT FROM p_auth_user_id THEN
    RETURN 'ineligible';
  END IF;
  SELECT o.status INTO organization_status
  FROM app.organizations o
  WHERE o.id = p_organization_id
  FOR SHARE;
  IF NOT FOUND THEN RETURN 'ineligible'; END IF;
  SELECT EXISTS (
    SELECT 1 FROM app.staff_memberships sm
    WHERE sm.organization_id = p_organization_id
      AND sm.auth_user_id = p_auth_user_id
      AND sm.revoked_at IS NULL
    FOR SHARE
  ) INTO membership_exists;
  IF NOT membership_exists THEN RETURN 'ineligible'; END IF;
  IF organization_status = 'suspended' THEN RETURN 'suspended'; END IF;
  RETURN 'eligible';
END;
$$;
REVOKE ALL ON FUNCTION private.credential_membership_eligibility(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.credential_membership_eligibility(uuid, uuid)
  TO gymtrack_runtime;

COMMIT;
