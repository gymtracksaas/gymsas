BEGIN;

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
    session_id = ((SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb) ->> 'session_id')::uuid
    AND auth_user_id = ((SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb) ->> 'sub')::uuid
    AND session_created_at > (SELECT statement_timestamp() - interval '8 hours')
    AND last_activity_at > (SELECT statement_timestamp() - interval '1 hour')
    AND last_activity_at <= (SELECT statement_timestamp())
  );

CREATE POLICY session_expiry_announcement_channels ON realtime_auth.announcement_channels
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (EXISTS (
    SELECT 1
    FROM realtime_auth.session_activity AS activity
    WHERE activity.session_id = ((SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb) ->> 'session_id')::uuid
      AND activity.auth_user_id = ((SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb) ->> 'sub')::uuid
      AND activity.session_created_at > (SELECT statement_timestamp() - interval '8 hours')
      AND activity.last_activity_at > (SELECT statement_timestamp() - interval '1 hour')
      AND activity.last_activity_at <= (SELECT statement_timestamp())
  ));

CREATE OR REPLACE FUNCTION private.accept_session_activity(p_session_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_auth_user_id uuid;
  v_session_created_at timestamptz;
  v_last_activity_at timestamptz;
  v_now timestamptz;
  v_updated integer;
BEGIN
  v_auth_user_id := nullif(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  IF v_auth_user_id IS NULL OR p_session_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT sessions.created_at
  INTO v_session_created_at
  FROM auth.sessions AS sessions
  WHERE sessions.id = p_session_id
    AND sessions.user_id = v_auth_user_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  INSERT INTO realtime_auth.session_activity (session_id, auth_user_id, session_created_at, last_activity_at)
  VALUES (p_session_id, v_auth_user_id, v_session_created_at, v_session_created_at)
  ON CONFLICT (session_id) DO NOTHING;

  SELECT activity.last_activity_at
  INTO v_last_activity_at
  FROM realtime_auth.session_activity AS activity
  WHERE activity.session_id = p_session_id
    AND activity.auth_user_id = v_auth_user_id
    AND activity.session_created_at = v_session_created_at
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  v_now := clock_timestamp();
  IF v_session_created_at <= v_now - interval '8 hours'
    OR v_last_activity_at <= v_now - interval '1 hour'
    OR v_last_activity_at > v_now THEN
    RETURN false;
  END IF;

  UPDATE realtime_auth.session_activity
  SET last_activity_at = v_now
  WHERE session_id = p_session_id
    AND auth_user_id = v_auth_user_id
    AND session_created_at = v_session_created_at
    AND session_created_at > v_now - interval '8 hours'
    AND last_activity_at = v_last_activity_at;
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.custom_access_token_hook(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_auth_user_id uuid;
  v_session_id uuid;
  v_session_created_at timestamptz;
  v_last_activity_at timestamptz;
  v_now timestamptz;
  v_expires_at timestamptz;
  v_token_expires_at bigint;
BEGIN
  v_auth_user_id := nullif(event ->> 'user_id', '')::uuid;
  v_session_id := nullif(event #>> '{claims,session_id}', '')::uuid;
  IF v_auth_user_id IS NULL OR v_session_id IS NULL THEN
    RAISE EXCEPTION 'session expired' USING ERRCODE = '28000';
  END IF;

  SELECT sessions.created_at
  INTO v_session_created_at
  FROM auth.sessions AS sessions
  WHERE sessions.id = v_session_id
    AND sessions.user_id = v_auth_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'session expired' USING ERRCODE = '28000';
  END IF;

  SELECT activity.last_activity_at
  INTO v_last_activity_at
  FROM realtime_auth.session_activity AS activity
  WHERE activity.session_id = v_session_id
    AND activity.auth_user_id = v_auth_user_id
    AND activity.session_created_at = v_session_created_at;
  IF NOT FOUND THEN
    v_last_activity_at := v_session_created_at;
  END IF;

  v_now := clock_timestamp();

  IF v_session_created_at <= v_now - interval '8 hours'
    OR v_last_activity_at <= v_now - interval '1 hour'
    OR v_last_activity_at > v_now THEN
    RAISE EXCEPTION 'session expired' USING ERRCODE = '28000';
  END IF;

  IF jsonb_typeof(event #> '{claims,exp}') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION 'session expired' USING ERRCODE = '28000';
  END IF;
  v_expires_at := LEAST(v_session_created_at + interval '8 hours', v_last_activity_at + interval '1 hour');
  v_token_expires_at := LEAST(
    (event #>> '{claims,exp}')::bigint,
    floor(extract(epoch FROM v_expires_at))::bigint
  );
  IF v_token_expires_at <= floor(extract(epoch FROM v_now))::bigint THEN
    RAISE EXCEPTION 'session expired' USING ERRCODE = '28000';
  END IF;

  RETURN jsonb_build_object('claims', jsonb_set(event -> 'claims', '{exp}', to_jsonb(v_token_expires_at)));
END;
$$;

REVOKE ALL ON FUNCTION private.accept_session_activity(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accept_session_activity(uuid) TO gymtrack_runtime;
REVOKE ALL ON FUNCTION public.custom_access_token_hook(jsonb) FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    RAISE EXCEPTION 'supabase_auth_admin is required for the custom access token hook';
  END IF;
  GRANT EXECUTE ON FUNCTION public.custom_access_token_hook(jsonb) TO supabase_auth_admin;
END;
$$;

DO $$
BEGIN
  IF to_regclass('realtime.messages') IS NULL THEN
    RAISE EXCEPTION 'realtime.messages is required for session expiry';
  END IF;
  EXECUTE $policy$
      CREATE POLICY session_expiry_authenticated_access ON realtime.messages
      AS RESTRICTIVE FOR ALL TO authenticated
      USING (EXISTS (
        SELECT 1
        FROM realtime_auth.session_activity AS activity
        WHERE activity.session_id = ((SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb) ->> 'session_id')::uuid
          AND activity.auth_user_id = ((SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb) ->> 'sub')::uuid
          AND activity.session_created_at > (SELECT statement_timestamp() - interval '8 hours')
          AND activity.last_activity_at > (SELECT statement_timestamp() - interval '1 hour')
          AND activity.last_activity_at <= (SELECT statement_timestamp())
      ))
      WITH CHECK (EXISTS (
        SELECT 1
        FROM realtime_auth.session_activity AS activity
        WHERE activity.session_id = ((SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb) ->> 'session_id')::uuid
          AND activity.auth_user_id = ((SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb) ->> 'sub')::uuid
          AND activity.session_created_at > (SELECT statement_timestamp() - interval '8 hours')
          AND activity.last_activity_at > (SELECT statement_timestamp() - interval '1 hour')
          AND activity.last_activity_at <= (SELECT statement_timestamp())
      ))
    $policy$;
END;
$$;

COMMIT;
