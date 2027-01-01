BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.staff_role_permissions DROP CONSTRAINT staff_role_permissions_key_check;
ALTER TABLE app.staff_role_permissions ADD CONSTRAINT staff_role_permissions_key_check CHECK (permission_key IN (
  'members.read','members.create','members.update','members.move','members.archive',
  'plans.read','memberships.read','memberships.create','memberships.update',
  'periods.read','periods.generate','payments.read','payments.collect','payments.price.change','payments.summary.read',
  'closures.manage','receipts.find','schedule.read','schedule.edit','cash.handover.read'
));

CREATE TABLE app.cash_handover_events (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  session_id uuid NOT NULL,
  round integer NOT NULL CHECK (round > 0),
  action text NOT NULL CHECK (action IN ('confirmed','reopened','counted','noted')),
  actor_auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  counted_minor bigint CHECK (counted_minor >= 0),
  expected_minor bigint,
  note text CHECK (note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500),
  UNIQUE (organization_id,session_id,round,action),
  FOREIGN KEY (organization_id,session_id) REFERENCES app.cash_sessions(organization_id,id) ON DELETE RESTRICT,
  CHECK ((action IN ('counted','confirmed') AND counted_minor IS NOT NULL AND expected_minor IS NOT NULL)
    OR (action IN ('reopened','noted') AND counted_minor IS NULL AND expected_minor IS NULL AND note IS NOT NULL))
);

CREATE INDEX cash_sessions_closed_site_idx ON app.cash_sessions(organization_id,site_id,opened_at DESC,id DESC) WHERE closed_at IS NOT NULL;
CREATE INDEX cash_handover_actor_idx ON app.cash_handover_events(actor_auth_user_id);
ALTER TABLE app.cash_handover_events OWNER TO postgres;
ALTER TABLE app.cash_handover_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.cash_handover_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.cash_handover_events FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT SELECT ON app.cash_handover_events TO gymtrack_runtime;
CREATE POLICY credential_gate_business_access ON app.cash_handover_events AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY cash_handover_owner_select ON app.cash_handover_events FOR SELECT TO gymtrack_runtime
  USING (organization_id=ANY((SELECT private.actor_owner_organization_ids())::uuid[]));
CREATE TRIGGER cash_handover_append_only_trigger BEFORE UPDATE OR DELETE ON app.cash_handover_events
  FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();

CREATE FUNCTION private.cash_handover_difference_notice()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid=NEW.person_auth_user_id
    AND OLD.counted_at IS NULL AND NEW.counted_at IS NOT NULL AND NEW.counted_minor<>NEW.expected_minor THEN
    PERFORM private.add_staff_notification(NEW.organization_id,
      ARRAY(SELECT id FROM app.staff_memberships WHERE organization_id=NEW.organization_id AND role='owner' AND revoked_at IS NULL),
      NULL,'cash.handover.difference:'||NEW.id::text,'Un écart a été constaté lors du comptage d’une caisse.',
      '/dashboard/cash-sessions?organization='||NEW.organization_id::text||'&site='||NEW.site_id::text||'&view=handover');
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER cash_handover_difference_trigger AFTER UPDATE OF counted_at ON app.cash_sessions
  FOR EACH ROW EXECUTE FUNCTION private.cash_handover_difference_notice();

