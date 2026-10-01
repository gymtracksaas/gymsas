-- GYM-21 — Admin Lite database foundation
-- Forward-only migration.
-- Existing organizations/sites/staff memberships/site assignments are preserved.

BEGIN;

-- ============================================================
-- PRIVATE SCHEMA
-- ============================================================

CREATE SCHEMA IF NOT EXISTS private;

REVOKE ALL ON SCHEMA private FROM PUBLIC;
REVOKE ALL ON SCHEMA private FROM anon;
REVOKE ALL ON SCHEMA private FROM authenticated;
REVOKE ALL ON SCHEMA private FROM service_role;

GRANT USAGE ON SCHEMA private TO gymtrack_runtime;


-- ============================================================
-- ORGANIZATION LIFECYCLE
-- ============================================================

ALTER TABLE app.organizations
ADD COLUMN status varchar(20);

UPDATE app.organizations
SET status = 'active'
WHERE status IS NULL;

ALTER TABLE app.organizations
ALTER COLUMN status
SET DEFAULT 'provisioning';

ALTER TABLE app.organizations
ADD CONSTRAINT organizations_status_check
CHECK (
  status IN (
    'provisioning',
    'active',
    'suspended'
  )
);

ALTER TABLE app.organizations
ALTER COLUMN status
SET NOT NULL;


-- ============================================================
-- PLATFORM ADMINS
-- ============================================================

CREATE TABLE private.platform_admins (
  auth_user_id uuid PRIMARY KEY
    REFERENCES auth.users(id),

  granted_at timestamptz
    NOT NULL
    DEFAULT now(),

  granted_by_auth_user_id uuid
    REFERENCES auth.users(id),

  revoked_at timestamptz,

  revoked_by_auth_user_id uuid
    REFERENCES auth.users(id)
);

ALTER TABLE private.platform_admins
ENABLE ROW LEVEL SECURITY;

ALTER TABLE private.platform_admins
FORCE ROW LEVEL SECURITY;

REVOKE ALL
ON private.platform_admins
FROM PUBLIC, anon, authenticated, service_role;

GRANT SELECT
ON private.platform_admins
TO gymtrack_runtime;

CREATE POLICY platform_admins_self_select
ON private.platform_admins
FOR SELECT
TO gymtrack_runtime
USING (
  auth_user_id =
    NULLIF(
      current_setting(
        'gymtrack.auth_user_id',
        true
      ),
      ''
    )::uuid
  AND revoked_at IS NULL
);


-- ============================================================
-- STAFF INVITATIONS
-- ============================================================

CREATE TABLE private.staff_invitations (
  id uuid PRIMARY KEY
    DEFAULT gen_random_uuid(),

  organization_id uuid
    NOT NULL
    REFERENCES app.organizations(id),

  target_email varchar(255)
    NOT NULL,

  target_role text
    NOT NULL,

  token_hash text
    NOT NULL,

  issued_by_auth_user_id uuid
    NOT NULL
    REFERENCES auth.users(id),

  expires_at timestamptz
    NOT NULL,

  consumed_at timestamptz,

  revoked_at timestamptz,

  created_at timestamptz
    NOT NULL
    DEFAULT now(),

  updated_at timestamptz
    NOT NULL
    DEFAULT now(),

  CONSTRAINT staff_invitations_target_role_check
    CHECK (
      target_role IN (
        'owner',
        'manager'
      )
    ),

  CONSTRAINT staff_invitations_email_normalized_check
    CHECK (
      target_email =
        lower(
          btrim(target_email)
        )
    )
);

CREATE UNIQUE INDEX staff_invitations_token_hash_uidx
ON private.staff_invitations(token_hash);

CREATE INDEX staff_invitations_organization_idx
ON private.staff_invitations(organization_id);

CREATE INDEX staff_invitations_target_email_idx
ON private.staff_invitations(target_email);

ALTER TABLE private.staff_invitations
ENABLE ROW LEVEL SECURITY;

ALTER TABLE private.staff_invitations
FORCE ROW LEVEL SECURITY;

REVOKE ALL
ON private.staff_invitations
FROM PUBLIC, anon, authenticated, service_role;

-- No runtime invitation permissions yet.
-- A later invitation-flow ticket can add only the required operations.


-- ============================================================
-- AUDIT EVENTS
-- ============================================================

CREATE TABLE private.audit_events (
  id uuid PRIMARY KEY
    DEFAULT gen_random_uuid(),

  event_type text
    NOT NULL,

  actor_auth_user_id uuid
    REFERENCES auth.users(id),

  organization_id uuid
    REFERENCES app.organizations(id),

  resource_type text,

  resource_id uuid,

  metadata jsonb
    NOT NULL
    DEFAULT '{}'::jsonb,

  created_at timestamptz
    NOT NULL
    DEFAULT now()
);

CREATE INDEX audit_events_organization_idx
ON private.audit_events(organization_id);

CREATE INDEX audit_events_actor_idx
ON private.audit_events(actor_auth_user_id);

