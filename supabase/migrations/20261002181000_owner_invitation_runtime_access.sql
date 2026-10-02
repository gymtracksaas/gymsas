BEGIN;

-- Runtime access is limited to the Admin API and guarded by live Platform
-- Admin identity, organization lifecycle, and first-Owner readiness.
DROP POLICY IF EXISTS admin_staff_invitations_select ON private.staff_invitations;
CREATE POLICY admin_staff_invitations_select ON private.staff_invitations
  FOR SELECT TO gymtrack_runtime
  USING (EXISTS (
    SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND pa.revoked_at IS NULL
  ));

DROP POLICY IF EXISTS admin_staff_invitations_insert ON private.staff_invitations;
CREATE POLICY admin_staff_invitations_insert ON private.staff_invitations
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    target_role = 'owner'
    AND issued_by_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND consumed_at IS NULL
    AND revoked_at IS NULL
    AND EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = staff_invitations.organization_id AND o.status = 'provisioning'
    )
    AND NOT EXISTS (
      SELECT 1 FROM app.staff_memberships sm
      WHERE sm.organization_id = staff_invitations.organization_id
        AND sm.role = 'owner'
        AND sm.revoked_at IS NULL
    )
  );

DROP POLICY IF EXISTS admin_staff_invitations_update ON private.staff_invitations;
CREATE POLICY admin_staff_invitations_update ON private.staff_invitations
  FOR UPDATE TO gymtrack_runtime
  USING (EXISTS (
    SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND pa.revoked_at IS NULL
  ))
  WITH CHECK (
    revoked_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

-- The shared organization mutex serializes the API path; the partial unique
-- index also makes duplicate unconsumed Owner invitations fail closed.
CREATE UNIQUE INDEX IF NOT EXISTS staff_invitations_one_unconsumed_owner_per_org_uidx
  ON private.staff_invitations (organization_id)
  WHERE target_role = 'owner' AND consumed_at IS NULL AND revoked_at IS NULL;

REVOKE ALL ON private.staff_invitations FROM gymtrack_runtime;
GRANT SELECT, INSERT ON private.staff_invitations TO gymtrack_runtime;
GRANT UPDATE (revoked_at, updated_at) ON private.staff_invitations TO gymtrack_runtime;

REVOKE ALL ON private.staff_invitations FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
