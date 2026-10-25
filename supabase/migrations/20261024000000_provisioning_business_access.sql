-- GYM-96: credential completion does not grant provisioning business access.
-- Reuse the identity-bound restrictive policy on every business table. The
-- organization is the gate's server-owned binding, never a requested tenant.
BEGIN;
CREATE OR REPLACE FUNCTION private.credential_gate_allows_business_access()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT NOT EXISTS (
    SELECT 1
    FROM private.credential_gates gate
    JOIN app.organizations organization ON organization.id = gate.organization_id
    WHERE gate.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND (gate.state <> 'completed' OR organization.status = 'provisioning')
  )
$$;
REVOKE ALL ON FUNCTION private.credential_gate_allows_business_access()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.credential_gate_allows_business_access() TO gymtrack_runtime;

-- Business RLS intentionally hides organization/membership rows from the new
-- principal. Status still needs one lifecycle value to route password-complete
-- Owners to first-site setup. No caller-selected identity/tenant or business
-- columns are exposed. The existing first-site command separately checks the
-- full live provenance, credential generation/cutoff, hold and Owner count.
CREATE FUNCTION private.credential_onboarding_organization_status()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT organization.status::text
  FROM private.credential_gates gate
  JOIN app.organizations organization ON organization.id = gate.organization_id
  WHERE gate.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM app.staff_memberships membership
      WHERE membership.organization_id = gate.organization_id
        AND membership.auth_user_id = gate.auth_user_id
        AND membership.revoked_at IS NULL
    )
$$;
REVOKE ALL ON FUNCTION private.credential_onboarding_organization_status()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.credential_onboarding_organization_status() TO gymtrack_runtime;
COMMIT;