CREATE INDEX audit_events_event_type_idx
ON private.audit_events(event_type);

ALTER TABLE private.audit_events
ENABLE ROW LEVEL SECURITY;

ALTER TABLE private.audit_events
FORCE ROW LEVEL SECURITY;

REVOKE ALL
ON private.audit_events
FROM PUBLIC, anon, authenticated, service_role;

-- Runtime can append privileged audit records.
-- It cannot mutate or delete historical events.

GRANT INSERT
ON private.audit_events
TO gymtrack_runtime;

CREATE POLICY audit_events_insert
ON private.audit_events
FOR INSERT
TO gymtrack_runtime
WITH CHECK (
  actor_auth_user_id =
    NULLIF(
      current_setting(
        'gymtrack.auth_user_id',
        true
      ),
      ''
    )::uuid
);


-- ============================================================
-- PLATFORM ADMIN ORGANIZATION ACCESS
-- ============================================================

CREATE POLICY admin_organizations_select
ON app.organizations
FOR SELECT
TO gymtrack_runtime
USING (
  EXISTS (
    SELECT 1
    FROM private.platform_admins pa
    WHERE
      pa.auth_user_id =
        NULLIF(
          current_setting(
            'gymtrack.auth_user_id',
            true
          ),
          ''
        )::uuid
      AND pa.revoked_at IS NULL
  )
);

CREATE POLICY admin_organizations_insert
ON app.organizations
FOR INSERT
TO gymtrack_runtime
WITH CHECK (
  status = 'provisioning'
  AND EXISTS (
    SELECT 1
    FROM private.platform_admins pa
    WHERE
      pa.auth_user_id =
        NULLIF(
          current_setting(
            'gymtrack.auth_user_id',
            true
          ),
          ''
        )::uuid
      AND pa.revoked_at IS NULL
  )
);

CREATE POLICY admin_organizations_update
ON app.organizations
FOR UPDATE
TO gymtrack_runtime
USING (
  EXISTS (
    SELECT 1
    FROM private.platform_admins pa
    WHERE
      pa.auth_user_id =
        NULLIF(
          current_setting(
            'gymtrack.auth_user_id',
            true
          ),
          ''
        )::uuid
      AND pa.revoked_at IS NULL
  )
)
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM private.platform_admins pa
    WHERE
      pa.auth_user_id =
        NULLIF(
          current_setting(
            'gymtrack.auth_user_id',
            true
          ),
          ''
        )::uuid
      AND pa.revoked_at IS NULL
  )
);


-- ============================================================
-- PLATFORM ADMIN SITE ACCESS
-- ============================================================

CREATE POLICY admin_sites_select
ON app.sites
FOR SELECT
TO gymtrack_runtime
USING (
  EXISTS (
    SELECT 1
    FROM private.platform_admins pa
    WHERE
      pa.auth_user_id =
        NULLIF(
          current_setting(
            'gymtrack.auth_user_id',
            true
          ),
          ''
        )::uuid
      AND pa.revoked_at IS NULL
  )
);

CREATE POLICY admin_sites_insert
ON app.sites
FOR INSERT
TO gymtrack_runtime
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM private.platform_admins pa
    WHERE
      pa.auth_user_id =
        NULLIF(
          current_setting(
            'gymtrack.auth_user_id',
            true
          ),
          ''
        )::uuid
      AND pa.revoked_at IS NULL
  )
);

CREATE POLICY admin_sites_update
ON app.sites
FOR UPDATE
TO gymtrack_runtime
USING (
  EXISTS (
    SELECT 1
    FROM private.platform_admins pa
    WHERE
      pa.auth_user_id =
        NULLIF(
          current_setting(
            'gymtrack.auth_user_id',
            true
          ),
          ''
        )::uuid
      AND pa.revoked_at IS NULL
  )
)
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM private.platform_admins pa
    WHERE
      pa.auth_user_id =
        NULLIF(
          current_setting(
            'gymtrack.auth_user_id',
            true
          ),
          ''
        )::uuid
      AND pa.revoked_at IS NULL
  )
);


-- ============================================================
-- NARROW RUNTIME WRITE PRIVILEGES
-- ============================================================

GRANT INSERT
ON app.organizations
TO gymtrack_runtime;

GRANT INSERT
ON app.sites
TO gymtrack_runtime;

GRANT UPDATE (
  name,
  phone,
  email,
  currency,
  timezone,
  updated_at
)
ON app.organizations
TO gymtrack_runtime;

GRANT UPDATE (
  name,
  timezone,
  updated_at
)
ON app.sites
TO gymtrack_runtime;

-- Explicitly ensure no DELETE access.

REVOKE DELETE
ON app.organizations
FROM gymtrack_runtime;

REVOKE DELETE
ON app.sites
FROM gymtrack_runtime;

REVOKE UPDATE, DELETE
ON private.audit_events
FROM gymtrack_runtime;

COMMIT;