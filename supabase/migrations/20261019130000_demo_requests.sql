-- GYM-76 — Public "Demander une démo" request intake.
--
-- A submission is a request for review. It is not an Auth identity, an
-- organization, a staff membership, a role grant or a scheduled appointment.
-- The public API writes through the restricted gymtrack_runtime login without
-- setting gymtrack.auth_user_id; the policies below are the database boundary.
--
-- Deliberately absent:
--   * any SELECT/UPDATE/DELETE grant for demo_requests beyond the two receipt
--     columns the idempotent retry path must compare;
--   * any grant to anon, authenticated or service_role;
--   * organization/role/status columns that a public request could choose.
--
-- GYM-77 owns the Admin queue/detail/reject grants and policies, and GYM-78
-- owns approval/provisioning. This migration only supplies their stable,
-- server-owned schema.
BEGIN;

CREATE TABLE private.demo_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name text NOT NULL,
  email text NOT NULL,
  phone text NOT NULL,
  gym_name text NOT NULL,

  -- Server-owned workflow state. The insert policy pins these values for the
  -- public path; a later reviewed migration adds the Admin decision grants.
  status text NOT NULL DEFAULT 'pending',
  decision_version integer NOT NULL DEFAULT 0,
  decided_at timestamptz,
  decided_by_auth_user_id uuid REFERENCES auth.users(id),

  -- Technical retry receipt. The client sends an opaque idempotency key; only
  -- its digest is stored. request_fingerprint is a digest of the normalized
  -- submitted fields and lets a same-key/different-body retry be rejected
  -- without reading applicant PII.
  idempotency_key_hash text NOT NULL,
  request_fingerprint text NOT NULL,

  submitted_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT demo_requests_full_name_check
    CHECK (char_length(full_name) BETWEEN 1 AND 120 AND full_name = btrim(full_name)),
  CONSTRAINT demo_requests_email_check
    CHECK (char_length(email) BETWEEN 3 AND 255 AND position('@' in email) > 1),
  CONSTRAINT demo_requests_phone_check
    CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'),
  CONSTRAINT demo_requests_gym_name_check
    CHECK (char_length(gym_name) BETWEEN 1 AND 150 AND gym_name = btrim(gym_name)),
  CONSTRAINT demo_requests_status_check
    CHECK (status IN ('pending', 'rejected', 'approved')),
  CONSTRAINT demo_requests_decision_version_check
    CHECK (decision_version >= 0),
  CONSTRAINT demo_requests_decision_check
    CHECK (
      (status = 'pending'
        AND decided_at IS NULL
        AND decided_by_auth_user_id IS NULL
        AND decision_version = 0)
      OR
      (status IN ('rejected', 'approved')
        AND decided_at IS NOT NULL
        AND decided_by_auth_user_id IS NOT NULL
        AND decision_version >= 1)
    ),
  CONSTRAINT demo_requests_idempotency_key_hash_check
    CHECK (idempotency_key_hash ~ '^[0-9a-f]{64}$'),
  CONSTRAINT demo_requests_request_fingerprint_check
    CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  CONSTRAINT demo_requests_idempotency_key_hash_key
    UNIQUE (idempotency_key_hash)
);

-- GYM-77's pending queue reads newest first; it is intentionally only an index
-- in this ticket, not an Admin grant.
CREATE INDEX demo_requests_status_submitted_idx
  ON private.demo_requests (status, submitted_at);

-- Cross-instance quota counters. Only a one-way digest of the client address is
-- stored; the raw address is never persisted, logged or returned. The global
-- row bounds total submissions even when per-address keys are rotated.
CREATE TABLE private.demo_request_rate_limits (
  bucket_key text PRIMARY KEY,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  request_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT demo_request_rate_limits_bucket_key_check
    CHECK (char_length(bucket_key) BETWEEN 1 AND 100),
  CONSTRAINT demo_request_rate_limits_request_count_check
    CHECK (request_count >= 0)
);

CREATE INDEX demo_request_rate_limits_window_idx
  ON private.demo_request_rate_limits (window_started_at);

