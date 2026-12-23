BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION private.require_credential_gate_transition()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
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
  IF OLD.state = 'completed'
    AND actor = OLD.auth_user_id
    AND NULLIF(current_setting('gymtrack.credential_recovery_self', true), '')::uuid = OLD.auth_user_id
    AND NEW.invalid_before > OLD.invalid_before
    AND NEW.invalid_before <= now()
    AND (to_jsonb(NEW) - 'invalid_before') = (to_jsonb(OLD) - 'invalid_before') THEN
    RETURN NEW;
  END IF;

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
