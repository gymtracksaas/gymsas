BEGIN;

SET LOCAL lock_timeout = '5s';

SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION private.credential_gate_allows_business_access() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN NOT EXISTS (
    SELECT 1
    FROM private.credential_gates gate
    JOIN app.organizations organization ON organization.id = gate.organization_id
    WHERE gate.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND (gate.state <> 'completed' OR organization.status = 'provisioning')
  );
END
$$;

CREATE OR REPLACE FUNCTION private.actor_is_platform_admin() RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND pa.revoked_at IS NULL
  );
END
$$;

COMMIT;
