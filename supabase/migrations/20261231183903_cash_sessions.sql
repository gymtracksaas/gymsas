BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.cash_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  person_auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  opening_minor bigint NOT NULL DEFAULT 0 CHECK (opening_minor >= 0),
  opened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  counted_minor bigint CHECK (counted_minor >= 0),
  expected_minor bigint,
  counted_at timestamptz,
  closed_at timestamptz,
  note text CHECK (note IS NULL OR (length(btrim(note)) BETWEEN 1 AND 500)),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES app.sites(organization_id, id) ON DELETE RESTRICT,
  CHECK ((counted_at IS NULL AND counted_minor IS NULL AND expected_minor IS NULL AND closed_at IS NULL AND note IS NULL)
    OR (counted_at IS NOT NULL AND counted_minor IS NOT NULL AND expected_minor IS NOT NULL)),
  CHECK (closed_at IS NULL OR (counted_at IS NOT NULL AND (counted_minor = expected_minor OR note IS NOT NULL)))
);
CREATE UNIQUE INDEX cash_sessions_live_idx
  ON app.cash_sessions(organization_id, site_id, person_auth_user_id) WHERE counted_at IS NULL;
CREATE INDEX cash_sessions_person_history_idx ON app.cash_sessions(organization_id, person_auth_user_id, site_id, opened_at DESC, id);
CREATE INDEX cash_sessions_site_history_idx ON app.cash_sessions(organization_id, site_id, opened_at DESC, id);
CREATE INDEX cash_sessions_person_fk_idx ON app.cash_sessions(person_auth_user_id);

CREATE TABLE app.cash_session_movements (
  organization_id uuid NOT NULL,
  session_id uuid NOT NULL,
  movement_id uuid PRIMARY KEY REFERENCES app.cash_movements(id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, session_id) REFERENCES app.cash_sessions(organization_id,id) ON DELETE RESTRICT
);
CREATE INDEX cash_session_movements_session_idx ON app.cash_session_movements(organization_id,session_id);

CREATE TABLE app.cash_session_openings (
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  person_auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  amount_minor bigint NOT NULL CHECK (amount_minor >= 0),
  PRIMARY KEY (organization_id,site_id,person_auth_user_id),
  FOREIGN KEY (organization_id,site_id) REFERENCES app.sites(organization_id,id) ON DELETE RESTRICT
);
CREATE INDEX cash_session_openings_person_idx ON app.cash_session_openings(person_auth_user_id);

ALTER TABLE app.cash_sessions OWNER TO postgres;
ALTER TABLE app.cash_session_movements OWNER TO postgres;
ALTER TABLE app.cash_session_openings OWNER TO postgres;
ALTER TABLE app.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.cash_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.cash_session_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.cash_session_movements FORCE ROW LEVEL SECURITY;
ALTER TABLE app.cash_session_openings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.cash_session_openings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.cash_sessions, app.cash_session_movements, app.cash_session_openings
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT ON app.cash_sessions, app.cash_session_movements TO gymtrack_runtime;
CREATE POLICY credential_gate_business_access ON app.cash_sessions AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY cash_sessions_owner_select ON app.cash_sessions FOR SELECT TO gymtrack_runtime
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[]));
CREATE POLICY credential_gate_business_access ON app.cash_session_movements AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY cash_session_movements_owner_select ON app.cash_session_movements FOR SELECT TO gymtrack_runtime
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[]));
CREATE POLICY credential_gate_business_access ON app.cash_session_openings AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE TRIGGER cash_session_movements_append_only_trigger BEFORE UPDATE OR DELETE ON app.cash_session_movements
  FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();

