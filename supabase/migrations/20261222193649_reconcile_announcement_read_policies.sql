BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER POLICY announcements_staff_read ON app.announcements
  USING (withdrawn_at IS NULL AND published_at <= now() AND (expires_at IS NULL OR expires_at > now())
    AND (SELECT private.credential_gate_allows_business_access())
    AND EXISTS (
      SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = announcements.organization_id AND o.status = 'active'
        AND m.auth_user_id = (SELECT NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid)
        AND m.revoked_at IS NULL
        AND (announcements.targeted_roles = false OR EXISTS (
          SELECT 1 FROM app.announcement_roles ar
          WHERE ar.organization_id = announcements.organization_id AND ar.announcement_id = announcements.id
            AND ((ar.role IS NOT NULL AND ar.role = m.role) OR (ar.custom_role_id IS NOT NULL AND ar.custom_role_id = m.custom_role_id))
        ))
        AND (NOT announcements.targeted OR announcements.created_by <> m.id OR m.role <> 'owner'
          OR m.custom_role_id IS NOT NULL)
        AND (NOT announcements.targeted OR m.role = 'owner' OR EXISTS (
          SELECT 1 FROM app.announcement_sites s
          JOIN app.site_assignments sa ON sa.organization_id = s.organization_id AND sa.site_id = s.site_id
          WHERE s.organization_id = announcements.organization_id AND s.announcement_id = announcements.id
            AND sa.staff_membership_id = m.id AND sa.revoked_at IS NULL
        ))
    ));

ALTER POLICY announcement_sites_read ON app.announcement_sites
  USING ((SELECT private.credential_gate_allows_business_access()) AND EXISTS (
    SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
    WHERE m.organization_id = announcement_sites.organization_id AND o.status = 'active'
      AND m.auth_user_id = (SELECT NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid)
      AND m.revoked_at IS NULL AND (m.role = 'owner' OR EXISTS (
        SELECT 1 FROM app.site_assignments sa
        WHERE sa.organization_id = m.organization_id AND sa.staff_membership_id = m.id
          AND sa.site_id = announcement_sites.site_id AND sa.revoked_at IS NULL
      ))
  ));

COMMIT;
