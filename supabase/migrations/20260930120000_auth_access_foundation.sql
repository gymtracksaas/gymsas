-- Auth access foundation: app.organizations, app.sites, app.staff_memberships, app.site_assignments.
--
-- Forward-only reconciliation of prior history (never edit historical migrations):
--   * app.organizations already exists        -> no-op for that step.
--   * app_private.organizations exists        -> moved to app (preserves IDs/data, carries RLS settings).
--   * public.organizations exists (pre-secure replay state) -> moved to app.
--   * none exists (fresh DB)                  -> created from scratch.
-- Gymtrack Wave 1 depends on Supabase Auth: the migration FAILS FAST when
-- auth.users is absent instead of silently creating a weaker schema.
-- RLS is ensured ON for app.organizations; no policies are added here (later wave).

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA IF NOT EXISTS app;

-- 1. Reconcile organizations into the app schema.
DO $$
BEGIN
  IF to_regclass('app.organizations') IS NULL THEN
    IF to_regclass('app_private.organizations') IS NOT NULL THEN
      ALTER TABLE app_private.organizations SET SCHEMA app;
    ELSIF to_regclass('public.organizations') IS NOT NULL THEN
      ALTER TABLE public.organizations SET SCHEMA app;
    ELSE
      CREATE TABLE app.organizations (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        name varchar(150) NOT NULL,
        slug varchar(100) NOT NULL UNIQUE,
        phone varchar(30),
        email varchar(255),
        currency varchar(3) NOT NULL DEFAULT 'MAD',
        timezone varchar(50) NOT NULL DEFAULT 'Africa/Casablanca',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
    END IF;
  END IF;
END;
$$;

-- Preserve the RLS posture of the reconciled table; no policy matrix is built here.
ALTER TABLE app.organizations ENABLE ROW LEVEL SECURITY;

-- 2. Sites belonging to an organization.
CREATE TABLE IF NOT EXISTS app.sites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE CASCADE,
  name varchar(150) NOT NULL,
  timezone varchar(50) NOT NULL DEFAULT 'Africa/Casablanca',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sites_org_id_key UNIQUE (organization_id, id)
);

CREATE INDEX IF NOT EXISTS sites_organization_id_idx ON app.sites (organization_id);

-- 3. Staff memberships: exactly one active owner per organization.
CREATE TABLE IF NOT EXISTS app.staff_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE CASCADE,
  auth_user_id uuid NOT NULL,
  role text NOT NULL CONSTRAINT staff_memberships_role_check CHECK (role IN ('owner', 'manager')),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT staff_memberships_org_id_key UNIQUE (organization_id, id)
);

-- Staff memberships require Supabase Auth identity: fail fast when
-- auth.users is absent rather than creating memberships without integrity.
DO $$
BEGIN
  IF to_regclass('auth.users') IS NULL THEN
    RAISE EXCEPTION
      'auth.users is required for Gymtrack staff membership';
  END IF;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'staff_memberships_auth_user_id_fkey'
  ) THEN
    ALTER TABLE app.staff_memberships
      ADD CONSTRAINT staff_memberships_auth_user_id_fkey
      FOREIGN KEY (auth_user_id) REFERENCES auth.users(id) ON DELETE CASCADE;
  END IF;
END;
$$;

COMMENT ON COLUMN app.staff_memberships.auth_user_id IS
  'Supabase Auth user id (auth.users.id); FK to auth.users is mandatory.';

CREATE UNIQUE INDEX IF NOT EXISTS staff_memberships_active_member_uidx
  ON app.staff_memberships (organization_id, auth_user_id) WHERE revoked_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS staff_memberships_single_active_owner_uidx
  ON app.staff_memberships (organization_id) WHERE role = 'owner' AND revoked_at IS NULL;

-- 4. Site assignments scoped to one organization via composite FKs.
CREATE TABLE IF NOT EXISTS app.site_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  staff_membership_id uuid NOT NULL,
  site_id uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  CONSTRAINT site_assignments_membership_fk
    FOREIGN KEY (organization_id, staff_membership_id)
    REFERENCES app.staff_memberships (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT site_assignments_site_fk
    FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites (organization_id, id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS site_assignments_active_uidx
  ON app.site_assignments (staff_membership_id, site_id) WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS site_assignments_org_site_idx
  ON app.site_assignments (organization_id, site_id);

CREATE INDEX IF NOT EXISTS site_assignments_org_membership_idx
  ON app.site_assignments (organization_id, staff_membership_id);

COMMIT;
