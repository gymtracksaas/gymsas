BEGIN;

SET LOCAL lock_timeout = '5s';

SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.actor_is_platform_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND pa.revoked_at IS NULL
  )
$$;

REVOKE ALL ON FUNCTION private.actor_is_platform_admin() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION private.actor_is_platform_admin() TO gymtrack_runtime;

ALTER POLICY admin_organizations_select ON app.organizations
  USING ((SELECT private.actor_is_platform_admin()));

ALTER POLICY admin_sites_select ON app.sites
  USING ((SELECT private.actor_is_platform_admin()));

ALTER POLICY admin_active_owner_readiness_select ON app.staff_memberships
  USING (
    role = 'owner'
    AND revoked_at IS NULL
    AND organization_id = NULLIF((SELECT current_setting('gymtrack.admin_readiness_organization_id', true)), '')::uuid
    AND (SELECT private.actor_is_platform_admin())
  );

ALTER POLICY admin_directory_owner_readiness_select ON app.staff_memberships
  USING (
    role = 'owner'
    AND revoked_at IS NULL
    AND jsonb_typeof(NULLIF((SELECT current_setting('gymtrack.admin_directory_organization_ids', true)), '')::jsonb) = 'array'
    AND jsonb_array_length(NULLIF((SELECT current_setting('gymtrack.admin_directory_organization_ids', true)), '')::jsonb) <= 100
    AND NULLIF((SELECT current_setting('gymtrack.admin_directory_organization_ids', true)), '')::jsonb ? organization_id::text
    AND (SELECT private.actor_is_platform_admin())
  );

ALTER POLICY admin_staff_operation_membership_select ON app.staff_memberships
  USING (
    organization_id = NULLIF((SELECT current_setting('gymtrack.admin_readiness_organization_id', true)), '')::uuid
    AND (SELECT private.actor_is_platform_admin())
  );

ALTER POLICY credential_gates_self_or_admin_select ON private.credential_gates
  USING (
    auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    OR (SELECT private.actor_is_platform_admin())
  );

COMMIT;
