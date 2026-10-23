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
  -- A profile email already recorded on any membership fails closed. An Auth
  -- identity that exists without a membership is detected by the provider's
  -- own unique-email refusal (`email_exists`), which the caller treats as a
  -- business conflict before any membership or grant is written.
  RETURN EXISTS (
    SELECT 1 FROM app.staff_memberships m
    WHERE lower(m.contact_email) = lower(p_email)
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
-- The membership INSERT policy must not subquery app.staff_memberships or any
-- relation whose own policy subqueries it: PostgreSQL detects that as infinite
-- policy recursion (the staff_roles and organizations SELECT policies both
-- read staff_memberships). Tenant role integrity is carried by the composite
-- FK (organization_id, custom_role_id) -> staff_roles(organization_id, id), and
-- this policy adds the transaction-scoped organization that the trusted API
-- binds only after it resolved a live Owner.
CREATE POLICY owner_staff_create_membership ON app.staff_memberships
  FOR INSERT TO gymtrack_runtime WITH CHECK (
    organization_id = NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND auth_user_id IS NOT NULL AND role IS NULL AND custom_role_id IS NOT NULL
    AND revoked_at IS NULL
    AND NULLIF(current_setting('gymtrack.auth_user_id', true), '') IS NOT NULL
  );
CREATE POLICY owner_staff_create_site_assignment ON app.site_assignments
  FOR INSERT TO gymtrack_runtime WITH CHECK (
    organization_id = NULLIF(current_setting('gymtrack.staff_admin_organization_id', true), '')::uuid
    AND NULLIF(current_setting('gymtrack.auth_user_id', true), '') IS NOT NULL
    AND EXISTS (SELECT 1 FROM app.organizations o
      WHERE o.id = site_assignments.organization_id AND o.status = 'active')
  );

-- The Owner's own gate stays unreadable through the generic SELECT policy; the
-- staff path only ever needs the correlation columns, and an UPDATE needs the
-- row to be visible before its UPDATE policy can admit it.
CREATE POLICY credential_gates_owner_staff_select ON private.credential_gates
  FOR SELECT TO gymtrack_runtime USING (
    staff_operation_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM private.staff_provisioning_operations op
      WHERE op.id = credential_gates.staff_operation_id
        AND op.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    )
  );
CREATE POLICY credential_gates_owner_staff_insert ON private.credential_gates
  FOR INSERT TO gymtrack_runtime WITH CHECK (
    staff_operation_id IS NOT NULL AND operation_id IS NULL
    AND EXISTS (SELECT 1 FROM private.staff_provisioning_operations op
      WHERE op.id = credential_gates.staff_operation_id
        AND op.auth_user_id = credential_gates.auth_user_id
        AND op.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND op.organization_id = credential_gates.organization_id
        AND op.status = 'principal_created')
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
      WHERE op.id = credential_delivery_intents.staff_operation_id
        AND op.auth_user_id = credential_delivery_intents.auth_user_id
        AND op.actor_auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND op.organization_id = credential_delivery_intents.organization_id
        AND op.status = 'principal_created')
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
GRANT SELECT (staff_operation_id, status) ON private.credential_delivery_intents TO gymtrack_runtime;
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

-- GYM-83 extends the credential gate transition authority with exactly one
-- case: the live Owner who started the staff operation, for the reserved
-- identity that operation created. The body is otherwise the reviewed GYM-79
-- function, reproduced here because that migration is already applied.
CREATE OR REPLACE FUNCTION private.require_credential_gate_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid;
  admin_path boolean;
  self_path boolean;
  staff_issue_path boolean;
  mutation_scope uuid;
