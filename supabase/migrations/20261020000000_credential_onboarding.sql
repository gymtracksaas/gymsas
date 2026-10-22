-- GYM-79 — Owner credential delivery and mandatory first change.
--
-- One forward migration. It adds:
--   * private.credential_gates — the durable, identity-level "must change the
--     initial password" gate; one row per Auth identity, read live on every
--     protected API request;
--   * private.credential_delivery_intents — the minimal, secret-free delivery
--     ledger for the initial credential and every Admin reissue, with a
--     generation, a fence and a lease;
--   * the reviewed runtime grants, FORCE RLS policies and transition
--     constraints for both.
--
-- It does NOT rewrite 20261019230000. The GYM-78 ledger keeps its
-- credential_intent_status/generation/at handoff columns; the per-generation
-- truth lives in the new intent table.
--
-- Decisions implemented (owners: docs/security/gym-73-temporary-password-onboarding.md
-- and docs/implementation/gym-78-approval-provisioning-plan.md):
--   * D1 — the gate expires 72 hours after issuance. The window is a CHECK, not
--     an application convention.
--   * D2 — no single-use claim. Repeat sign-in is allowed until the password is
--     changed or the gate expires.
--   * D3/D4 — reissue is Admin-only and rotates. Every reissue advances the
--     generation, so an older email carries a dead password.
--   * D9/D10/D12/D14 — trusted API completion; `invalid_before` cutoff plus
--     provider refresh-session revocation; the gate applies to every identity,
--     including Platform Admins; the database backstop is a policy plus a
--     transition trigger.
--
-- Deliberately absent: no password, hash, token or provider response is stored
-- here. The plaintext credential exists only in the Auth adapter call and the
-- one application mail message. No grant to anon/authenticated/service_role,
-- no DELETE for the runtime.
BEGIN;

CREATE TABLE private.credential_gates (
  -- The protected identity. One gate per identity, independent of how many
  -- organizations the identity can reach.
  auth_user_id uuid PRIMARY KEY,

  -- Monotonic credential generation. Every (re)issue advances it, so a stale
  -- delivery worker can never finalize a newer credential.
  generation integer NOT NULL,

  state text NOT NULL,

  -- The organization whose onboarding set the gate. Diagnostic only: live
  -- membership is always resolved separately. An identity-level gate is not a
  -- tenant entitlement.
  organization_id uuid NOT NULL REFERENCES app.organizations(id),

  -- The provisioning operation that created the gate.
  operation_id uuid REFERENCES private.provisioning_operations(id),

  issued_at timestamptz NOT NULL,
  -- The 72-hour window, enforced exactly.
  expires_at timestamptz NOT NULL,
  -- Any access token with `iat` at or before this instant is refused for this
  -- identity. It closes the "temporary password keeps a live session after the
  -- legitimate change" hole without depending on provider revocation.
  invalid_before timestamptz NOT NULL,

  completed_at timestamptz,
  revoked_at timestamptz,

  -- A pending/unknown remote write has no expiring lease: a timeout cannot
  -- prove that Auth stopped processing it. Change ownership lasts through
  -- gate completion; issue ownership is released only after a known response.
  mutation_id uuid,
  mutation_kind text,
  mutation_status text,
  mutation_generation integer,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT credential_gates_generation_check CHECK (generation >= 1),
  CONSTRAINT credential_gates_state_check
    CHECK (state IN ('change_required', 'completed', 'revoked')),
  CONSTRAINT credential_gates_expiry_window_check
    CHECK (expires_at = issued_at + interval '72 hours'),
  CONSTRAINT credential_gates_cutoff_check CHECK (invalid_before >= issued_at),
  CONSTRAINT credential_gates_state_timestamps_check CHECK (
    (state = 'change_required' AND completed_at IS NULL AND revoked_at IS NULL)
    OR (state = 'completed' AND completed_at IS NOT NULL AND revoked_at IS NULL)
    OR (state = 'revoked' AND revoked_at IS NOT NULL AND completed_at IS NULL)
  ),
  CONSTRAINT credential_gates_mutation_shape_check CHECK (
    (mutation_id IS NULL AND mutation_kind IS NULL AND mutation_status IS NULL AND mutation_generation IS NULL)
    OR (mutation_id IS NOT NULL AND mutation_kind IS NOT NULL
      AND mutation_status IS NOT NULL AND mutation_generation IS NOT NULL
      AND mutation_kind IN ('credential_issue', 'password_change')
      AND mutation_status IN ('pending', 'unknown', 'auth_updated', 'rejected')
      AND mutation_generation = generation)
  )
);

