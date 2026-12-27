BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    RAISE EXCEPTION 'supabase_auth_admin is required for the custom access token hook';
  END IF;
  IF to_regclass('realtime.messages') IS NULL THEN
    RAISE EXCEPTION 'realtime.messages is required for session expiry';
  END IF;
END;
$$;

CREATE TABLE realtime_auth.session_activity (
  session_id uuid PRIMARY KEY,
  auth_user_id uuid NOT NULL,
  session_created_at timestamptz NOT NULL,
  last_activity_at timestamptz NOT NULL,
  CONSTRAINT session_activity_time_order CHECK (last_activity_at >= session_created_at),
  CONSTRAINT session_activity_session_fk FOREIGN KEY (session_id)
    REFERENCES auth.sessions(id) ON DELETE CASCADE
);

ALTER TABLE realtime_auth.session_activity ENABLE ROW LEVEL SECURITY;
ALTER TABLE realtime_auth.session_activity FORCE ROW LEVEL SECURITY;
REVOKE ALL ON realtime_auth.session_activity FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (session_id, auth_user_id, session_created_at, last_activity_at)
  ON realtime_auth.session_activity TO authenticated;

CREATE POLICY session_activity_current_session_read ON realtime_auth.session_activity
  FOR SELECT TO authenticated
  USING (
    session_id = (SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'session_id')::uuid)
    AND auth_user_id = (SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid)
    AND session_created_at > (SELECT statement_timestamp() - interval '8 hours')
    AND last_activity_at > (SELECT statement_timestamp() - interval '1 hour')
  );

CREATE POLICY session_expiry_announcement_channels ON realtime_auth.announcement_channels
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM realtime_auth.session_activity));

CREATE POLICY session_expiry_authenticated_access ON realtime.messages
  AS RESTRICTIVE FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM realtime_auth.session_activity))
  WITH CHECK (EXISTS (SELECT 1 FROM realtime_auth.session_activity));

CREATE FUNCTION private.session_is_active(p_session_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_auth_user_id uuid := nullif(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF v_auth_user_id IS NULL OR p_session_id IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
    FROM auth.sessions AS sessions
    LEFT JOIN realtime_auth.session_activity AS activity ON activity.session_id = sessions.id
    WHERE sessions.id = p_session_id
      AND sessions.user_id = v_auth_user_id
      AND sessions.created_at > v_now - interval '8 hours'
      AND COALESCE(activity.last_activity_at, sessions.created_at) > v_now - interval '1 hour'
  );
END;
$$;

CREATE FUNCTION private.bootstrap_session_read(
  p_auth_user_id uuid,
  p_session_id uuid,
  p_statement_timeout_ms integer,
  p_lock_timeout_ms integer
)
RETURNS TABLE (
  "authUserId" uuid,
  generation integer,
  state text,
  "organizationId" uuid,
  "operationId" uuid,
  "staffOperationId" uuid,
  "issuedAt" timestamp with time zone,
  "expiresAt" timestamp with time zone,
  "invalidBefore" timestamp with time zone,
  "completedAt" timestamp with time zone,
  "revokedAt" timestamp with time zone,
  "mutationId" uuid,
  "mutationKind" text,
  "mutationStatus" text,
  "mutationGeneration" integer,
  allowed boolean,
  "organizationStatus" text,
  "sessionActive" boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN QUERY
  SELECT gate.*, private.session_is_active(p_session_id)
  FROM private.bootstrap_identity_read(p_auth_user_id, p_statement_timeout_ms, p_lock_timeout_ms) AS gate;
END;
$$;

CREATE FUNCTION private.renew_session_activity(p_session_id uuid)
RETURNS TABLE ("idleRemainingMs" integer, "absoluteRemainingMs" integer)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_auth_user_id uuid := nullif(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  v_now timestamptz := clock_timestamp();
BEGIN
  IF private.session_is_active(p_session_id) IS NOT TRUE THEN
    RETURN;
  END IF;

  UPDATE realtime_auth.session_activity AS activity
  SET last_activity_at = v_now
  WHERE activity.session_id = p_session_id
    AND activity.auth_user_id = v_auth_user_id
    AND activity.last_activity_at <= v_now - interval '5 minutes'
    AND activity.last_activity_at > v_now - interval '1 hour'
    AND activity.session_created_at > v_now - interval '8 hours';
  IF NOT FOUND THEN
    INSERT INTO realtime_auth.session_activity (session_id, auth_user_id, session_created_at, last_activity_at)
    SELECT sessions.id, sessions.user_id, sessions.created_at, GREATEST(v_now, sessions.created_at)
    FROM auth.sessions AS sessions
    WHERE sessions.id = p_session_id
      AND sessions.user_id = v_auth_user_id
    ON CONFLICT (session_id) DO NOTHING;
  END IF;

  RETURN QUERY
  SELECT floor(extract(epoch FROM activity.last_activity_at + interval '1 hour' - v_now) * 1000)::integer,
    floor(extract(epoch FROM activity.session_created_at + interval '8 hours' - v_now) * 1000)::integer
  FROM realtime_auth.session_activity AS activity
  WHERE activity.session_id = p_session_id
    AND activity.auth_user_id = v_auth_user_id
    AND activity.last_activity_at > v_now - interval '1 hour'
    AND activity.session_created_at > v_now - interval '8 hours';
END;
$$;

CREATE FUNCTION public.custom_access_token_hook(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_auth_user_id uuid := nullif(event ->> 'user_id', '')::uuid;
  v_session_id uuid := nullif(event #>> '{claims,session_id}', '')::uuid;
  v_session_created_at timestamptz;
  v_last_activity_at timestamptz;
  v_now timestamptz := clock_timestamp();
  v_token_expires_at bigint;
BEGIN
  SELECT sessions.created_at, COALESCE(activity.last_activity_at, sessions.created_at)
  INTO v_session_created_at, v_last_activity_at
  FROM auth.sessions AS sessions
  LEFT JOIN realtime_auth.session_activity AS activity ON activity.session_id = sessions.id
  WHERE sessions.id = v_session_id
    AND sessions.user_id = v_auth_user_id;

  v_token_expires_at := LEAST(
    (event #>> '{claims,exp}')::bigint,
    floor(extract(epoch FROM LEAST(
      v_session_created_at + interval '8 hours',
      v_last_activity_at + interval '1 hour'
    )))::bigint
  );

  IF v_session_created_at IS NULL
    OR v_token_expires_at <= floor(extract(epoch FROM v_now))::bigint THEN
    RETURN jsonb_build_object('error', jsonb_build_object('http_code', 401, 'message', 'Session expired'));
  END IF;

  INSERT INTO realtime_auth.session_activity (session_id, auth_user_id, session_created_at, last_activity_at)
  VALUES (v_session_id, v_auth_user_id, v_session_created_at, v_session_created_at)
  ON CONFLICT (session_id) DO NOTHING;

  RETURN jsonb_build_object('claims', jsonb_set(event -> 'claims', '{exp}', to_jsonb(v_token_expires_at)));
END;
$$;

REVOKE ALL ON FUNCTION private.session_is_active(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.bootstrap_session_read(uuid, uuid, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.renew_session_activity(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.session_is_active(uuid) TO gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.bootstrap_session_read(uuid, uuid, integer, integer) TO gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.renew_session_activity(uuid) TO gymtrack_runtime;
REVOKE ALL ON FUNCTION public.custom_access_token_hook(jsonb) FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION public.custom_access_token_hook(jsonb) TO supabase_auth_admin;

COMMIT;
