BEGIN;

ALTER TABLE app.announcements
  ADD COLUMN targeted boolean NOT NULL DEFAULT false,
  ADD COLUMN expires_at timestamptz CHECK (expires_at > published_at),
  ADD UNIQUE (organization_id, id, published_at, targeted);

GRANT SELECT (targeted, expires_at), INSERT (targeted, expires_at) ON app.announcements TO gymtrack_runtime;

CREATE TABLE app.announcement_sites (
  organization_id uuid NOT NULL,
  announcement_id uuid NOT NULL,
  site_id uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  targeted boolean NOT NULL DEFAULT true CHECK (targeted),
  PRIMARY KEY (organization_id, announcement_id, site_id),
  FOREIGN KEY (organization_id, announcement_id, published_at, targeted)
    REFERENCES app.announcements(organization_id, id, published_at, targeted),
  FOREIGN KEY (organization_id, site_id) REFERENCES app.sites(organization_id, id)
);

ALTER TABLE app.announcement_sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.announcement_sites FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.announcement_sites FROM PUBLIC, gymtrack_runtime;
GRANT SELECT (organization_id, announcement_id, site_id), INSERT (organization_id, announcement_id, site_id)
  ON app.announcement_sites TO gymtrack_runtime;

CREATE POLICY announcement_sites_read ON app.announcement_sites FOR SELECT TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()) AND EXISTS (
    SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
    WHERE m.organization_id = announcement_sites.organization_id AND o.status = 'active'
      AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND m.revoked_at IS NULL AND m.custom_role_id IS NULL
      AND (m.role = 'owner' OR (m.role = 'manager' AND EXISTS (
        SELECT 1 FROM app.site_assignments sa
        WHERE sa.organization_id = m.organization_id AND sa.staff_membership_id = m.id
          AND sa.site_id = announcement_sites.site_id AND sa.revoked_at IS NULL
      )))
  ));

CREATE POLICY announcement_sites_publish ON app.announcement_sites FOR INSERT TO gymtrack_runtime
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()) AND EXISTS (
    SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
    WHERE m.organization_id = announcement_sites.organization_id AND o.status = 'active'
      AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND m.revoked_at IS NULL AND m.custom_role_id IS NULL AND m.role = 'owner'
  ));

ALTER POLICY announcements_staff_read ON app.announcements
  USING (withdrawn_at IS NULL AND published_at <= now() AND (expires_at IS NULL OR expires_at > now())
    AND (SELECT private.credential_gate_allows_business_access())
    AND EXISTS (
      SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = announcements.organization_id AND o.status = 'active'
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL AND m.custom_role_id IS NULL AND m.role IN ('owner', 'manager')
    )
    AND (NOT targeted OR EXISTS (
      SELECT 1 FROM app.announcement_sites s
      WHERE s.organization_id = announcements.organization_id AND s.announcement_id = announcements.id
    )));

COMMIT;
