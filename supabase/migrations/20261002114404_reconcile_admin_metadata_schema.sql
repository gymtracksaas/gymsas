-- GYM-21 — reconcile pre-applied Admin Lite database foundation.
-- Forward-only, idempotent, data-preserving. Accepts both a clean database
-- upgraded through 20261001100914 and the documented DEV transitional state
-- where part of this schema was applied out-of-band. Existing rows, owners,
-- constraints and indexes are preserved. Incompatible existing shapes fail
-- closed instead of being silently adopted.
BEGIN;

-- ============================================================
-- PRIVATE SCHEMA
-- ============================================================

CREATE SCHEMA IF NOT EXISTS private;

REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated, service_role;
GRANT USAGE ON SCHEMA private TO gymtrack_runtime;
REVOKE CREATE ON SCHEMA private FROM gymtrack_runtime;


-- ============================================================
-- SHAPE ASSERTION HELPERS (session-scoped)
-- ============================================================

DROP FUNCTION IF EXISTS pg_temp.assert_columns(regclass, text[]);
CREATE FUNCTION pg_temp.assert_columns(rel regclass, expected text[])
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  actual text[];
  want text[];
BEGIN
  SELECT array_agg(a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull
    ORDER BY a.attname)
    INTO actual
    FROM pg_attribute a
    WHERE a.attrelid = rel AND a.attnum > 0 AND NOT a.attisdropped;
  SELECT array_agg(e ORDER BY split_part(e, ' ', 1)) INTO want FROM unnest(expected) e;
  IF actual IS DISTINCT FROM want THEN
    RAISE EXCEPTION 'Incompatible columns on %: actual %, expected %', rel, actual, want;
  END IF;
END
$fn$;

DROP FUNCTION IF EXISTS pg_temp.assert_constraints(regclass, text[]);
CREATE FUNCTION pg_temp.assert_constraints(rel regclass, expected text[])
RETURNS void LANGUAGE plpgsql AS $fn$
DECLARE
  missing text;
BEGIN
  SELECT string_agg(e, ', ') INTO missing FROM unnest(expected) e
    WHERE NOT EXISTS (SELECT 1 FROM pg_constraint p WHERE p.conrelid = rel AND p.conname = e);
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Missing constraints on %: %', rel, missing;
  END IF;
END
$fn$;


-- ============================================================
-- ORGANIZATION LIFECYCLE
-- ============================================================

DO $do$
DECLARE
  status_type text;
  bad_values bigint;
BEGIN
  SELECT format_type(a.atttypid, a.atttypmod) INTO status_type
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'app' AND c.relname = 'organizations'
      AND a.attname = 'status' AND NOT a.attisdropped;

  IF status_type IS NULL THEN
    ALTER TABLE app.organizations ADD COLUMN status varchar(20);
  ELSIF status_type <> 'character varying(20)' THEN
    RAISE EXCEPTION 'app.organizations.status has incompatible type %, expected character varying(20)', status_type;
  END IF;

  SELECT count(*) INTO bad_values FROM app.organizations
    WHERE status IS NOT NULL AND status NOT IN ('provisioning', 'active', 'suspended');
  IF bad_values > 0 THEN
    RAISE EXCEPTION 'app.organizations.status contains % unexpected value(s)', bad_values;
  END IF;

  -- Only NULLs are reconciled; existing non-null lifecycle values survive.
  UPDATE app.organizations SET status = 'active' WHERE status IS NULL;
END
$do$;

ALTER TABLE app.organizations ALTER COLUMN status SET DEFAULT 'provisioning';
ALTER TABLE app.organizations ALTER COLUMN status SET NOT NULL;

ALTER TABLE app.organizations DROP CONSTRAINT IF EXISTS organizations_status_check;
ALTER TABLE app.organizations ADD CONSTRAINT organizations_status_check
  CHECK (status IN ('provisioning', 'active', 'suspended'));


-- ============================================================
-- PRIVATE TABLES
-- ============================================================