CREATE TABLE private.credential_delivery_intents (
  -- The attempt id. A fresh id per generation keeps every attempt auditable.
  id uuid PRIMARY KEY,

  auth_user_id uuid NOT NULL,
  generation integer NOT NULL,
  organization_id uuid NOT NULL REFERENCES app.organizations(id),
  operation_id uuid REFERENCES private.provisioning_operations(id),

  -- pending | sent | failed | unknown | superseded
  -- `sent` means the provider accepted the mail request. It never claims the
  -- message reached an inbox.
  status text NOT NULL,

  -- attempt counts lease acquisitions of this generation. fence is the token
  -- every write of the lease holder is conditioned on.
  attempt integer NOT NULL DEFAULT 0,
  fence integer NOT NULL DEFAULT 0,
  lease_expires_at timestamptz,

  -- A safe fixed code. Never a provider message.
  failure_code text,

  credentials_issued_at timestamptz,
  sent_at timestamptz,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT credential_delivery_intents_identity_generation_key
    UNIQUE (auth_user_id, generation),
  CONSTRAINT credential_delivery_intents_generation_check CHECK (generation >= 1),
  CONSTRAINT credential_delivery_intents_status_check
    CHECK (status IN ('pending', 'sent', 'failed', 'unknown', 'superseded')),
  CONSTRAINT credential_delivery_intents_attempt_check CHECK (attempt >= 0),
  CONSTRAINT credential_delivery_intents_fence_check CHECK (fence >= 0),
  CONSTRAINT credential_delivery_intents_failure_code_check
    CHECK ((status IN ('failed', 'unknown')) = (failure_code IS NOT NULL)),
  CONSTRAINT credential_delivery_intents_failure_values_check
    CHECK (failure_code IS NULL OR failure_code IN (
      'AUTH_UPDATE_REJECTED',
      'AUTH_UPDATE_UNKNOWN',
      'MAIL_REJECTED',
      'MAIL_OUTCOME_UNKNOWN',
      'MAIL_UNAVAILABLE',
      'CREDENTIAL_SUPERSEDED'
    ))
);

