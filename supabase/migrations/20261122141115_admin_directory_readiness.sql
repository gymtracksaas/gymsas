BEGIN;

CREATE POLICY admin_directory_owner_readiness_select ON app.staff_memberships
  FOR SELECT TO gymtrack_runtime
  USING (
    role = 'owner' AND revoked_at IS NULL
    AND jsonb_typeof(NULLIF(current_setting('gymtrack.admin_directory_organization_ids', true), '')::jsonb) = 'array'
    AND jsonb_array_length(NULLIF(current_setting('gymtrack.admin_directory_organization_ids', true), '')::jsonb) <= 100
    AND NULLIF(current_setting('gymtrack.admin_directory_organization_ids', true), '')::jsonb ? organization_id::text
    AND EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );
COMMIT;
