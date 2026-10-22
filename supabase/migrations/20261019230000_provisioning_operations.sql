-- GYM-78 — Approval provisions exactly one gym and its protected Owner.
--
-- One forward migration. It adds:
--   * private.provisioning_operations — the durable provisioning operation
--     ledger: exactly one row per approved application, holding the reserved
--     organization id, the reserved Auth principal id, the stage, the lease,
--     the fence and the credential-delivery handoff intent;
--   * approved_request_owner_insert — the narrow Owner INSERT policy for an
--     approved request, keyed on the operation row and never on an email
--     match;
--   * the reviewed runtime grants for both.
--
-- The owner decisions this migration implements (recorded in the owning
-- registers: docs/architecture/sprint2-organization-onboarding-lifecycle.md
-- D1/D8/D11 and docs/security/gym-73-temporary-password-onboarding.md
-- D6/D7/D8):
--   * D1 — one operation per application, one server-reserved organization, one
--     protected Owner, zero sites. The ledger carries the stage, the reserved
--     ids, a lease, a fence and the credential-delivery handoff intent.
--   * D6 — an address that already has an Auth principal is NEVER attached.
--     The attempt fails closed and the persisted outcome is `failed`, because
--     the provider's answer is known.
--   * D7 — no automatic attachment and no credential overwrite. The verified
--     reuse of an existing identity is deferred, so one Auth principal backs
--     at most one provisioned organization.
--   * D8 — a server-owned hold is checked before the finalize, and a held
--     operation is never written.
--   * D11 — the approval commands extend the existing /admin/applications
--     route family; this migration adds no route of its own.
--
-- The two identity events that must never be confused:
--   * recovery of the principal THIS operation created — authorised by the
--     reserved principal id, which is written before the external call and is
--     immutable;
--   * attachment of a pre-existing identity for the same address — never
--     authorised, and never inferred from an email match.
--
-- The FIRST binding is constrained to the reserved principal id as well: an
-- eligible Admin's restricted-runtime transaction must not be able to record
-- an unrelated pre-existing principal and let the finalize attach it. The
-- write-once trigger alone only stops a SECOND binding.
--
-- Deliberately absent: no site, no invitation, no credential, no plaintext, no
-- grant to anon/authenticated/service_role, and no table-level UPDATE or
-- DELETE for the runtime on the operation ledger.
BEGIN;