BEGIN
  IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'The credential gate identity is immutable'
      USING ERRCODE = '42501';
  END IF;

  actor := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  admin_path := EXISTS (
    SELECT 1 FROM private.platform_admins pa
    WHERE pa.auth_user_id = actor AND pa.revoked_at IS NULL
  );
  self_path := COALESCE(actor IS NOT NULL
    AND actor = OLD.auth_user_id
    AND NULLIF(current_setting('gymtrack.credential_change_self', true), '')::uuid = OLD.auth_user_id,
    false);

  -- The Owner-created staff path owns exactly the operation it started: the
  -- operation actor, the reserved identity and the gate's staff anchor must all
  -- agree. It is not an Admin capability and it never reaches a gate created by
  -- the approval ledger.
  staff_issue_path := COALESCE(actor IS NOT NULL
    AND OLD.staff_operation_id IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM private.staff_provisioning_operations op
      WHERE op.id = OLD.staff_operation_id
        AND op.actor_auth_user_id = actor
        AND op.auth_user_id = OLD.auth_user_id), false);

  IF NOT admin_path AND NOT self_path AND NOT staff_issue_path THEN
    RAISE EXCEPTION 'Credential gate transition is not authorized'
      USING ERRCODE = '42501';
  END IF;

  mutation_scope := NULLIF(current_setting('gymtrack.credential_mutation_id', true), '')::uuid;

  -- State-preserving writes are limited to claim/outcome transitions. The row
  -- lock is the durable exclusive owner; pending and unknown never expire.
  IF NEW.state = OLD.state AND NEW.generation = OLD.generation
    AND NEW.issued_at IS NOT DISTINCT FROM OLD.issued_at
    AND NEW.expires_at IS NOT DISTINCT FROM OLD.expires_at
    AND NEW.invalid_before IS NOT DISTINCT FROM OLD.invalid_before
    AND NEW.completed_at IS NOT DISTINCT FROM OLD.completed_at
    AND NEW.revoked_at IS NOT DISTINCT FROM OLD.revoked_at THEN
    IF (OLD.mutation_id IS NULL OR OLD.mutation_status = 'rejected')
      AND NEW.mutation_id IS NOT NULL
      AND NEW.mutation_kind = (CASE WHEN self_path THEN 'password_change' ELSE 'credential_issue' END)
      AND NEW.mutation_status = 'pending'
      AND NEW.mutation_generation = OLD.generation THEN
      RETURN NEW;
    END IF;
    IF OLD.mutation_id IS NOT NULL
      AND NEW.mutation_id = OLD.mutation_id
      AND NEW.mutation_kind = OLD.mutation_kind
      AND NEW.mutation_generation = OLD.mutation_generation
      AND OLD.mutation_status = 'pending'
      AND NEW.mutation_status IN ('unknown', 'auth_updated', 'rejected') THEN
      RETURN NEW;
    END IF;
    IF OLD.mutation_id IS NOT NULL
      AND NEW.mutation_id = OLD.mutation_id
      AND NEW.mutation_kind = OLD.mutation_kind
      AND NEW.mutation_generation = OLD.mutation_generation
      AND OLD.mutation_status IN ('pending', 'unknown')
      AND NEW.mutation_status = 'auth_updated'
      AND mutation_scope = OLD.mutation_id THEN
      RETURN NEW;
    END IF;
    IF NOT self_path AND OLD.mutation_status = 'auth_updated'
      AND NEW.mutation_id IS NULL AND NEW.mutation_kind IS NULL
      AND NEW.mutation_status IS NULL AND NEW.mutation_generation IS NULL
      AND mutation_scope = OLD.mutation_id THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Illegal credential mutation transition' USING ERRCODE = '42501';
  END IF;

  -- COMPLETED is terminal for this feature: a lost credential after the first
  -- change is an ordinary provider recovery, not this rotating reissue.
  IF OLD.state = 'completed' THEN
    RAISE EXCEPTION 'A completed credential gate is terminal'
      USING ERRCODE = '42501';
  END IF;

  -- The self path is checked first: a Platform Admin whose own identity carries
  -- a gate still completes it as the gate owner, never through the Admin
  -- rotation path.
  IF self_path THEN
    IF OLD.state <> 'change_required'
      OR NEW.state <> 'completed'
      OR NEW.generation <> OLD.generation
      OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
      OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
      OR OLD.expires_at <= now()
      OR NEW.completed_at IS NULL
      OR OLD.mutation_id IS NULL
      OR OLD.mutation_kind IS DISTINCT FROM 'password_change'
      OR OLD.mutation_status IS DISTINCT FROM 'auth_updated'
      OR NEW.mutation_id IS NOT NULL
      OR NEW.mutation_kind IS NOT NULL
      OR NEW.mutation_status IS NOT NULL
      OR NEW.mutation_generation IS NOT NULL
      OR mutation_scope IS DISTINCT FROM OLD.mutation_id
      OR NEW.invalid_before < OLD.invalid_before THEN
      RAISE EXCEPTION 'The self credential transition is not a legal completion'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  -- Admin path.
  IF NEW.state = 'revoked' THEN
    IF OLD.state = 'revoked'
      OR (OLD.mutation_status IS NOT NULL
        AND OLD.mutation_status IN ('pending', 'unknown', 'auth_updated'))
      OR NEW.revoked_at IS NULL
      OR NEW.completed_at IS NOT NULL
      OR NEW.generation <> OLD.generation
      OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
      OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
      RAISE EXCEPTION 'The credential revocation is not a legal transition'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.state = 'change_required' THEN
    -- A rotation must advance exactly one generation and start a fresh window.
    IF NEW.generation <> OLD.generation + 1
      OR NEW.issued_at <= OLD.issued_at
      OR NEW.completed_at IS NOT NULL
      OR NEW.revoked_at IS NOT NULL
      OR NEW.invalid_before <> NEW.issued_at THEN
      RAISE EXCEPTION 'The credential rotation is not a legal transition'
        USING ERRCODE = '42501';
    END IF;
    IF (OLD.mutation_status IS NOT NULL
        AND OLD.mutation_status IN ('pending', 'unknown', 'auth_updated'))
      OR NEW.mutation_id IS NULL
      OR NEW.mutation_kind IS DISTINCT FROM 'credential_issue'
      OR NEW.mutation_status IS DISTINCT FROM 'pending'
      OR NEW.mutation_generation IS DISTINCT FROM NEW.generation THEN
      RAISE EXCEPTION 'Credential rotation must own its provider mutation'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Unsupported credential gate target state'
    USING ERRCODE = '42501';
END;
$$;
COMMIT;