CREATE FUNCTION private.cash_session_can_collect(p_organization_id uuid,p_site_id uuid,p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT EXISTS (
    SELECT 1 FROM app.staff_memberships m
    JOIN app.organizations o ON o.id=m.organization_id
    JOIN app.sites s ON s.organization_id=m.organization_id AND s.id=p_site_id
    WHERE m.organization_id=p_organization_id AND m.auth_user_id=p_actor
      AND m.revoked_at IS NULL AND o.status='active'
      AND (m.role='owner' OR (
        EXISTS (SELECT 1 FROM app.site_assignments a
          WHERE a.organization_id=m.organization_id AND a.staff_membership_id=m.id
            AND a.site_id=p_site_id AND a.revoked_at IS NULL)
        AND (m.role='manager' OR EXISTS (SELECT 1 FROM app.staff_role_permissions p
          WHERE p.staff_role_id=m.custom_role_id AND p.permission_key='payments.collect'))
      ))
  )
$$;

CREATE FUNCTION private.link_cash_session_movement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  session_id uuid;
  opening bigint;
BEGIN
  IF NEW.kind='returned' AND NEW.source IS DISTINCT FROM 'drawer' THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.organization_id::text,230026));
  SELECT s.id INTO session_id FROM app.cash_sessions s
  WHERE s.organization_id=NEW.organization_id AND s.site_id=NEW.site_id
    AND s.person_auth_user_id=NEW.person_auth_user_id AND s.counted_at IS NULL;
  IF session_id IS NULL THEN
    DELETE FROM app.cash_session_openings o WHERE o.organization_id=NEW.organization_id
      AND o.site_id=NEW.site_id AND o.person_auth_user_id=NEW.person_auth_user_id RETURNING o.amount_minor INTO opening;
    INSERT INTO app.cash_sessions(organization_id,site_id,person_auth_user_id,opening_minor)
      VALUES (NEW.organization_id,NEW.site_id,NEW.person_auth_user_id,COALESCE(opening,0))
      RETURNING id INTO session_id;
  END IF;
  INSERT INTO app.cash_session_movements(organization_id,session_id,movement_id) VALUES (NEW.organization_id,session_id,NEW.id);
  RETURN NULL;
END
$$;
CREATE TRIGGER cash_movements_session_trigger AFTER INSERT ON app.cash_movements FOR EACH ROW EXECUTE FUNCTION private.link_cash_session_movement();

CREATE FUNCTION private.cash_session_result(p_session app.cash_sessions)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('state',CASE WHEN p_session.closed_at IS NOT NULL THEN 'closed' WHEN p_session.counted_at IS NOT NULL THEN 'counted' ELSE 'open' END,
    'id',p_session.id,'siteId',p_session.site_id,'openedAt',p_session.opened_at,'openingMinor',p_session.opening_minor::text)
    || CASE WHEN p_session.counted_at IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
      'countedMinor',p_session.counted_minor::text,'expectedMinor',p_session.expected_minor::text,
      'differenceMinor',(p_session.counted_minor-p_session.expected_minor)::text,
      'countedAt',p_session.counted_at,'closedAt',p_session.closed_at,'note',p_session.note) END
$$;