CREATE TABLE private.provisioning_operations (
  -- The stable operation id. There is no database default: the API supplies a
  -- deterministic value derived from the approved application id, so a retry
  -- always addresses the same operation.
  id uuid PRIMARY KEY,

  -- The approved application. One operation per application.
  application_id uuid NOT NULL REFERENCES private.demo_requests(id),

  -- The decision version this operation claimed. It makes the audit and the
  -- ledger agree on which version produced the approval.
  claimed_decision_version integer NOT NULL,

  -- The organization id reserved before the organization row exists. The
  -- finalize inserts exactly this id, so a retry reuses it.
  organization_id uuid NOT NULL,

  -- The Auth principal id this operation reserved BEFORE the external call.
  -- It is the durable, immutable server-owned correlation that proves a
  -- principal was created by this exact operation.
  reserved_principal_id uuid NOT NULL,

  -- The Auth principal that is proven to exist. It stays NULL until the
  -- provider confirmed the reserved id, and it is written exactly once.
  auth_user_id uuid,

  -- The protected Owner membership, written at the finalize.
  membership_id uuid,

  -- Server-owned workflow state.
  status text NOT NULL,
  stage text NOT NULL,

  -- attempt counts lease acquisitions: the provider is only ever called after
  -- one, so attempt = 0 proves the provider never ran. fence is the token
  -- every later write of the lease holder is conditioned on.
  attempt integer NOT NULL DEFAULT 0,
  fence integer NOT NULL DEFAULT 0,
  lease_expires_at timestamptz,

  -- The server-owned hold. It is set by a reviewed server-side stop, never by
  -- a browser field, and the finalize refuses to run while it stands.
  held_at timestamptz,

  -- A safe fixed failure code. Never a provider message.
  failure_code text,

  -- The durable credential-delivery handoff intent (GYM-79 owns the delivery).
  -- It holds a state and a generation, never a secret.
  credential_intent_status text NOT NULL DEFAULT 'not_started',
  credential_intent_generation integer NOT NULL DEFAULT 1,
  credential_intent_at timestamptz,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT provisioning_operations_application_id_key UNIQUE (application_id),
  CONSTRAINT provisioning_operations_organization_id_key UNIQUE (organization_id),
  CONSTRAINT provisioning_operations_reserved_principal_id_key UNIQUE (reserved_principal_id),

  -- One Auth principal backs at most one provisioned organization while the
  -- verified-reuse decision (GYM-73 D7) is deferred.
  CONSTRAINT provisioning_operations_auth_user_id_key UNIQUE (auth_user_id),

  CONSTRAINT provisioning_operations_claimed_decision_version_check
    CHECK (claimed_decision_version >= 0),
  CONSTRAINT provisioning_operations_attempt_check CHECK (attempt >= 0),
  CONSTRAINT provisioning_operations_fence_check CHECK (fence >= 0),

  CONSTRAINT provisioning_operations_status_check
    CHECK (status IN (
      'claimed',
      'auth_pending',
      'finalized',
      'failed',
      'reconciliation_required',
      'held'
    )),

  -- organization_created and owner_created are recovery-only stages: the
  -- finalize writes the organization and the Owner in one transaction, so the
  -- normal flow never persists them. The vocabulary permits them so a
  -- reconciler can name the state it recovers from.
  CONSTRAINT provisioning_operations_stage_check
    CHECK (stage IN (
      'claimed',
      'principal_created',
      'finalized',
      'organization_created',
      'owner_created'
    )),

  -- The recorded principal exists whenever the operation reached the provider
  -- or the finalize. The weaker "a principal exists once the operation left
  -- claimed" form is unsatisfiable: an unknown Auth outcome and a revoked
  -- Admin both end without one.
  CONSTRAINT provisioning_operations_principal_required_check
    CHECK (status NOT IN ('auth_pending', 'finalized') OR auth_user_id IS NOT NULL),

  -- The only principal this operation may ever record is the one it reserved
  -- before the provider call. This is not just a rebinding guard: an eligible
  -- Admin's restricted-runtime transaction could otherwise write an unrelated
  -- pre-existing principal as the FIRST binding and let the finalize attach
  -- it through the Owner policy. The reserved id is the proof of provenance.
  CONSTRAINT provisioning_operations_principal_binding_check
    CHECK (auth_user_id IS NULL OR auth_user_id = reserved_principal_id),

  -- A failure code names a failure, and a failure always names its code.
  CONSTRAINT provisioning_operations_failure_code_check
    CHECK (
      (status IN ('failed', 'reconciliation_required')) = (failure_code IS NOT NULL)
    ),
  CONSTRAINT provisioning_operations_failure_code_values_check
    CHECK (failure_code IS NULL OR failure_code IN (
      'AUTH_EMAIL_EXISTS',
      'AUTH_REQUEST_REJECTED',
      'AUTH_OUTCOME_UNKNOWN',
      'ORGANIZATION_ID_CONFLICT',
      'ORGANIZATION_SLUG_CONFLICT',
      'OWNER_ALREADY_EXISTS',
      'APPLICATION_NOT_APPROVED',
      'PROVISIONING_INTERNAL_ERROR'
    )),

  -- A hold is a state, not a flag on the side: the operation is held exactly
  -- when the hold is recorded.
  CONSTRAINT provisioning_operations_hold_check
    CHECK ((status = 'held') = (held_at IS NOT NULL)),

  CONSTRAINT provisioning_operations_credential_intent_status_check
    CHECK (credential_intent_status IN ('not_started', 'pending', 'issued', 'superseded')),
  CONSTRAINT provisioning_operations_credential_intent_generation_check
    CHECK (credential_intent_generation >= 1)
);

CREATE INDEX provisioning_operations_status_idx
  ON private.provisioning_operations (status);

ALTER TABLE private.provisioning_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.provisioning_operations FORCE ROW LEVEL SECURITY;

-- The ledger is a Platform Admin record. A non-admin runtime transaction sees
-- no row, so the operation is never readable outside the Admin boundary.
CREATE POLICY provisioning_operations_platform_admin_select ON private.provisioning_operations
  FOR SELECT TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

CREATE POLICY provisioning_operations_platform_admin_insert ON private.provisioning_operations
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

CREATE POLICY provisioning_operations_platform_admin_update ON private.provisioning_operations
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

