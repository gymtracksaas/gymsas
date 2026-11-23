BEGIN;

CREATE INDEX IF NOT EXISTS staff_memberships_active_auth_user_idx
  ON app.staff_memberships (auth_user_id)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS organizations_name_id_idx
  ON app.organizations (name, id);

COMMIT;