CREATE TABLE IF NOT EXISTS private.platform_admins (
  auth_user_id uuid PRIMARY KEY REFERENCES auth.users(id),
  granted_at timestamptz NOT NULL DEFAULT now(),
  granted_by_auth_user_id uuid REFERENCES auth.users(id),
  revoked_at timestamptz,
  revoked_by_auth_user_id uuid REFERENCES auth.users(id)
);

CREATE TABLE IF NOT EXISTS private.staff_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organizations(id),
  target_email varchar(255) NOT NULL,
  target_role text NOT NULL,
  token_hash text NOT NULL,
  issued_by_auth_user_id uuid NOT NULL REFERENCES auth.users(id),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_invitations_target_role_check CHECK (target_role IN ('owner', 'manager')),
  CONSTRAINT staff_invitations_email_normalized_check CHECK (target_email = lower(btrim(target_email)))
);

CREATE TABLE IF NOT EXISTS private.audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL,
  actor_auth_user_id uuid REFERENCES auth.users(id),
  organization_id uuid REFERENCES app.organizations(id),
  resource_type text,
  resource_id uuid,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS staff_invitations_token_hash_uidx ON private.staff_invitations(token_hash);
CREATE INDEX IF NOT EXISTS staff_invitations_organization_idx ON private.staff_invitations(organization_id);
CREATE INDEX IF NOT EXISTS staff_invitations_target_email_idx ON private.staff_invitations(target_email);
CREATE INDEX IF NOT EXISTS audit_events_organization_idx ON private.audit_events(organization_id);
CREATE INDEX IF NOT EXISTS audit_events_actor_idx ON private.audit_events(actor_auth_user_id);
CREATE INDEX IF NOT EXISTS audit_events_event_type_idx ON private.audit_events(event_type);

DO $do$
BEGIN
  PERFORM pg_temp.assert_columns('private.platform_admins'::regclass, ARRAY[
    'auth_user_id uuid true', 'granted_at timestamp with time zone true',
    'granted_by_auth_user_id uuid false', 'revoked_at timestamp with time zone false',
    'revoked_by_auth_user_id uuid false']);
  PERFORM pg_temp.assert_columns('private.staff_invitations'::regclass, ARRAY[
    'id uuid true', 'organization_id uuid true', 'target_email character varying(255) true',
    'target_role text true', 'token_hash text true', 'issued_by_auth_user_id uuid true',
    'expires_at timestamp with time zone true', 'consumed_at timestamp with time zone false',
    'revoked_at timestamp with time zone false', 'created_at timestamp with time zone true',
    'updated_at timestamp with time zone true']);
  PERFORM pg_temp.assert_columns('private.audit_events'::regclass, ARRAY[
    'id uuid true', 'event_type text true', 'actor_auth_user_id uuid false',
    'organization_id uuid false', 'resource_type text false', 'resource_id uuid false',
    'metadata jsonb true', 'created_at timestamp with time zone true']);
  PERFORM pg_temp.assert_constraints('private.platform_admins'::regclass, ARRAY[
    'platform_admins_pkey', 'platform_admins_auth_user_id_fkey',
    'platform_admins_granted_by_auth_user_id_fkey', 'platform_admins_revoked_by_auth_user_id_fkey']);
  PERFORM pg_temp.assert_constraints('private.staff_invitations'::regclass, ARRAY[
    'staff_invitations_pkey', 'staff_invitations_organization_id_fkey',
    'staff_invitations_issued_by_auth_user_id_fkey',
    'staff_invitations_target_role_check', 'staff_invitations_email_normalized_check']);
  PERFORM pg_temp.assert_constraints('private.audit_events'::regclass, ARRAY[
    'audit_events_pkey', 'audit_events_actor_auth_user_id_fkey',
    'audit_events_organization_id_fkey']);
END
$do$;

ALTER TABLE private.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.platform_admins FORCE ROW LEVEL SECURITY;
ALTER TABLE private.staff_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.staff_invitations FORCE ROW LEVEL SECURITY;
ALTER TABLE private.audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.audit_events FORCE ROW LEVEL SECURITY;


-- ============================================================
-- PRIVATE POLICIES
-- ============================================================

