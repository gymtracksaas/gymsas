BEGIN;

ALTER TABLE app.announcements ADD COLUMN publication_key uuid;
CREATE UNIQUE INDEX announcements_publication_key ON app.announcements (organization_id, publication_key);
CREATE INDEX announcements_history ON app.announcements (organization_id, published_at DESC, id DESC);

GRANT SELECT (publication_key, created_by), INSERT (organization_id, created_by, title, body, publication_key),
  UPDATE (withdrawn_at) ON app.announcements TO gymtrack_runtime;

CREATE POLICY announcements_owner_history ON app.announcements FOR SELECT TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access())
    AND EXISTS (
      SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = announcements.organization_id AND o.status = 'active'
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL AND m.custom_role_id IS NULL AND m.role = 'owner'
    ));

CREATE POLICY announcements_owner_publish ON app.announcements FOR INSERT TO gymtrack_runtime
  WITH CHECK (publication_key IS NOT NULL AND (SELECT private.credential_gate_allows_business_access())
    AND EXISTS (
      SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = announcements.organization_id AND o.status = 'active'
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL AND m.custom_role_id IS NULL AND m.role = 'owner'
        AND m.id = announcements.created_by
    ));

CREATE POLICY announcements_owner_withdraw ON app.announcements FOR UPDATE TO gymtrack_runtime
  USING (withdrawn_at IS NULL AND (SELECT private.credential_gate_allows_business_access())
    AND EXISTS (
      SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = announcements.organization_id AND o.status = 'active'
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL AND m.custom_role_id IS NULL AND m.role = 'owner'
    ))
  WITH CHECK (withdrawn_at = now() AND (SELECT private.credential_gate_allows_business_access())
    AND EXISTS (
      SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = announcements.organization_id AND o.status = 'active'
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL AND m.custom_role_id IS NULL AND m.role = 'owner'
    ));

COMMIT;
