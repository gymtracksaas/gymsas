BEGIN;

CREATE TABLE app.announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organizations(id),
  created_by uuid NOT NULL,
  title text NOT NULL CHECK (length(btrim(title)) > 0 AND length(title) <= 150),
  body text NOT NULL CHECK (length(btrim(body)) > 0 AND length(body) <= 4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  FOREIGN KEY (organization_id, created_by) REFERENCES app.staff_memberships(organization_id, id)
);

CREATE INDEX announcements_active_idx ON app.announcements (organization_id, published_at DESC, id DESC)
  WHERE withdrawn_at IS NULL;

ALTER TABLE app.announcements ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.announcements FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.announcements FROM PUBLIC, gymtrack_runtime;
GRANT SELECT (id, organization_id, title, body, published_at, withdrawn_at) ON app.announcements TO gymtrack_runtime;

CREATE POLICY announcements_staff_read ON app.announcements FOR SELECT TO gymtrack_runtime
  USING (withdrawn_at IS NULL AND published_at <= now()
    AND (SELECT private.credential_gate_allows_business_access())
    AND EXISTS (
      SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = announcements.organization_id AND o.status = 'active'
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL AND m.custom_role_id IS NULL AND m.role IN ('owner', 'manager')
    ));

COMMIT;
