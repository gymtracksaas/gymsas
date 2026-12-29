BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- No activity record exists before the hook runs. Use creation time, never
-- the current time or a refresh, for that session's first idle deadline.
CREATE FUNCTION private.session_deadlines(p_session_id uuid)
RETURNS TABLE ("idleRemainingMs" integer, "absoluteRemainingMs" integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT floor(extract(epoch FROM COALESCE(a.last_activity_at, s.created_at)
           + interval '1 hour' - statement_timestamp()) * 1000)::integer,
         floor(extract(epoch FROM s.created_at + interval '8 hours' - statement_timestamp()) * 1000)::integer
  FROM auth.sessions s
  LEFT JOIN realtime_auth.session_activity a ON a.session_id = s.id
  WHERE s.id = p_session_id
    AND s.user_id = nullif(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND s.created_at > statement_timestamp() - interval '8 hours'
    AND COALESCE(a.last_activity_at, s.created_at) > statement_timestamp() - interval '1 hour'
$$;
REVOKE ALL ON FUNCTION private.session_deadlines(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.session_deadlines(uuid) TO gymtrack_runtime;

-- The caller can only check its own signed claims, never supply a session ID.
CREATE FUNCTION realtime_auth.current_session_active()
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.sessions s
    LEFT JOIN realtime_auth.session_activity a ON a.session_id = s.id
    WHERE s.id = (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id')::uuid
      AND s.user_id = (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
      AND s.created_at > statement_timestamp() - interval '8 hours'
      AND COALESCE(a.last_activity_at, s.created_at) > statement_timestamp() - interval '1 hour'
      AND COALESCE(a.last_activity_at, s.created_at) <= statement_timestamp()
  )
$$;
REVOKE ALL ON FUNCTION realtime_auth.current_session_active() FROM PUBLIC, anon, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION realtime_auth.current_session_active() TO authenticated;

ALTER POLICY session_expiry_announcement_channels ON realtime_auth.announcement_channels
  USING ((SELECT realtime_auth.current_session_active()));
ALTER POLICY session_expiry_authenticated_access ON realtime.messages
  USING ((SELECT realtime_auth.current_session_active()))
  WITH CHECK ((SELECT realtime_auth.current_session_active()));
COMMIT;
