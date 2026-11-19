-- GYM-77 — Platform Admin read of applicant PII, and the end of the public
-- receipt read on the applicant table.
--
-- A column privilege in PostgreSQL is table-wide while a row-level policy only
-- filters rows, so the exposure surface is "granted column x visible row".
-- GYM-76 deliberately kept applicant PII ungranted and made the hash-scoped
-- public receipt policy on private.demo_requests the only runtime-visible row
-- path. The reviewed grant in 20261019140000 broke that arrangement: the
-- permissive receipt policy also admitted the row whose applicant fields the
-- grant exposed, so a non-Admin runtime transaction holding the matching
-- receipt digest could read another applicant's PII. A second permissive Admin
-- policy cannot remove that, because permissive policies are OR-ed.
--
-- The public receipt read now lives on private.demo_request_receipts, which
-- holds no applicant field and no decision state, so private.demo_requests can
-- expose its applicant columns to the Platform Admin boundary only. A non-Admin
-- runtime transaction then reads zero rows of private.demo_requests even with
-- the matching receipt digest.
--
-- Cutover: apply this migration after the repaired API is deployed. The
-- repaired API reads the receipt from private.demo_request_receipts. The
-- deployed service reads request_fingerprint from private.demo_requests under
-- the policy dropped below, so its same-key retry path stops working once this
-- migration is applied. See the GYM-77 merge request for the two-step cutover.

BEGIN;

-- Applications the deployed service created after the expand migration and
-- before the repaired service was deployed still have no receipt. The backfill
-- is re-runnable and never overwrites an existing receipt.
INSERT INTO private.demo_request_receipts (idempotency_key_hash, request_fingerprint)
SELECT idempotency_key_hash, request_fingerprint
FROM private.demo_requests
ON CONFLICT (idempotency_key_hash) DO NOTHING;

-- The public receipt read leaves the applicant table.
DROP POLICY demo_requests_idempotency_select ON private.demo_requests;

-- Applicant PII becomes readable through the Platform Admin boundary only.
-- The grant is table-wide, so the only policies that expose rows of
-- private.demo_requests to runtime are the Platform Admin policies from
-- 20261019140000.
GRANT SELECT (full_name, email, phone, gym_name, submitted_at, updated_at)
  ON private.demo_requests TO gymtrack_runtime;

COMMIT;