-- The gated identity cannot SELECT business tables because the restrictive
-- credential policy intentionally hides them. This narrow helper returns no
-- tenant data and holds shared row locks until the caller's transaction ends,
-- so Owner revocation or organization suspension cannot race completion.
CREATE FUNCTION private.credential_owner_eligibility(p_auth_user_id uuid, p_organization_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  organization_status text;
  owner_exists boolean;
BEGIN
  IF NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid IS DISTINCT FROM p_auth_user_id THEN
    RETURN 'ineligible';
  END IF;
  SELECT o.status INTO organization_status
  FROM app.organizations o
  WHERE o.id = p_organization_id
  FOR SHARE;
  IF NOT FOUND THEN RETURN 'ineligible'; END IF;
  SELECT EXISTS (
    SELECT 1 FROM app.staff_memberships sm
    WHERE sm.organization_id = p_organization_id
      AND sm.auth_user_id = p_auth_user_id
      AND sm.role = 'owner'
      AND sm.revoked_at IS NULL
    FOR SHARE
  ) INTO owner_exists;
  IF NOT owner_exists THEN RETURN 'ineligible'; END IF;
  IF organization_status = 'suspended' THEN RETURN 'suspended'; END IF;
  RETURN 'eligible';
END;
$$;
REVOKE ALL ON FUNCTION private.credential_owner_eligibility(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.credential_owner_eligibility(uuid, uuid) TO gymtrack_runtime;

CREATE INDEX credential_delivery_intents_identity_idx
  ON private.credential_delivery_intents (auth_user_id, generation DESC);

ALTER TABLE private.credential_gates ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.credential_gates FORCE ROW LEVEL SECURITY;
ALTER TABLE private.credential_delivery_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.credential_delivery_intents FORCE ROW LEVEL SECURITY;

-- Transaction-boundary backstop. API authorization is checked on every
-- request, while this restrictive policy also prevents restricted-runtime
-- callers from reading or changing business rows during an active or expired
-- gate. Expiry never changes the gate into access.
CREATE FUNCTION private.credential_gate_allows_business_access()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT NOT EXISTS (
    SELECT 1
    FROM private.credential_gates gate
    WHERE gate.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
      AND gate.state <> 'completed'
  )
$$;

REVOKE ALL ON FUNCTION private.credential_gate_allows_business_access()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.credential_gate_allows_business_access()
  TO gymtrack_runtime;

DO $$
DECLARE
  relation_name text;
BEGIN
  FOREACH relation_name IN ARRAY ARRAY[
    'organizations', 'sites', 'site_assignments', 'staff_memberships', 'customers',
    'membership_plans', 'memberships', 'membership_periods', 'payments',
    'period_settlements', 'payment_reversals', 'staff_roles',
    'staff_role_permissions'
  ] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', relation_name);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', relation_name);
    EXECUTE format(
      'CREATE POLICY credential_gate_business_access ON app.%I AS RESTRICTIVE FOR ALL TO gymtrack_runtime USING (private.credential_gate_allows_business_access()) WITH CHECK (private.credential_gate_allows_business_access())',
      relation_name
    );
  END LOOP;
END;
$$;

-- The gate is readable by its own identity (the JWT guard reads it on every
-- request) and by an unrevoked Platform Admin (reissue/read models). Nobody
-- else sees it.
CREATE POLICY credential_gates_self_or_admin_select ON private.credential_gates
  FOR SELECT TO gymtrack_runtime
  USING (
    auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    OR EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

-- Only the trusted provisioning path creates a gate, and its actor is an
-- unrevoked Platform Admin.
CREATE POLICY credential_gates_platform_admin_insert ON private.credential_gates
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

-- Updates are allowed for the identity itself (its own password change) or an
-- unrevoked Platform Admin (reissue). The trigger below decides which
-- transition is legal; RLS only decides which row is reachable.
CREATE POLICY credential_gates_self_or_admin_update ON private.credential_gates
  FOR UPDATE TO gymtrack_runtime
  USING (
    auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    OR EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  )
  WITH CHECK (
    auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    OR EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

-- The delivery ledger is an Admin/provisioning record. The Owner never reads
-- it; the onboarding status is projected from the gate, not from delivery
-- internals.
CREATE POLICY credential_delivery_intents_platform_admin_select
  ON private.credential_delivery_intents
  FOR SELECT TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

CREATE POLICY credential_delivery_intents_platform_admin_insert
  ON private.credential_delivery_intents
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

CREATE POLICY credential_delivery_intents_platform_admin_update
  ON private.credential_delivery_intents
  FOR UPDATE TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

-- The gate's anchor is written once and the transition set is closed.
--
-- A direct restricted-runtime UPDATE as the gated identity cannot clear the
-- gate: the self transition requires the transaction-local change scope the
-- credential-change service sets only after a KNOWN provider password-update
-- success, and it still has to name the current generation, an unexpired
-- window and the completed timestamp. A rotation is Admin-only and must
-- advance exactly one generation with a fresh 72-hour window.
CREATE FUNCTION private.require_credential_gate_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid;
  admin_path boolean;
  self_path boolean;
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

  IF NOT admin_path AND NOT self_path THEN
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

REVOKE ALL ON FUNCTION private.require_credential_gate_transition()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER require_credential_gate_transition
  BEFORE UPDATE ON private.credential_gates
  FOR EACH ROW EXECUTE FUNCTION private.require_credential_gate_transition();

-- The delivery intent anchor is written once; statuses move forward only.
CREATE FUNCTION private.require_credential_intent_transition()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id
    OR NEW.generation IS DISTINCT FROM OLD.generation
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.operation_id IS DISTINCT FROM OLD.operation_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'The credential delivery intent anchor is immutable'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.fence < OLD.fence OR NEW.attempt < OLD.attempt THEN
    RAISE EXCEPTION 'The credential delivery fence cannot move backwards'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status = 'superseded' AND NEW.status <> 'superseded' THEN
    RAISE EXCEPTION 'A superseded delivery intent is final'
      USING ERRCODE = '42501';
  END IF;

  IF OLD.status <> NEW.status THEN
    IF NOT (
      (OLD.status = 'pending' AND NEW.status IN ('sent', 'failed', 'unknown', 'superseded'))
      OR (OLD.status = 'unknown' AND NEW.status IN ('failed', 'superseded'))
      OR (OLD.status = 'failed' AND NEW.status = 'superseded')
      OR (OLD.status = 'sent' AND NEW.status = 'superseded')
    ) THEN
      RAISE EXCEPTION 'Illegal credential delivery transition'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.require_credential_intent_transition()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER require_credential_intent_transition
  BEFORE UPDATE ON private.credential_delivery_intents
  FOR EACH ROW EXECUTE FUNCTION private.require_credential_intent_transition();

REVOKE ALL ON private.credential_gates
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON private.credential_delivery_intents
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON private.credential_gates FROM gymtrack_runtime;
REVOKE ALL ON private.credential_delivery_intents FROM gymtrack_runtime;

GRANT SELECT (
  auth_user_id,
  generation,
  state,
  organization_id,
  operation_id,
  issued_at,
  expires_at,
  invalid_before,
  completed_at,
  revoked_at,
  mutation_id,
  mutation_kind,
  mutation_status,
  mutation_generation,
  created_at,
  updated_at
) ON private.credential_gates TO gymtrack_runtime;

GRANT INSERT (
  auth_user_id,
  generation,
  state,
  organization_id,
  operation_id,
  issued_at,
  expires_at,
  invalid_before
) ON private.credential_gates TO gymtrack_runtime;

GRANT UPDATE (
  generation,
  state,
  issued_at,
  expires_at,
  invalid_before,
  completed_at,
  revoked_at,
  mutation_id,
  mutation_kind,
  mutation_status,
  mutation_generation,
  updated_at
) ON private.credential_gates TO gymtrack_runtime;

GRANT SELECT (
  id,
  auth_user_id,
  generation,
  organization_id,
  operation_id,
  status,
  attempt,
  fence,
  lease_expires_at,
  failure_code,
  credentials_issued_at,
  sent_at,
  created_at,
  updated_at
) ON private.credential_delivery_intents TO gymtrack_runtime;

GRANT INSERT (
  id,
  auth_user_id,
  generation,
  organization_id,
  operation_id,
  status,
  attempt,
  fence,
  lease_expires_at
) ON private.credential_delivery_intents TO gymtrack_runtime;

GRANT UPDATE (
  status,
  attempt,
  fence,
  lease_expires_at,
  failure_code,
  credentials_issued_at,
  sent_at,
  updated_at
) ON private.credential_delivery_intents TO gymtrack_runtime;

COMMIT;