CREATE FUNCTION private.cash_session_current(p_organization_id uuid,p_site_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  session app.cash_sessions%ROWTYPE;
  opening bigint;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() OR NOT private.cash_session_can_collect(p_organization_id,p_site_id,actor) THEN
    RETURN jsonb_build_object('state','denied');
  END IF;
  SELECT * INTO session FROM app.cash_sessions s WHERE s.organization_id=p_organization_id AND s.site_id=p_site_id
    AND s.person_auth_user_id=actor AND s.closed_at IS NULL ORDER BY s.counted_at NULLS LAST,s.opened_at,id LIMIT 1;
  IF FOUND THEN RETURN private.cash_session_result(session); END IF;
  SELECT amount_minor INTO opening FROM app.cash_session_openings o WHERE o.organization_id=p_organization_id AND o.site_id=p_site_id AND o.person_auth_user_id=actor;
  RETURN jsonb_build_object('state','empty','openingMinor',COALESCE(opening,0)::text);
END
$$;

CREATE FUNCTION private.prepare_cash_opening(p_organization_id uuid,p_site_id uuid,p_amount_minor bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN jsonb_build_object('state','denied'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text,230026));
  IF NOT private.cash_session_can_collect(p_organization_id,p_site_id,actor) THEN RETURN jsonb_build_object('state','denied'); END IF;
  IF p_amount_minor IS NULL OR p_amount_minor<0 OR EXISTS (SELECT 1 FROM app.cash_sessions s WHERE s.organization_id=p_organization_id
    AND s.site_id=p_site_id AND s.person_auth_user_id=actor AND s.counted_at IS NULL) THEN RETURN jsonb_build_object('state','conflict'); END IF;
  INSERT INTO app.cash_session_openings(organization_id,site_id,person_auth_user_id,amount_minor) VALUES (p_organization_id,p_site_id,actor,p_amount_minor)
    ON CONFLICT (organization_id,site_id,person_auth_user_id) DO UPDATE SET amount_minor=EXCLUDED.amount_minor;
  RETURN jsonb_build_object('state','empty','openingMinor',p_amount_minor::text);
END
$$;

CREATE FUNCTION private.count_cash_session(p_organization_id uuid,p_session_id uuid,p_counted_minor bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  session app.cash_sessions%ROWTYPE;
  expected bigint;
  counted_time timestamptz;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN jsonb_build_object('state','denied'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text,230026));
  SELECT * INTO session FROM app.cash_sessions s WHERE s.organization_id=p_organization_id AND s.id=p_session_id AND s.person_auth_user_id=actor FOR UPDATE;
  IF NOT FOUND OR NOT private.cash_session_can_collect(p_organization_id,session.site_id,actor) THEN RETURN jsonb_build_object('state','denied'); END IF;
  IF p_counted_minor IS NULL OR p_counted_minor<0 THEN RETURN jsonb_build_object('state','conflict'); END IF;
  IF session.counted_at IS NOT NULL THEN
    IF p_counted_minor=session.counted_minor THEN RETURN private.cash_session_result(session); END IF;
    RETURN jsonb_build_object('state','conflict');
  END IF;
  SELECT session.opening_minor + COALESCE(SUM(m.amount_minor),0)::bigint INTO expected
  FROM app.cash_session_movements l JOIN app.cash_movements m ON m.id=l.movement_id AND m.organization_id=l.organization_id
  WHERE l.organization_id=p_organization_id AND l.session_id=p_session_id;
  counted_time:=clock_timestamp();
  UPDATE app.cash_sessions SET counted_minor=p_counted_minor, expected_minor=expected,counted_at=counted_time,
    closed_at=CASE WHEN p_counted_minor=expected THEN counted_time ELSE NULL END
    WHERE organization_id=p_organization_id AND id=p_session_id RETURNING * INTO session;
  RETURN private.cash_session_result(session);
END
$$;

CREATE FUNCTION private.note_cash_session_difference(p_organization_id uuid,p_session_id uuid,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  session app.cash_sessions%ROWTYPE;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN jsonb_build_object('state','denied'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text,230026));
  SELECT * INTO session FROM app.cash_sessions s WHERE s.organization_id=p_organization_id AND s.id=p_session_id AND s.person_auth_user_id=actor FOR UPDATE;
  IF NOT FOUND OR NOT private.cash_session_can_collect(p_organization_id,session.site_id,actor) THEN RETURN jsonb_build_object('state','denied'); END IF;
  IF p_note IS NULL OR length(btrim(p_note)) NOT BETWEEN 1 AND 500 OR session.counted_at IS NULL OR session.counted_minor=session.expected_minor THEN RETURN jsonb_build_object('state','conflict'); END IF;
  IF session.closed_at IS NOT NULL THEN
    IF session.note=btrim(p_note) THEN RETURN private.cash_session_result(session); END IF;
    RETURN jsonb_build_object('state','conflict');
  END IF;
  UPDATE app.cash_sessions SET note=btrim(p_note),closed_at=clock_timestamp() WHERE organization_id=p_organization_id AND id=p_session_id RETURNING * INTO session;
  RETURN private.cash_session_result(session);
END
$$;

REVOKE ALL ON FUNCTION private.cash_session_can_collect(uuid,uuid,uuid), private.link_cash_session_movement(),
  private.cash_session_result(app.cash_sessions),private.cash_session_current(uuid,uuid),private.prepare_cash_opening(uuid,uuid,bigint),
  private.count_cash_session(uuid,uuid,bigint),private.note_cash_session_difference(uuid,uuid,text)
  FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.cash_session_current(uuid,uuid),private.prepare_cash_opening(uuid,uuid,bigint),
  private.count_cash_session(uuid,uuid,bigint),private.note_cash_session_difference(uuid,uuid,text) TO gymtrack_runtime;

COMMIT;
