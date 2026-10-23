-- GYM-83 repair — the Platform-Admin staff credential reissue verifies that the
-- target staff membership is still live before rotating a credential. The
-- existing readiness policy exposes only Owner rows, so Manager and custom-role
-- memberships were invisible to the real service and reissue failed closed for
-- the staff it exists to recover.
--
-- This policy reuses the transaction-scoped organization that the trusted
-- reissue service binds after it has verified a live Platform Admin, and it
-- independently requires that same live Platform Admin identity. It grants no
-- new write capability and does not widen the Owner-only readiness path.
BEGIN;

CREATE POLICY admin_staff_operation_membership_select ON app.staff_memberships
  FOR SELECT TO gymtrack_runtime
  USING (
    organization_id =
      NULLIF(current_setting('gymtrack.admin_readiness_organization_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id =
        NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

COMMIT;