CREATE FUNCTION private.cash_handover_list(p_organization_id uuid,p_site_id uuid,p_before uuid,p_status text,p_allow_other boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  owner boolean; other_allowed boolean; own_allowed boolean; items jsonb;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access()
    OR p_status IS NULL OR p_status NOT IN ('all','awaiting','confirmed','reopened') THEN RETURN jsonb_build_object('state','denied'); END IF;
  owner:=private.cash_session_is_owner(p_organization_id,actor);
  own_allowed:=private.cash_session_can_collect(p_organization_id,p_site_id,actor);
  other_allowed:=owner OR (COALESCE(p_allow_other,false) AND EXISTS (
    SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id=m.organization_id
    JOIN app.site_assignments a ON a.organization_id=m.organization_id AND a.staff_membership_id=m.id
    JOIN app.staff_role_permissions p ON p.staff_role_id=m.custom_role_id
    WHERE m.organization_id=p_organization_id AND m.auth_user_id=actor AND m.revoked_at IS NULL AND o.status='active'
      AND a.site_id=p_site_id AND a.revoked_at IS NULL AND p.permission_key='cash.handover.read'));
  IF NOT owner AND NOT own_allowed AND NOT other_allowed THEN RETURN jsonb_build_object('state','denied'); END IF;
  IF NOT EXISTS (SELECT 1 FROM app.sites WHERE organization_id=p_organization_id AND id=p_site_id) THEN RETURN jsonb_build_object('state','denied'); END IF;
  IF p_before IS NOT NULL AND NOT EXISTS (SELECT 1 FROM app.cash_sessions WHERE organization_id=p_organization_id AND site_id=p_site_id AND id=p_before
      AND (other_allowed OR person_auth_user_id=actor) AND closed_at IS NOT NULL) THEN RETURN jsonb_build_object('state','denied'); END IF;
  WITH selected AS NOT MATERIALIZED (
    SELECT s.*, COALESCE(last.round,1) AS round,
      CASE last.action WHEN 'confirmed' THEN 'confirmed' WHEN 'reopened' THEN 'reopened'
        WHEN 'counted' THEN CASE WHEN last.counted_minor=last.expected_minor THEN 'awaiting' ELSE 'note' END
        WHEN 'noted' THEN 'awaiting' ELSE 'awaiting' END AS handover_state
    FROM app.cash_sessions s
    LEFT JOIN LATERAL (SELECT e.round,e.action,e.counted_minor,e.expected_minor FROM app.cash_handover_events e
      WHERE e.organization_id=s.organization_id AND e.session_id=s.id ORDER BY e.round DESC,CASE e.action WHEN 'confirmed' THEN 4 WHEN 'noted' THEN 3 WHEN 'counted' THEN 2 ELSE 1 END DESC LIMIT 1) last ON true
    WHERE s.organization_id=p_organization_id AND s.site_id=p_site_id AND s.closed_at IS NOT NULL
      AND (other_allowed OR s.person_auth_user_id=actor)
      AND (p_before IS NULL OR (s.opened_at,s.id)<(SELECT opened_at,id FROM app.cash_sessions WHERE organization_id=p_organization_id AND site_id=p_site_id AND id=p_before))
  ), page AS (
    SELECT * FROM selected WHERE p_status='all' OR handover_state=p_status OR (p_status='reopened' AND handover_state='note')
    ORDER BY opened_at DESC,id DESC LIMIT 26
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id',s.id,'openedAt',s.opened_at,'person',COALESCE(person.display_name,'Personne'),
    'own',s.person_auth_user_id=actor,'canCount',CASE WHEN private.cash_session_can_collect(p_organization_id,p_site_id,s.person_auth_user_id) THEN s.person_auth_user_id=actor ELSE owner END,'round',s.round,'handoverState',s.handover_state,
    'openingMinor',s.opening_minor::text,'addedMinor',COALESCE(adjustments.amount,0)::text,'contested',COALESCE(adjustments.contested,false),'contests',COALESCE(contests.items,'[]'::jsonb),
    'history',jsonb_build_array(jsonb_build_object('round',1,'action','counted','person',COALESCE(person.display_name,'Personne'),
      'occurredAt',s.counted_at,'countedMinor',s.counted_minor::text,'expectedMinor',s.expected_minor::text,'note',s.note))||COALESCE(events.items,'[]'::jsonb)
    ) ORDER BY s.opened_at DESC,s.id DESC),'[]'::jsonb) INTO items
  FROM page s
  LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=s.organization_id AND auth_user_id=s.person_auth_user_id ORDER BY created_at DESC,id DESC LIMIT 1) person ON true
  LEFT JOIN LATERAL (SELECT sum(a.amount_minor) AS amount,bool_or(a.kind='contested') AS contested FROM app.cash_session_adjustments a WHERE a.organization_id=s.organization_id AND a.session_id=s.id) adjustments ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('amountMinor',original.amount_minor::text,'reason',contest.reason)
      ORDER BY contest.occurred_at,contest.id) AS items
    FROM app.cash_session_adjustments contest
    JOIN app.cash_session_adjustments original ON original.organization_id=contest.organization_id AND original.id=contest.related_id
    WHERE contest.organization_id=s.organization_id AND contest.session_id=s.id AND contest.kind='contested'
  ) contests ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('round',e.round,'action',e.action,'person',COALESCE(author.display_name,'Personne'),
      'occurredAt',e.occurred_at,'countedMinor',e.counted_minor::text,'expectedMinor',e.expected_minor::text,'note',e.note)
      ORDER BY e.round,CASE e.action WHEN 'reopened' THEN 1 WHEN 'counted' THEN 2 WHEN 'noted' THEN 3 ELSE 4 END) AS items
    FROM app.cash_handover_events e
    LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=e.organization_id AND auth_user_id=e.actor_auth_user_id ORDER BY created_at DESC,id DESC LIMIT 1) author ON true
    WHERE e.organization_id=s.organization_id AND e.session_id=s.id
  ) events ON true;
  RETURN jsonb_build_object('state','listed','items',items);
