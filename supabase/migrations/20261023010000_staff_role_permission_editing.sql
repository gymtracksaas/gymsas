BEGIN;

-- GYM-84: an explicit edit revision, plus short lived, actor-bound preview
-- intents. The intent is a narrowly scoped confirmation receipt, not a workflow.
ALTER TABLE app.staff_roles
  ADD COLUMN edit_revision integer NOT NULL DEFAULT 1,
  ADD CONSTRAINT staff_roles_edit_revision_check CHECK (edit_revision > 0);

CREATE TABLE private.staff_role_edit_intents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES app.staff_roles(id) ON DELETE CASCADE,
  actor_auth_user_id uuid NOT NULL,
  source_revision integer NOT NULL CHECK (source_revision > 0),
  proposed_permissions text[] NOT NULL,
  impact_snapshot jsonb NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '10 minutes'),
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (organization_id, role_id)
    REFERENCES app.staff_roles(organization_id, id) ON DELETE CASCADE
);
CREATE INDEX staff_role_edit_intents_expiry_idx
  ON private.staff_role_edit_intents (expires_at) WHERE consumed_at IS NULL;

ALTER TABLE private.staff_role_edit_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.staff_role_edit_intents FORCE ROW LEVEL SECURITY;
GRANT SELECT ON private.staff_role_edit_intents TO gymtrack_runtime;
GRANT INSERT (id, organization_id, role_id, actor_auth_user_id, source_revision,
  proposed_permissions, impact_snapshot)
  ON private.staff_role_edit_intents TO gymtrack_runtime;
GRANT UPDATE (consumed_at) ON private.staff_role_edit_intents TO gymtrack_runtime;
GRANT UPDATE (edit_revision) ON app.staff_roles TO gymtrack_runtime;
GRANT DELETE ON app.staff_role_permissions TO gymtrack_runtime;
GRANT INSERT (staff_role_id, permission_key) ON app.staff_role_permissions TO gymtrack_runtime;

CREATE POLICY staff_roles_owner_revision_update ON app.staff_roles
  FOR UPDATE TO gymtrack_runtime USING (
    EXISTS (SELECT 1 FROM app.staff_memberships m
      JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = staff_roles.organization_id
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL AND m.role = 'owner' AND o.status = 'active'))
  WITH CHECK (
    EXISTS (SELECT 1 FROM app.staff_memberships m
      JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = staff_roles.organization_id
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL AND m.role = 'owner' AND o.status = 'active'));

CREATE POLICY staff_role_permissions_owner_edit_delete ON app.staff_role_permissions
  FOR DELETE TO gymtrack_runtime USING (
    EXISTS (SELECT 1 FROM app.staff_roles r
      JOIN app.staff_memberships m ON m.organization_id = r.organization_id
      WHERE r.id = staff_role_permissions.staff_role_id
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL AND m.role = 'owner'
        AND EXISTS (SELECT 1 FROM app.organizations o
          WHERE o.id = r.organization_id AND o.status = 'active')));
CREATE POLICY staff_role_permissions_owner_edit_insert ON app.staff_role_permissions
  FOR INSERT TO gymtrack_runtime WITH CHECK (
    EXISTS (SELECT 1 FROM app.staff_roles r
      JOIN app.staff_memberships m ON m.organization_id = r.organization_id
      WHERE r.id = staff_role_permissions.staff_role_id
        AND r.created_at <> transaction_timestamp()
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL AND m.role = 'owner'
        AND EXISTS (SELECT 1 FROM app.organizations o
          WHERE o.id = r.organization_id AND o.status = 'active')));

CREATE POLICY staff_role_edit_intents_owner_select ON private.staff_role_edit_intents
  FOR SELECT TO gymtrack_runtime USING (
    staff_role_edit_intents.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM app.staff_memberships m
      WHERE m.organization_id = staff_role_edit_intents.organization_id AND m.auth_user_id = staff_role_edit_intents.actor_auth_user_id
        AND m.revoked_at IS NULL AND m.role = 'owner'));
CREATE POLICY staff_role_edit_intents_owner_insert ON private.staff_role_edit_intents
  FOR INSERT TO gymtrack_runtime WITH CHECK (
    staff_role_edit_intents.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM app.staff_memberships m
      JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = staff_role_edit_intents.organization_id AND m.auth_user_id = staff_role_edit_intents.actor_auth_user_id
        AND m.revoked_at IS NULL AND m.role = 'owner' AND o.status = 'active'));
CREATE POLICY staff_role_edit_intents_owner_update ON private.staff_role_edit_intents
  FOR UPDATE TO gymtrack_runtime USING (
    staff_role_edit_intents.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND consumed_at IS NULL)
  WITH CHECK (staff_role_edit_intents.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid);

COMMIT;