DROP POLICY IF EXISTS platform_admins_self_select ON private.platform_admins;
CREATE POLICY platform_admins_self_select ON private.platform_admins
  FOR SELECT TO gymtrack_runtime
  USING (auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND revoked_at IS NULL);

DROP POLICY IF EXISTS audit_events_insert ON private.audit_events;
CREATE POLICY audit_events_insert ON private.audit_events
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid);


-- ============================================================
-- ADMIN APP POLICIES
-- ============================================================

DROP POLICY IF EXISTS admin_organizations_select ON app.organizations;
CREATE POLICY admin_organizations_select ON app.organizations
  FOR SELECT TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND pa.revoked_at IS NULL));

DROP POLICY IF EXISTS admin_organizations_insert ON app.organizations;
CREATE POLICY admin_organizations_insert ON app.organizations
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (status = 'provisioning' AND EXISTS (SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND pa.revoked_at IS NULL));

DROP POLICY IF EXISTS admin_organizations_update ON app.organizations;
CREATE POLICY admin_organizations_update ON app.organizations
  FOR UPDATE TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND pa.revoked_at IS NULL))
  WITH CHECK (EXISTS (SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND pa.revoked_at IS NULL));

DROP POLICY IF EXISTS admin_sites_select ON app.sites;
CREATE POLICY admin_sites_select ON app.sites
  FOR SELECT TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND pa.revoked_at IS NULL));

DROP POLICY IF EXISTS admin_sites_insert ON app.sites;
CREATE POLICY admin_sites_insert ON app.sites
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (EXISTS (SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND pa.revoked_at IS NULL));

DROP POLICY IF EXISTS admin_sites_update ON app.sites;
CREATE POLICY admin_sites_update ON app.sites
  FOR UPDATE TO gymtrack_runtime
  USING (EXISTS (SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND pa.revoked_at IS NULL))
  WITH CHECK (EXISTS (SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND pa.revoked_at IS NULL));


-- ============================================================
-- RUNTIME PRIVILEGES (canonical, reconciled)
-- ============================================================

-- Clear table-level and column-level grants first so the final ACLs are exact.
DO $do$
DECLARE
  rel regclass;
  cols text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['app.organizations'::regclass, 'app.sites'::regclass,
    'app.staff_memberships'::regclass, 'app.site_assignments'::regclass,
    'private.platform_admins'::regclass, 'private.staff_invitations'::regclass,
    'private.audit_events'::regclass]
  LOOP
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO cols
      FROM pg_attribute WHERE attrelid = rel AND attnum > 0 AND NOT attisdropped;
    IF cols IS NOT NULL THEN
      EXECUTE format('REVOKE SELECT (%1$s), INSERT (%1$s), UPDATE (%1$s), REFERENCES (%1$s) ON %2$s FROM gymtrack_runtime',
        cols, rel);
    END IF;
    EXECUTE format('REVOKE ALL ON %s FROM gymtrack_runtime', rel);
  END LOOP;
END
$do$;

GRANT SELECT, INSERT ON app.organizations TO gymtrack_runtime;
GRANT UPDATE (name, phone, email, currency, timezone, updated_at) ON app.organizations TO gymtrack_runtime;

GRANT SELECT, INSERT ON app.sites TO gymtrack_runtime;
GRANT UPDATE (name, timezone, updated_at) ON app.sites TO gymtrack_runtime;

GRANT SELECT ON app.staff_memberships TO gymtrack_runtime;
GRANT SELECT ON app.site_assignments TO gymtrack_runtime;

GRANT SELECT ON private.platform_admins TO gymtrack_runtime;
GRANT INSERT ON private.audit_events TO gymtrack_runtime;

-- No DELETE anywhere; no table-level UPDATE; no staff invitation access.
REVOKE DELETE ON app.organizations, app.sites FROM gymtrack_runtime;
REVOKE UPDATE, DELETE ON private.audit_events FROM gymtrack_runtime;

-- Broad roles never receive private access.
REVOKE ALL ON private.platform_admins FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON private.staff_invitations FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON private.audit_events FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
