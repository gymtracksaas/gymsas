-- GYM-83 — Owner-created custom-role staff with independent provenance.
-- This ledger is intentionally distinct from approval provisioning: Owner
-- authority is recorded as a live Owner action, never as a Platform Admin.
BEGIN;

ALTER TABLE app.staff_memberships ADD COLUMN display_name text;
ALTER TABLE app.staff_memberships ADD COLUMN contact_email text;

CREATE TABLE private.staff_provisioning_operations (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES app.organizations(id),
  actor_auth_user_id uuid NOT NULL,
  reserved_principal_id uuid NOT NULL,
  auth_user_id uuid,
  idempotency_key_hash text NOT NULL,
  request_fingerprint text NOT NULL,
  display_name text NOT NULL,
  contact_email text NOT NULL,
  custom_role_id uuid NOT NULL,
  site_ids uuid[] NOT NULL,
  status text NOT NULL,
  attempt integer NOT NULL DEFAULT 0,
  fence integer NOT NULL DEFAULT 0,
  lease_expires_at timestamptz,
  failure_code text,
  credential_generation integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_provisioning_actor_key UNIQUE (organization_id, actor_auth_user_id, idempotency_key_hash),
  CONSTRAINT staff_provisioning_reserved_principal_key UNIQUE (reserved_principal_id),
  CONSTRAINT staff_provisioning_auth_user_key UNIQUE (auth_user_id),
  CONSTRAINT staff_provisioning_status_check CHECK (status IN ('reserved','provider_unknown','principal_created','finalized','failed')),
  CONSTRAINT staff_provisioning_attempt_check CHECK (attempt >= 0 AND fence >= 0),
  CONSTRAINT staff_provisioning_credential_generation_check CHECK (credential_generation >= 1),
  CONSTRAINT staff_provisioning_binding_check CHECK (auth_user_id IS NULL OR auth_user_id = reserved_principal_id)
);

ALTER TABLE private.credential_gates ADD COLUMN staff_operation_id uuid
  REFERENCES private.staff_provisioning_operations(id);
ALTER TABLE private.credential_delivery_intents ADD COLUMN staff_operation_id uuid
  REFERENCES private.staff_provisioning_operations(id);

CREATE FUNCTION private.staff_email_has_membership(p_email text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE tenant uuid;
BEGIN
  tenant := NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid;
  IF tenant IS NULL OR NULLIF(current_setting('gymtrack.auth_user_id', true), '') IS NULL
    OR NOT EXISTS (SELECT 1 FROM app.staff_memberships m WHERE m.organization_id = tenant
      AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND m.role = 'owner' AND m.revoked_at IS NULL)
    OR NOT EXISTS (SELECT 1 FROM app.organizations o WHERE o.id = tenant AND o.status = 'active') THEN
    RETURN true;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM app.staff_memberships m
    LEFT JOIN auth.users u ON u.id = m.auth_user_id
    WHERE lower(m.contact_email) = lower(p_email)
      OR lower(u.email) = lower(p_email)
  );
END;
$$;
REVOKE ALL ON FUNCTION private.staff_email_has_membership(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.staff_email_has_membership(text) TO gymtrack_runtime;

ALTER TABLE private.staff_provisioning_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.staff_provisioning_operations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.staff_provisioning_operations FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT, INSERT, UPDATE ON private.staff_provisioning_operations TO gymtrack_runtime;
CREATE POLICY staff_provisioning_owner_scope ON private.staff_provisioning_operations
  FOR ALL TO gymtrack_runtime
  USING (
    actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM app.staff_memberships m
      WHERE m.organization_id = staff_provisioning_operations.organization_id
        AND m.auth_user_id = actor_auth_user_id AND m.role = 'owner' AND m.revoked_at IS NULL)
  )
  WITH CHECK (
    actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM app.staff_memberships m
      WHERE m.organization_id = staff_provisioning_operations.organization_id
        AND m.auth_user_id = actor_auth_user_id AND m.role = 'owner' AND m.revoked_at IS NULL)
    AND EXISTS (SELECT 1 FROM app.organizations o
      WHERE o.id = organization_id AND o.status = 'active')
  );
CREATE POLICY staff_provisioning_platform_admin_select ON private.staff_provisioning_operations
  FOR SELECT TO gymtrack_runtime USING (EXISTS (SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid AND pa.revoked_at IS NULL));
CREATE POLICY staff_provisioning_platform_admin_update ON private.staff_provisioning_operations
  FOR UPDATE TO gymtrack_runtime USING (EXISTS (SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid AND pa.revoked_at IS NULL))
  WITH CHECK (EXISTS (SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid AND pa.revoked_at IS NULL));

GRANT INSERT (organization_id, auth_user_id, role, custom_role_id, display_name, contact_email)
  ON app.staff_memberships TO gymtrack_runtime;
