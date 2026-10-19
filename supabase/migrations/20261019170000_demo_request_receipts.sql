-- GYM-77 — technical receipt relation for the public Book a Demo retry receipt.
--
-- Applicant PII and decision state stay on private.demo_requests, which remains
-- the single authoritative application record. This relation holds only the
-- technical receipt: the digest of the client idempotency key and the digest of
-- the normalized request body. It carries no applicant field and no decision
-- state, so the permissive, hash-scoped public receipt read can live here
-- without also becoming a read surface for applicant PII.
--
-- This is the expand step of the GYM-77 sequence:
--   1. 20261019170000 (this file) — add the receipt relation, backfill it, and
--      remove the reviewed table-wide applicant PII privilege.
--   2. 20261019180000 — move the public receipt read onto the receipt relation
--      and restore the Platform Admin read of applicant PII.
--
-- Compatibility: the deployed public service still inserts the receipt columns
-- of private.demo_requests and reads request_fingerprint from it, so those
-- columns and the hash-scoped policy that reads them stay in place. Keeping
-- the columns is not a reason to keep a path that exposes another applicant's
-- PII, so the reviewed PII privilege is revoked here.

BEGIN;

CREATE TABLE private.demo_request_receipts (
  -- Digest of the client idempotency key. The raw key is never stored.
  idempotency_key_hash text PRIMARY KEY,
  -- Digest of the normalized submitted fields. It lets a same-key/different-body
  -- retry be refused without reading any applicant field.
  request_fingerprint text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT demo_request_receipts_idempotency_key_hash_check
    CHECK (idempotency_key_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT demo_request_receipts_request_fingerprint_check
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$')
);

ALTER TABLE private.demo_request_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.demo_request_receipts FORCE ROW LEVEL SECURITY;

REVOKE ALL ON private.demo_request_receipts
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON private.demo_request_receipts FROM gymtrack_runtime;

-- Receipt columns only: there is no applicant field and no decision state here.
GRANT SELECT (idempotency_key_hash, request_fingerprint)
  ON private.demo_request_receipts TO gymtrack_runtime;
GRANT INSERT (idempotency_key_hash, request_fingerprint)
  ON private.demo_request_receipts TO gymtrack_runtime;

-- The public path claims its own transaction-local key and may read only that
-- key's receipt. The transaction-local setting is written by the trusted API
-- and is cleared when the transaction ends.
CREATE POLICY demo_request_receipts_public_insert ON private.demo_request_receipts
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    idempotency_key_hash =
      NULLIF(current_setting('gymtrack.demo_request_idempotency_key_hash', true), '')
  );

CREATE POLICY demo_request_receipts_public_select ON private.demo_request_receipts
  FOR SELECT TO gymtrack_runtime
  USING (
    idempotency_key_hash =
      NULLIF(current_setting('gymtrack.demo_request_idempotency_key_hash', true), '')
  );

-- Backfill the receipts of applications created before this relation existed.
-- The statement is re-runnable: an existing receipt is never overwritten, so a
-- receipt written by the repaired service survives a later backfill.
INSERT INTO private.demo_request_receipts (idempotency_key_hash, request_fingerprint)
SELECT idempotency_key_hash, request_fingerprint
FROM private.demo_requests
ON CONFLICT (idempotency_key_hash) DO NOTHING;

-- Remove the reviewed table-wide applicant PII privilege. It is restored only
-- by 20261019180000, together with the removal of the public receipt policy on
-- private.demo_requests that made it unsafe.
REVOKE SELECT (full_name, email, phone, gym_name, submitted_at, updated_at)
  ON private.demo_requests FROM gymtrack_runtime;

COMMIT;
