-- Context reads only. Login/password provisioning belongs to runtime configuration.
BEGIN;

-- Refuse to adopt an unexpected pre-existing role or policies.
CREATE ROLE gymtrack_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB
  NOCREATEROLE NOREPLICATION NOINHERIT;

REVOKE ALL ON SCHEMA app, app_private FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE app.organizations, app.sites, app.staff_memberships,
  app.site_assignments FROM PUBLIC, anon, authenticated, service_role;

-- Table-level REVOKE does not remove historical column grants.
DO $$
DECLARE
  business_table regclass;
  column_names text;
BEGIN
  FOREACH business_table IN ARRAY ARRAY['app.organizations'::regclass,
    'app.sites'::regclass, 'app.staff_memberships'::regclass,
    'app.site_assignments'::regclass]
  LOOP
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum)
      INTO column_names FROM pg_attribute
      WHERE attrelid = business_table AND attnum > 0 AND NOT attisdropped;
    EXECUTE format('REVOKE SELECT (%1$s), INSERT (%1$s), UPDATE (%1$s), REFERENCES (%1$s) ON %2$s FROM PUBLIC, anon, authenticated, service_role',
      column_names, business_table);
    IF EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = business_table) THEN
      RAISE EXCEPTION 'Unexpected existing business policy; review catalog drift';
    END IF;
  END LOOP;
END;
$$;

GRANT USAGE ON SCHEMA app TO gymtrack_runtime;
GRANT SELECT ON TABLE app.organizations, app.sites, app.staff_memberships,
  app.site_assignments TO gymtrack_runtime;

ALTER TABLE app.organizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.organizations FORCE ROW LEVEL SECURITY;
ALTER TABLE app.staff_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.staff_memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE app.site_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.site_assignments FORCE ROW LEVEL SECURITY;
ALTER TABLE app.sites ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.sites FORCE ROW LEVEL SECURITY;

-- The API binds verified JWT sub to a transaction-local setting. Empty/missing
-- settings deny rows. No security-definer helpers or recursive policy paths.
CREATE POLICY context_memberships_select ON app.staff_memberships
  FOR SELECT TO gymtrack_runtime
  USING (auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND revoked_at IS NULL);

CREATE POLICY context_organizations_select ON app.organizations
  FOR SELECT TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM app.staff_memberships m
    WHERE m.organization_id = organizations.id));

CREATE POLICY context_assignments_select ON app.site_assignments
  FOR SELECT TO gymtrack_runtime
  USING (revoked_at IS NULL AND EXISTS (SELECT 1 FROM app.staff_memberships m
    WHERE m.id = site_assignments.staff_membership_id
      AND m.organization_id = site_assignments.organization_id));

CREATE POLICY context_sites_select ON app.sites
  FOR SELECT TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM app.staff_memberships m
    WHERE m.organization_id = sites.organization_id
      AND (m.role = 'owner' OR (m.role = 'manager' AND EXISTS (
        SELECT 1 FROM app.site_assignments a
        WHERE a.staff_membership_id = m.id
          AND a.organization_id = sites.organization_id AND a.site_id = sites.id)))));

COMMIT;
