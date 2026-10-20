-- GYM-77 — Platform Admin reviews and rejects gym applications.
--
-- Forward-only grants/policies for verified Admin reads and narrowly scoped
-- decisions on private.demo_requests. Anonymous submission/idempotency behavior
-- and PII restrictions for everyone else are preserved.

BEGIN;

-- Admin queue/detail/reject need applicant PII and decision columns. These
-- columns are only readable through the RLS policies below; non-admin runtime
-- transactions still see no application rows.
GRANT SELECT (full_name, email, phone, gym_name, submitted_at, updated_at)
  ON private.demo_requests TO gymtrack_runtime;

GRANT UPDATE (status, decision_version, decided_at, decided_by_auth_user_id, updated_at)
  ON private.demo_requests TO gymtrack_runtime;

-- Platform Admins may read every application row. The idempotency policy above
-- remains in force for anonymous technical retries; SELECT policies are ORed.
CREATE POLICY demo_requests_platform_admin_select ON private.demo_requests
  FOR SELECT TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1
      FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

-- Platform Admins may update an application only while their eligibility is
-- current. State/version checks are enforced by the API; this policy only
-- prevents non-admin runtime transactions from deciding.
CREATE POLICY demo_requests_platform_admin_update ON private.demo_requests
  FOR UPDATE TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1
      FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM private.platform_admins pa
      WHERE pa.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND pa.revoked_at IS NULL
    )
  );

COMMIT;
