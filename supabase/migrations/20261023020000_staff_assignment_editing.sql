-- GYM-89 — Owner replaces one employee's custom role and complete site set.
-- A dedicated assignment revision is the concurrency counter; it is not the
-- role catalogue version and not created_at. The preview intent binds the
-- reviewed membership revision and the reviewed role-permission state.
BEGIN;

ALTER TABLE app.staff_memberships
  ADD COLUMN assignment_revision integer NOT NULL DEFAULT 1,
  ADD CONSTRAINT staff_memberships_assignment_revision_check
    CHECK (assignment_revision > 0);

CREATE TABLE private.staff_assignment_edit_intents (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES app.organizations(id),
  staff_membership_id uuid NOT NULL,
  actor_auth_user_id uuid NOT NULL,
  source_revision integer NOT NULL CHECK (source_revision > 0),
  custom_role_id uuid NOT NULL,
  site_ids uuid[] NOT NULL,
  role_permission_fingerprint text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (clock_timestamp() + interval '10 minutes'),
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (organization_id, staff_membership_id)
    REFERENCES app.staff_memberships(organization_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organization_id, custom_role_id)
    REFERENCES app.staff_roles(organization_id, id) ON DELETE RESTRICT
);
CREATE INDEX staff_assignment_edit_intents_expiry_idx
  ON private.staff_assignment_edit_intents (expires_at) WHERE consumed_at IS NULL;

ALTER TABLE private.staff_assignment_edit_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.staff_assignment_edit_intents FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.staff_assignment_edit_intents
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (id, organization_id, staff_membership_id, actor_auth_user_id,
  source_revision, custom_role_id, site_ids, role_permission_fingerprint,
  expires_at, consumed_at, created_at)
  ON private.staff_assignment_edit_intents TO gymtrack_runtime;
GRANT INSERT (id, organization_id, staff_membership_id, actor_auth_user_id,
  source_revision, custom_role_id, site_ids, role_permission_fingerprint)
  ON private.staff_assignment_edit_intents TO gymtrack_runtime;
GRANT UPDATE (consumed_at) ON private.staff_assignment_edit_intents TO gymtrack_runtime;

-- The membership edit needs exactly two columns. The identity columns, the
-- legacy role and revoked_at stay outside this grant.
GRANT UPDATE (custom_role_id, assignment_revision)
  ON app.staff_memberships TO gymtrack_runtime;
-- Removing a site grant is a one-way revoked_at write; no row is deleted and
-- the historical assignment is preserved.
GRANT UPDATE (revoked_at) ON app.site_assignments TO gymtrack_runtime;

-- No subquery reaches back to staff_memberships from this policy (PostgreSQL
-- rejects a policy on a relation that recursively reads itself). The
-- transaction-scoped organization is bound by the trusted API only after it
-- resolved a live Owner; the row predicates keep the protected Owner and any
-- revoked target out of reach.
CREATE POLICY owner_staff_assignment_update ON app.staff_memberships
  FOR UPDATE TO gymtrack_runtime
  USING (
    organization_id = NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND role IS DISTINCT FROM 'owner'
    AND revoked_at IS NULL
    AND NULLIF(current_setting('gymtrack.auth_user_id', true), '') IS NOT NULL
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND role IS DISTINCT FROM 'owner'
    AND revoked_at IS NULL
  );

-- Revoked assignments stay visible to the staff-administration scope; the
-- generic policy hides them, and a revoked row must remain reconcilable.
CREATE POLICY owner_staff_assignment_site_select ON app.site_assignments
  FOR SELECT TO gymtrack_runtime USING (
    organization_id = NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND NULLIF(current_setting('gymtrack.auth_user_id', true), '') IS NOT NULL
  );

CREATE POLICY owner_staff_assignment_site_revoke ON app.site_assignments
  FOR UPDATE TO gymtrack_runtime
  USING (
    organization_id = NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND revoked_at IS NULL
    AND EXISTS (SELECT 1 FROM app.staff_memberships m
      WHERE m.organization_id = site_assignments.organization_id
        AND m.id = site_assignments.staff_membership_id
        AND m.revoked_at IS NULL)
  )
  WITH CHECK (
    organization_id = NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND revoked_at IS NOT NULL
  );

CREATE POLICY staff_assignment_intents_owner_select ON private.staff_assignment_edit_intents
  FOR SELECT TO gymtrack_runtime USING (
    actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM app.staff_memberships m
      WHERE m.organization_id = staff_assignment_edit_intents.organization_id
        AND m.auth_user_id = staff_assignment_edit_intents.actor_auth_user_id
        AND m.role = 'owner' AND m.revoked_at IS NULL)
  );
CREATE POLICY staff_assignment_intents_owner_insert ON private.staff_assignment_edit_intents
  FOR INSERT TO gymtrack_runtime WITH CHECK (
    actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND organization_id = NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM app.staff_memberships m
      JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = staff_assignment_edit_intents.organization_id
        AND m.auth_user_id = staff_assignment_edit_intents.actor_auth_user_id
        AND m.role = 'owner' AND m.revoked_at IS NULL AND o.status = 'active')
  );
CREATE POLICY staff_assignment_intents_owner_update ON private.staff_assignment_edit_intents
  FOR UPDATE TO gymtrack_runtime USING (
    actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND consumed_at IS NULL
  ) WITH CHECK (
    actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
  );

COMMIT;
