BEGIN;

CREATE TABLE private.owner_cash_codes (
  auth_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  verifier text NOT NULL,
  failures integer NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 5),
  blocked_until timestamptz
);

ALTER TABLE private.owner_cash_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.owner_cash_codes FORCE ROW LEVEL SECURITY;

CREATE POLICY cash_code_self ON private.owner_cash_codes TO gymtrack_runtime
  USING (auth_user_id = nullif(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND EXISTS (SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.auth_user_id = owner_cash_codes.auth_user_id AND m.role = 'owner'
        AND m.revoked_at IS NULL AND o.status = 'active'));

REVOKE ALL ON private.owner_cash_codes FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT, INSERT (auth_user_id, verifier), UPDATE (verifier, failures, blocked_until)
  ON private.owner_cash_codes TO gymtrack_runtime;

CREATE UNIQUE INDEX idempotency_one_renewal_per_membership
  ON private.idempotency_requests (organization_id, idempotency_key)
  WHERE operation = 'membership.renew';

COMMIT;