-- The anchor of the ledger is written once.
--
-- The reserved organization id, the reserved principal id, the application
-- link and the claimed decision version are INSERT-only (they are not in the
-- UPDATE grant at all) and are protected here as well. The recorded principal
-- and the membership may be written once, from NULL to a value, and never
-- changed afterwards. A transaction-local scope is self-asserted context, not
-- approval proof, so the narrowing that matters is the server-written content
-- of this row.
CREATE FUNCTION private.require_immutable_provisioning_anchor()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.application_id IS DISTINCT FROM OLD.application_id
    OR NEW.claimed_decision_version IS DISTINCT FROM OLD.claimed_decision_version
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.reserved_principal_id IS DISTINCT FROM OLD.reserved_principal_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'The provisioning operation anchor is immutable'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id THEN
    IF OLD.auth_user_id IS NOT NULL OR NEW.auth_user_id IS NULL THEN
      RAISE EXCEPTION 'The provisioning principal is bound once'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF NEW.membership_id IS DISTINCT FROM OLD.membership_id THEN
    IF OLD.membership_id IS NOT NULL OR NEW.membership_id IS NULL THEN
      RAISE EXCEPTION 'The provisioning membership is written once'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.require_immutable_provisioning_anchor()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER require_immutable_provisioning_anchor
  BEFORE UPDATE ON private.provisioning_operations
  FOR EACH ROW EXECUTE FUNCTION private.require_immutable_provisioning_anchor();

-- The Owner of an approved request.
--
-- The policy proves four things and nothing else:
--   * the membership is an unrevoked Owner with no custom role;
--   * the principal is the one this operation bound, and it is already
--     recorded on the operation row — the database cannot prove where the id
--     came from, so this clause is the only server-side anchor against an
--     email-match attach;
--   * the organization is the one this operation reserved;
--   * the application behind the operation is approved.
--
-- It never sub-queries app.staff_memberships: a policy on that relation
-- cannot test its own relation without the documented infinite recursion.
-- The one-active-Owner guarantee stays with the partial unique index
-- staff_memberships_single_active_owner_uidx, and the provisioning-only Owner
-- guard stays with the trigger require_provisioning_owner_organization.
CREATE POLICY approved_request_owner_insert ON app.staff_memberships
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    role = 'owner'
    AND revoked_at IS NULL
    AND custom_role_id IS NULL
    AND EXISTS (
      SELECT 1
      FROM private.provisioning_operations operation
      JOIN private.demo_requests application ON application.id = operation.application_id
      WHERE operation.organization_id = staff_memberships.organization_id
        AND operation.auth_user_id = staff_memberships.auth_user_id
        AND operation.auth_user_id IS NOT NULL
        AND operation.status IN ('claimed', 'auth_pending', 'failed')
        AND operation.held_at IS NULL
        AND application.status = 'approved'
    )
  );

REVOKE ALL ON private.provisioning_operations
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON private.provisioning_operations FROM gymtrack_runtime;

-- Column-scoped and narrow. The anchor columns are INSERT-only: the runtime
-- cannot repoint the application, the reserved organization or the reserved
-- principal. There is no table-level UPDATE and no DELETE: a DELETE would
-- destroy the recorded principal that the recovery depends on.
GRANT SELECT (
  id,
  application_id,
  claimed_decision_version,
  organization_id,
  reserved_principal_id,
  auth_user_id,
  membership_id,
  status,
  stage,
  attempt,
  fence,
  lease_expires_at,
  held_at,
  failure_code,
  credential_intent_status,
  credential_intent_generation,
  credential_intent_at,
  created_at,
  updated_at
) ON private.provisioning_operations TO gymtrack_runtime;

GRANT INSERT (
  id,
  application_id,
  claimed_decision_version,
  organization_id,
  reserved_principal_id,
  status,
  stage,
  attempt,
  fence,
  lease_expires_at
) ON private.provisioning_operations TO gymtrack_runtime;

GRANT UPDATE (
  status,
  stage,
  attempt,
  fence,
  lease_expires_at,
  held_at,
  failure_code,
  auth_user_id,
  membership_id,
  credential_intent_status,
  credential_intent_generation,
  credential_intent_at,
  updated_at
) ON private.provisioning_operations TO gymtrack_runtime;

COMMIT;