END
$$;

CREATE FUNCTION private.cash_handover_command(p_organization_id uuid,p_session_id uuid,p_request_id uuid,p_round integer,p_action text,p_amount bigint,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  s app.cash_sessions%ROWTYPE; last app.cash_handover_events%ROWTYPE; previous app.cash_handover_events%ROWTYPE;
  count_event app.cash_handover_events%ROWTYPE; current_round integer; saved_round integer;
  counted bigint; expected bigint; written_note text;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN jsonb_build_object('state','denied'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text,230026));
  SELECT * INTO s FROM app.cash_sessions WHERE organization_id=p_organization_id AND id=p_session_id AND closed_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND OR (p_action IN ('confirmed','reopened') AND NOT private.cash_session_is_owner(p_organization_id,actor))
    OR (p_action IN ('counted','noted') AND NOT CASE WHEN private.cash_session_can_collect(p_organization_id,s.site_id,s.person_auth_user_id)
      THEN s.person_auth_user_id=actor ELSE private.cash_session_is_owner(p_organization_id,actor) END)
    OR p_action IS NULL OR p_action NOT IN ('confirmed','reopened','counted','noted') THEN RETURN jsonb_build_object('state','denied'); END IF;
  IF p_request_id IS NULL OR p_round IS NULL OR p_round<1 OR p_round>=2147483647
    OR ((p_action='counted') IS DISTINCT FROM (p_amount IS NOT NULL))
    OR ((p_action IN ('reopened','noted')) IS DISTINCT FROM (p_note IS NOT NULL)) THEN RETURN jsonb_build_object('state','conflict'); END IF;
  SELECT * INTO previous FROM app.cash_handover_events WHERE id=p_request_id AND organization_id=p_organization_id;
  IF FOUND THEN
    IF previous.actor_auth_user_id=actor AND previous.session_id=s.id AND previous.action=p_action
      AND previous.round=(CASE WHEN p_action='reopened' THEN p_round+1 ELSE p_round END)
      AND (p_action<>'counted' OR previous.counted_minor IS NOT DISTINCT FROM p_amount)
      AND (p_action NOT IN ('reopened','noted') OR previous.note IS NOT DISTINCT FROM btrim(p_note)) THEN
      RETURN jsonb_build_object('state','saved','id',previous.id);
    END IF;
    RETURN jsonb_build_object('state','conflict');
  END IF;
  SELECT * INTO last FROM app.cash_handover_events WHERE organization_id=p_organization_id AND session_id=s.id ORDER BY round DESC,CASE action WHEN 'confirmed' THEN 4 WHEN 'noted' THEN 3 WHEN 'counted' THEN 2 ELSE 1 END DESC LIMIT 1;
  current_round:=COALESCE(last.round,1);
  IF current_round<>p_round THEN RETURN jsonb_build_object('state','conflict'); END IF;
  saved_round:=current_round;
  IF p_action='reopened' THEN
    IF last.action IS DISTINCT FROM 'confirmed' OR p_note IS NULL OR length(btrim(p_note)) NOT BETWEEN 1 AND 500 OR p_amount IS NOT NULL THEN RETURN jsonb_build_object('state','conflict'); END IF;
    saved_round:=current_round+1; written_note:=btrim(p_note);
  ELSIF p_action='counted' THEN
    IF last.action IS DISTINCT FROM 'reopened' OR p_amount IS NULL OR p_amount<0 OR p_note IS NOT NULL THEN RETURN jsonb_build_object('state','conflict'); END IF;
    counted:=p_amount; expected:=s.expected_minor;
  ELSIF p_action='noted' THEN
    IF last.action IS DISTINCT FROM 'counted' OR last.counted_minor=last.expected_minor OR p_amount IS NOT NULL OR p_note IS NULL OR length(btrim(p_note)) NOT BETWEEN 1 AND 500 THEN RETURN jsonb_build_object('state','conflict'); END IF;
    written_note:=btrim(p_note);
  ELSE
    IF p_amount IS NOT NULL OR p_note IS NOT NULL THEN RETURN jsonb_build_object('state','conflict'); END IF;
    IF last.id IS NULL THEN counted:=s.counted_minor; expected:=s.expected_minor; written_note:=s.note;
    ELSIF last.action IN ('counted','noted') THEN
      SELECT * INTO count_event FROM app.cash_handover_events WHERE organization_id=p_organization_id AND session_id=s.id AND round=current_round AND action='counted';
      IF NOT FOUND OR (count_event.counted_minor<>count_event.expected_minor AND last.action<>'noted') THEN RETURN jsonb_build_object('state','conflict'); END IF;
      counted:=count_event.counted_minor; expected:=count_event.expected_minor; written_note:=last.note;
    ELSE RETURN jsonb_build_object('state','conflict'); END IF;
  END IF;
  INSERT INTO app.cash_handover_events(id,organization_id,session_id,round,action,actor_auth_user_id,counted_minor,expected_minor,note)
    VALUES(p_request_id,p_organization_id,s.id,saved_round,p_action,actor,counted,expected,written_note);
  INSERT INTO private.audit_events(id,actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id)
    VALUES(gen_random_uuid(),actor,'cash.handover.'||p_action,p_organization_id,'cash_session',s.id,jsonb_build_object('round',saved_round),'payment',s.site_id);
  IF p_action='counted' AND counted<>expected THEN
    PERFORM private.add_staff_notification(p_organization_id,
      ARRAY(SELECT id FROM app.staff_memberships WHERE organization_id=p_organization_id AND role='owner' AND revoked_at IS NULL),
      NULL,'cash.handover.difference:'||s.id::text,'Un écart a été constaté lors du comptage d’une caisse.',
      '/dashboard/cash-sessions?organization='||p_organization_id::text||'&site='||s.site_id::text||'&view=handover');
  END IF;
  RETURN jsonb_build_object('state','saved','id',p_request_id);
END
$$;

REVOKE ALL ON FUNCTION private.cash_handover_difference_notice(),private.cash_handover_list(uuid,uuid,uuid,text,boolean),private.cash_handover_command(uuid,uuid,uuid,integer,text,bigint,text)
  FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.cash_handover_list(uuid,uuid,uuid,text,boolean),private.cash_handover_command(uuid,uuid,uuid,integer,text,bigint,text) TO gymtrack_runtime;
COMMIT;
