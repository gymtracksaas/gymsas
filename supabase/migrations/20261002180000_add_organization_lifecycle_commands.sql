BEGIN;

-- Activation readiness requires a Platform Admin to count active Owner rows.
-- Ordinary staff retain the existing self-only membership visibility.
CREATE POLICY admin_active_owner_readiness_select ON app.staff_memberships
  FOR SELECT TO gymtrack_runtime
  USING (
    role = 'owner'
    AND revoked_at IS NULL
    AND organization_id = NULLIF(current_setting('gymtrack.admin_readiness_organization_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

-- Admin lifecycle writes remain RLS-controlled and column-scoped.
GRANT UPDATE (status) ON app.organizations TO gymtrack_runtime;

COMMIT;