GRANT SELECT (display_name, contact_email)
  ON app.staff_memberships TO gymtrack_runtime;
GRANT INSERT (organization_id, staff_membership_id, site_id) ON app.site_assignments TO gymtrack_runtime;
CREATE POLICY owner_staff_create_membership ON app.staff_memberships
  FOR INSERT TO gymtrack_runtime WITH CHECK (
    organization_id = NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND auth_user_id IS NOT NULL AND role IS NULL AND custom_role_id IS NOT NULL
    AND revoked_at IS NULL
    AND NULLIF(current_setting('gymtrack.auth_user_id', true), '') IS NOT NULL
    AND EXISTS (SELECT 1 FROM app.staff_roles r
      WHERE r.organization_id = organization_id AND r.id = custom_role_id)
    AND EXISTS (SELECT 1 FROM app.organizations o WHERE o.id = organization_id AND o.status = 'active')
  );
CREATE POLICY owner_staff_create_site_assignment ON app.site_assignments
  FOR INSERT TO gymtrack_runtime WITH CHECK (
    organization_id = NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND NULLIF(current_setting('gymtrack.auth_user_id', true), '') IS NOT NULL
    AND EXISTS (SELECT 1 FROM app.organizations o WHERE o.id = organization_id AND o.status = 'active')
  );

CREATE POLICY credential_gates_owner_staff_insert ON private.credential_gates
  FOR INSERT TO gymtrack_runtime WITH CHECK (
    staff_operation_id IS NOT NULL AND operation_id IS NULL
    AND EXISTS (SELECT 1 FROM private.staff_provisioning_operations op
      WHERE op.id = staff_operation_id AND op.auth_user_id = auth_user_id
        AND op.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND op.organization_id = organization_id AND op.status = 'principal_created')
  );
CREATE POLICY credential_gates_owner_staff_update ON private.credential_gates
  FOR UPDATE TO gymtrack_runtime USING (
    staff_operation_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM private.staff_provisioning_operations op
      WHERE op.id = staff_operation_id
        AND op.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    )
  ) WITH CHECK (
    staff_operation_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM private.staff_provisioning_operations op
      WHERE op.id = staff_operation_id
        AND op.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    )
  );
CREATE POLICY credential_delivery_owner_staff_select ON private.credential_delivery_intents
  FOR SELECT TO gymtrack_runtime USING (
    staff_operation_id IS NOT NULL AND EXISTS (SELECT 1 FROM private.staff_provisioning_operations op
      WHERE op.id = staff_operation_id AND op.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid)
  );
CREATE POLICY credential_delivery_owner_staff_insert ON private.credential_delivery_intents
  FOR INSERT TO gymtrack_runtime WITH CHECK (
    staff_operation_id IS NOT NULL AND EXISTS (SELECT 1 FROM private.staff_provisioning_operations op
      WHERE op.id = staff_operation_id AND op.auth_user_id = auth_user_id
        AND op.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND op.organization_id = organization_id AND op.status = 'principal_created')
  );
CREATE POLICY credential_delivery_owner_staff_update ON private.credential_delivery_intents
  FOR UPDATE TO gymtrack_runtime USING (
    staff_operation_id IS NOT NULL AND EXISTS (SELECT 1 FROM private.staff_provisioning_operations op
      WHERE op.id = staff_operation_id AND op.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid)
  ) WITH CHECK (staff_operation_id IS NOT NULL);

GRANT INSERT (auth_user_id, generation, state, organization_id, staff_operation_id, issued_at, expires_at, invalid_before,
  mutation_id, mutation_kind, mutation_status, mutation_generation)
  ON private.credential_gates TO gymtrack_runtime;
GRANT SELECT (staff_operation_id) ON private.credential_gates TO gymtrack_runtime;
GRANT INSERT (id, auth_user_id, generation, organization_id, staff_operation_id, status, attempt, fence)
  ON private.credential_delivery_intents TO gymtrack_runtime;
GRANT SELECT (staff_operation_id) ON private.credential_delivery_intents TO gymtrack_runtime;
GRANT UPDATE (status, failure_code, credentials_issued_at, sent_at, updated_at)
  ON private.credential_delivery_intents TO gymtrack_runtime;

CREATE FUNCTION private.lock_staff_credential_operation_reference()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.staff_operation_id IS DISTINCT FROM OLD.staff_operation_id THEN
    RAISE EXCEPTION 'The staff credential operation reference is immutable' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.lock_staff_credential_operation_reference() FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
CREATE TRIGGER credential_gate_staff_operation_immutable BEFORE UPDATE ON private.credential_gates
  FOR EACH ROW EXECUTE FUNCTION private.lock_staff_credential_operation_reference();
CREATE TRIGGER credential_intent_staff_operation_immutable BEFORE UPDATE ON private.credential_delivery_intents
  FOR EACH ROW EXECUTE FUNCTION private.lock_staff_credential_operation_reference();

COMMIT;
