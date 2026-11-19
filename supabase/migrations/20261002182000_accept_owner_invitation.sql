BEGIN;

-- The verified invitee can see only the invitation whose digest and current
-- confirmed email the API placed in transaction-local identity settings.
CREATE POLICY invitation_recipient_select ON private.staff_invitations
  FOR SELECT TO gymtrack_runtime
  USING (
    target_role = 'owner'
    AND target_email = lower(NULLIF(current_setting('gymtrack.auth_email', true), ''))
    AND token_hash = NULLIF(current_setting('gymtrack.invitation_token_hash', true), '')
  );

-- The API sets this transaction-local organization scope only after matching
-- the verified current Auth email and token digest to a pending invitation.
-- Avoid querying staff_invitations here: invitation policies inspect the
-- organization and would otherwise recurse through row security.
CREATE POLICY invitation_recipient_organization_select ON app.organizations
  FOR SELECT TO gymtrack_runtime
  USING (
    id = NULLIF(current_setting('gymtrack.invitation_organization_id', true), '')::uuid
    AND NULLIF(current_setting('gymtrack.auth_user_id', true), '') IS NOT NULL
    AND NULLIF(current_setting('gymtrack.auth_email', true), '') IS NOT NULL
    AND NULLIF(current_setting('gymtrack.invitation_token_hash', true), '') IS NOT NULL
  );

-- Acceptance checks that no active Owner exists before inserting one. This
-- exposes only Owner rows in the invitation's own organization and only while
-- the verified user presents that exact pending invitation.
CREATE POLICY invitation_recipient_active_owner_select ON app.staff_memberships
  FOR SELECT TO gymtrack_runtime
  USING (
    role = 'owner'
    AND revoked_at IS NULL
    AND organization_id = NULLIF(current_setting('gymtrack.invitation_organization_id', true), '')::uuid
    AND NULLIF(current_setting('gymtrack.auth_user_id', true), '') IS NOT NULL
    AND NULLIF(current_setting('gymtrack.auth_email', true), '') IS NOT NULL
    AND NULLIF(current_setting('gymtrack.invitation_token_hash', true), '') IS NOT NULL
  );

-- Owner creation is bound to one pending invite, the verified current
-- identity, and a still-provisioning organization. The partial unique Owner
-- index remains the final defense if another writer exists outside this API.
CREATE POLICY invitation_recipient_owner_insert ON app.staff_memberships
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    role = 'owner'
    AND revoked_at IS NULL
    AND auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND EXISTS (
      SELECT 1 FROM private.staff_invitations invitation
      WHERE invitation.organization_id = staff_memberships.organization_id
        AND invitation.target_role = 'owner'
        AND invitation.target_email = lower(NULLIF(current_setting('gymtrack.auth_email', true), ''))
        AND invitation.token_hash = NULLIF(current_setting('gymtrack.invitation_token_hash', true), '')
        AND invitation.consumed_at IS NULL
        AND invitation.revoked_at IS NULL
        AND invitation.expires_at > now()
    )
    AND staff_memberships.organization_id =
      NULLIF(current_setting('gymtrack.invitation_organization_id', true), '')::uuid
  );

-- A recipient may consume only the invitation used for this transaction and
-- only after their own active Owner membership exists in the same org.
CREATE POLICY invitation_recipient_consume_update ON private.staff_invitations
  FOR UPDATE TO gymtrack_runtime
  USING (
    target_role = 'owner'
    AND target_email = lower(NULLIF(current_setting('gymtrack.auth_email', true), ''))
    AND token_hash = NULLIF(current_setting('gymtrack.invitation_token_hash', true), '')
    AND consumed_at IS NULL
    AND revoked_at IS NULL
    AND expires_at > now()
  )
  WITH CHECK (
    target_role = 'owner'
    AND target_email = lower(NULLIF(current_setting('gymtrack.auth_email', true), ''))
    AND token_hash = NULLIF(current_setting('gymtrack.invitation_token_hash', true), '')
    AND consumed_at IS NOT NULL
    AND revoked_at IS NULL
    AND expires_at > now()
    AND EXISTS (
      SELECT 1 FROM app.staff_memberships membership
      WHERE membership.organization_id = staff_invitations.organization_id
        AND membership.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND membership.role = 'owner'
        AND membership.revoked_at IS NULL
    )
  );

REVOKE ALL ON app.staff_memberships FROM gymtrack_runtime;
GRANT SELECT ON app.staff_memberships TO gymtrack_runtime;
GRANT INSERT (organization_id, auth_user_id, role) ON app.staff_memberships TO gymtrack_runtime;

REVOKE UPDATE ON private.staff_invitations FROM gymtrack_runtime;
REVOKE UPDATE (revoked_at, updated_at) ON private.staff_invitations FROM gymtrack_runtime;
GRANT SELECT, INSERT ON private.staff_invitations TO gymtrack_runtime;
GRANT UPDATE (consumed_at, revoked_at, updated_at) ON private.staff_invitations TO gymtrack_runtime;

-- Enforce organization lifecycle at the database boundary without adding a
-- cross-table RLS subquery to the membership INSERT policy. The invoker can
-- see only the transaction-scoped invitation organization through RLS.
CREATE FUNCTION private.require_provisioning_owner_organization()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE organization_status text;
BEGIN
  IF current_user = 'gymtrack_runtime'
    AND NEW.role = 'owner'
    AND NEW.revoked_at IS NULL THEN
    SELECT organization.status INTO organization_status
      FROM app.organizations AS organization
      WHERE organization.id = NEW.organization_id;
    IF organization_status IS DISTINCT FROM 'provisioning' THEN
      RAISE EXCEPTION 'Owner membership requires a provisioning organization'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.require_provisioning_owner_organization()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER require_provisioning_owner_organization
  BEFORE INSERT ON app.staff_memberships
  FOR EACH ROW EXECUTE FUNCTION private.require_provisioning_owner_organization();

COMMIT;