ALTER TABLE private.demo_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.demo_requests FORCE ROW LEVEL SECURITY;
ALTER TABLE private.demo_request_rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.demo_request_rate_limits FORCE ROW LEVEL SECURITY;

-- The public path may only create a pending request with no decision. Every
-- other column (id, status, timestamps, decision fields) is a default or is not
-- in the insert grant, so a caller cannot set it.
CREATE POLICY demo_requests_public_insert ON private.demo_requests
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    status = 'pending'
    AND decision_version = 0
    AND decided_at IS NULL
    AND decided_by_auth_user_id IS NULL
  );

-- Idempotent retry reads only the receipt columns for the transaction-local key
-- the trusted API just derived. The column grant below excludes every applicant
-- field, so this policy cannot become a read surface for PII.
CREATE POLICY demo_requests_idempotency_select ON private.demo_requests
  FOR SELECT TO gymtrack_runtime
  USING (
    idempotency_key_hash =
      NULLIF(current_setting('gymtrack.demo_request_idempotency_key_hash', true), '')
  );

-- The quota table is scoped to one bucket at a time. The API sets the
-- transaction-local bucket value before each upsert; it never selects all rows.
CREATE POLICY demo_request_rate_limits_runtime_select ON private.demo_request_rate_limits
  FOR SELECT TO gymtrack_runtime
  USING (
    bucket_key = NULLIF(current_setting('gymtrack.demo_rate_bucket', true), '')
  );

-- A DELETE can only see rows that a SELECT policy exposes. This permissive
-- policy exposes only counters already past the 24-hour retention, so the
-- cleanup below can see (and delete) them without exposing a live bucket.
CREATE POLICY demo_request_rate_limits_expired_select ON private.demo_request_rate_limits
  FOR SELECT TO gymtrack_runtime
  USING (window_started_at < now() - interval '24 hours');

CREATE POLICY demo_request_rate_limits_runtime_insert ON private.demo_request_rate_limits
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    bucket_key = NULLIF(current_setting('gymtrack.demo_rate_bucket', true), '')
  );

CREATE POLICY demo_request_rate_limits_runtime_update ON private.demo_request_rate_limits
  FOR UPDATE TO gymtrack_runtime
  USING (
    bucket_key = NULLIF(current_setting('gymtrack.demo_rate_bucket', true), '')
  )
  WITH CHECK (
    bucket_key = NULLIF(current_setting('gymtrack.demo_rate_bucket', true), '')
  );

-- Opportunistic cleanup: runtime may only delete counters whose window is well
-- past every configured window. It cannot delete a live bucket or applicant row.
CREATE POLICY demo_request_rate_limits_runtime_delete ON private.demo_request_rate_limits
  FOR DELETE TO gymtrack_runtime
  USING (window_started_at < now() - interval '24 hours');

REVOKE ALL ON private.demo_requests, private.demo_request_rate_limits
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON private.demo_requests, private.demo_request_rate_limits
  FROM gymtrack_runtime;

-- Column-scoped INSERT: full_name, email, phone, gym_name, key digest and
-- fingerprint only. status/id/timestamps/decision columns cannot be supplied.
GRANT INSERT (full_name, email, phone, gym_name, idempotency_key_hash, request_fingerprint)
  ON private.demo_requests TO gymtrack_runtime;

-- Receipt comparison and the insert policy's WITH CHECK. PostgreSQL evaluates a
-- policy expression with the querying role's column privileges, so the
-- server-owned decision columns must be readable even though they are not
-- insertable. email, phone, full_name and gym_name stay unreadable through this
-- role's SELECT privilege.
GRANT SELECT (id, idempotency_key_hash, request_fingerprint,
              status, decision_version, decided_at, decided_by_auth_user_id)
  ON private.demo_requests TO gymtrack_runtime;

GRANT SELECT, INSERT, UPDATE, DELETE
  ON private.demo_request_rate_limits TO gymtrack_runtime;

COMMIT;
