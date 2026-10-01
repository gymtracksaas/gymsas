-- Admin metadata CRUD foundation. Forward-only; existing organizations remain active.
BEGIN;

CREATE SCHEMA IF NOT EXISTS private;
ALTER TABLE app.organizations ADD COLUMN status varchar(20);
UPDATE app.organizations SET status = 'active';
ALTER TABLE app.organizations ALTER COLUMN status SET DEFAULT 'provisioning';
ALTER TABLE app.organizations ADD CONSTRAINT organizations_status_check
  CHECK (status IN ('provisioning', 'active', 'suspended'));
ALTER TABLE app.organizations ALTER COLUMN status SET NOT NULL;

CREATE TABLE private.platform_admins (
  auth_user_id uuid PRIMARY KEY REFERENCES auth.users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by_auth_user_id uuid REFERENCES auth.users(id),
  revoked_at timestamptz,
  revoked_by_auth_user_id uuid REFERENCES auth.users(id)
);
ALTER TABLE private.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.platform_admins FORCE ROW LEVEL SECURITY;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON private.platform_admins FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA private TO gymtrack_runtime;
GRANT SELECT ON private.platform_admins TO gymtrack_runtime;
CREATE POLICY platform_admins_self_select ON private.platform_admins
  FOR SELECT TO gymtrack_runtime
  USING (auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND revoked_at IS NULL);

-- Admin metadata policies are additive. They never grant customer operational data.
CREATE POLICY admin_organizations_select ON app.organizations
  FOR SELECT TO gymtrack_runtime USING (EXISTS (SELECT 1 FROM private.platform_admins));
CREATE POLICY admin_organizations_insert ON app.organizations
  FOR INSERT TO gymtrack_runtime WITH CHECK
  (EXISTS (SELECT 1 FROM private.platform_admins) AND status = 'provisioning');
CREATE POLICY admin_organizations_update ON app.organizations
  FOR UPDATE TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM private.platform_admins))
  WITH CHECK (EXISTS (SELECT 1 FROM private.platform_admins));

CREATE POLICY admin_sites_select ON app.sites
  FOR SELECT TO gymtrack_runtime USING (EXISTS (SELECT 1 FROM private.platform_admins));
CREATE POLICY admin_sites_insert ON app.sites
  FOR INSERT TO gymtrack_runtime WITH CHECK (EXISTS (SELECT 1 FROM private.platform_admins));
CREATE POLICY admin_sites_update ON app.sites
  FOR UPDATE TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM private.platform_admins))
  WITH CHECK (EXISTS (SELECT 1 FROM private.platform_admins));

GRANT INSERT ON app.organizations, app.sites TO gymtrack_runtime;
GRANT UPDATE (name, phone, email, currency, timezone, updated_at)
  ON app.organizations TO gymtrack_runtime;
GRANT UPDATE (name, timezone, updated_at) ON app.sites TO gymtrack_runtime;

COMMIT;
