BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.customers ADD COLUMN photo_version uuid;

GRANT UPDATE (photo_version) ON app.customers TO gymtrack_runtime;

CREATE TABLE private.account_photos (
  auth_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  photo_version uuid
);

ALTER TABLE private.account_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.account_photos FORCE ROW LEVEL SECURITY;

REVOKE ALL ON private.account_photos
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT, INSERT (auth_user_id, photo_version), UPDATE (photo_version)
  ON private.account_photos TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON private.account_photos
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY account_photos_select ON private.account_photos
  FOR SELECT TO gymtrack_runtime
  USING (
    auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    OR auth_user_id IN (
      SELECT m.auth_user_id FROM app.staff_memberships m
      WHERE m.organization_id = NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id', true)), '')::uuid
        AND m.organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    )
  );

CREATE POLICY account_photos_self_insert ON private.account_photos
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid);

CREATE POLICY account_photos_self_update ON private.account_photos
  FOR UPDATE TO gymtrack_runtime
  USING (auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid)
  WITH CHECK (auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid);

CREATE POLICY gymtrack_profile_photos_server_only ON storage.objects
  AS RESTRICTIVE FOR ALL TO PUBLIC
  USING (bucket_id <> 'gymtrack-profile-photos')
  WITH CHECK (bucket_id <> 'gymtrack-profile-photos');

COMMIT;
