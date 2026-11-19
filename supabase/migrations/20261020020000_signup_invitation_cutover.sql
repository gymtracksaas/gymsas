BEGIN;
-- D9 variant A: freeze issuance; preserve every outstanding row and its expiry.
REVOKE INSERT ON private.staff_invitations FROM gymtrack_runtime;
DROP POLICY admin_staff_invitations_insert ON private.staff_invitations;

-- Admin provisioning cannot bypass the approved Owner first-site operation.
-- Its SECURITY DEFINER operation retains its existing provenance checks.
CREATE POLICY sites_post_onboarding_insert ON app.sites
  AS RESTRICTIVE FOR INSERT TO gymtrack_runtime
  WITH CHECK (EXISTS (
    SELECT 1 FROM app.organizations o
    WHERE o.id = sites.organization_id AND o.status <> 'provisioning'
  ));

-- Only an unguessable token and its intended email can unlock the account UI.
-- No identity, organization details or membership is returned or created.
CREATE FUNCTION private.legacy_invitation_account_eligible(p_token_hash text, p_email text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.staff_invitations i
    JOIN app.organizations o ON o.id = i.organization_id
    WHERE i.token_hash = p_token_hash AND i.target_email = p_email
      AND i.target_role = 'owner' AND i.consumed_at IS NULL AND i.revoked_at IS NULL
      AND i.expires_at > statement_timestamp() AND o.status = 'provisioning'
      AND NOT EXISTS (
        SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = i.organization_id AND m.role = 'owner'
          AND m.revoked_at IS NULL
      )
  );
$$;
REVOKE ALL ON FUNCTION private.legacy_invitation_account_eligible(text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.legacy_invitation_account_eligible(text, text)
  TO gymtrack_runtime;

COMMIT;
