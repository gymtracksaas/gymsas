BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

ALTER TABLE app.sites ADD COLUMN cash_closing_time time NOT NULL DEFAULT '06:00';
ALTER TABLE app.cash_sessions ADD COLUMN counted_by_auth_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT;
ALTER TABLE app.cash_sessions ADD COLUMN exceptional_reason text CHECK (exceptional_reason IS NULL OR length(btrim(exceptional_reason)) BETWEEN 1 AND 500);
ALTER TABLE app.cash_sessions ADD CONSTRAINT cash_exceptional_count_check CHECK (
  (counted_by_auth_user_id IS NULL OR counted_at IS NOT NULL)
  AND (exceptional_reason IS NULL OR closed_at IS NOT NULL)
);
CREATE INDEX cash_session_counter_idx ON app.cash_sessions(counted_by_auth_user_id);
CREATE INDEX cash_session_unclosed_site_idx ON app.cash_sessions(organization_id,site_id,opened_at,id) WHERE closed_at IS NULL;

CREATE FUNCTION private.cash_closing_deadline(p_opened_at timestamptz,p_zone text,p_time time)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT (CASE WHEN (p_opened_at AT TIME ZONE p_zone)::time < p_time
    THEN (p_opened_at AT TIME ZONE p_zone)::date+p_time
    ELSE (p_opened_at AT TIME ZONE p_zone)::date+1+p_time END) AT TIME ZONE p_zone
$$;

CREATE FUNCTION private.set_cash_closing_time(p_organization_id uuid,p_site_id uuid,p_time text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN jsonb_build_object('state','denied'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text,230026));
  IF NOT private.cash_session_is_owner(p_organization_id,actor) THEN RETURN jsonb_build_object('state','denied'); END IF;
  IF p_time IS NULL OR p_time !~ '^(0[0-9]|1[0-9]|2[0-3]):[0-5][0-9]$' THEN RETURN jsonb_build_object('state','conflict'); END IF;
  UPDATE app.sites SET cash_closing_time=p_time::time WHERE organization_id=p_organization_id AND id=p_site_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','denied'); END IF;
  RETURN jsonb_build_object('state','saved','id',p_site_id);
END
$$;

CREATE FUNCTION private.cash_late_overview(p_organization_id uuid,p_site_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid; owner boolean; own boolean; zone text; closing time;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN jsonb_build_object('state','denied'); END IF;
  owner:=private.cash_session_is_owner(p_organization_id,actor);
  own:=private.cash_session_can_collect(p_organization_id,p_site_id,actor);
  IF NOT (owner OR own) THEN RETURN jsonb_build_object('state','denied'); END IF;
  SELECT timezone,cash_closing_time INTO zone,closing FROM app.sites WHERE organization_id=p_organization_id AND id=p_site_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','denied'); END IF;
  RETURN jsonb_build_object('state','listed','closingTime',left(closing::text,5),
    'sessions',COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id',s.id,'person',COALESCE(person.display_name,'Personne'),
        'own',s.person_auth_user_id=actor,'openedAt',s.opened_at,'deadline',private.cash_closing_deadline(s.opened_at,zone,closing),
        'late',s.counted_at IS NULL AND now()>=private.cash_closing_deadline(s.opened_at,zone,closing),
        'exceptional',s.exceptional,
        'countedMinor',CASE WHEN s.exceptional THEN s.counted_minor::text END,
        'expectedMinor',CASE WHEN s.exceptional THEN s.expected_minor::text END) ORDER BY s.opened_at,s.id)
      FROM (SELECT session.*,owner AND session.person_auth_user_id<>actor AND (session.counted_by_auth_user_id IS NOT NULL
          OR NOT private.cash_session_can_collect(p_organization_id,p_site_id,session.person_auth_user_id)) AS exceptional
        FROM app.cash_sessions session WHERE session.organization_id=p_organization_id AND session.site_id=p_site_id AND session.closed_at IS NULL
        AND (owner OR session.person_auth_user_id=actor) ORDER BY session.opened_at,session.id LIMIT 100) s
      LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=s.organization_id AND auth_user_id=s.person_auth_user_id ORDER BY created_at DESC,id DESC LIMIT 1) person ON true
    ),'[]'::jsonb),
    'corrections',CASE WHEN owner THEN COALESCE((
      SELECT jsonb_agg(jsonb_build_object('sessionId',s.id,'paymentId',payment.id,'occurredAt',r.reversed_at,'amountMinor',payment.amount_minor::text,
        'returnedMinor',COALESCE(-returned.amount_minor,0)::text,'returnedAt',returned.occurred_at,'source',returned.source)
        ORDER BY r.reversed_at DESC,r.id DESC)
      FROM (
        SELECT reversed.* FROM app.payment_reversals reversed
        JOIN app.cash_movements received ON received.organization_id=reversed.organization_id AND received.payment_id=reversed.payment_id AND received.kind='received'
        JOIN app.cash_session_movements link ON link.organization_id=received.organization_id AND link.movement_id=received.id
        JOIN app.cash_sessions session ON session.organization_id=link.organization_id AND session.id=link.session_id
        WHERE reversed.organization_id=p_organization_id AND session.site_id=p_site_id
          AND session.closed_at IS NOT NULL AND reversed.reversed_at>=session.counted_at
        ORDER BY reversed.reversed_at DESC,reversed.id DESC LIMIT 25
      ) r
      JOIN app.cash_movements received ON received.organization_id=r.organization_id AND received.payment_id=r.payment_id AND received.kind='received'
      JOIN app.cash_session_movements link ON link.organization_id=received.organization_id AND link.movement_id=received.id
      JOIN app.cash_sessions s ON s.organization_id=link.organization_id AND s.id=link.session_id
      JOIN app.payments payment ON payment.organization_id=r.organization_id AND payment.id=r.payment_id
      LEFT JOIN app.cash_movements returned ON returned.organization_id=r.organization_id AND returned.payment_id=r.payment_id AND returned.kind='returned'
    ),'[]'::jsonb) ELSE '[]'::jsonb END);
END
$$;

CREATE FUNCTION private.cash_exceptional_closing(p_organization_id uuid,p_session_id uuid,p_action text,p_amount bigint,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid; s app.cash_sessions%ROWTYPE; expected bigint;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN jsonb_build_object('state','denied'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text,230026));
  IF NOT private.cash_session_is_owner(p_organization_id,actor) THEN RETURN jsonb_build_object('state','denied'); END IF;
  SELECT * INTO s FROM app.cash_sessions WHERE organization_id=p_organization_id AND id=p_session_id FOR UPDATE;
  IF NOT FOUND OR s.person_auth_user_id=actor THEN RETURN jsonb_build_object('state','denied'); END IF;
  IF p_action='count' THEN
    IF p_amount IS NULL OR p_amount<0 OR p_reason IS NOT NULL THEN RETURN jsonb_build_object('state','conflict'); END IF;
    IF s.counted_by_auth_user_id=actor AND s.counted_minor=p_amount THEN RETURN private.cash_session_result(s); END IF;
    IF s.closed_at IS NOT NULL OR s.counted_at IS NOT NULL OR private.cash_session_can_collect(p_organization_id,s.site_id,s.person_auth_user_id)
      THEN RETURN jsonb_build_object('state','conflict'); END IF;
    expected:=private.cash_session_balance(p_organization_id,s.id);
    UPDATE app.cash_sessions SET counted_by_auth_user_id=actor,counted_minor=p_amount,expected_minor=expected,counted_at=clock_timestamp()
      WHERE organization_id=p_organization_id AND id=s.id RETURNING * INTO s;
    INSERT INTO private.audit_events(id,actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id)
      VALUES(gen_random_uuid(),actor,'cash.exceptional.counted',p_organization_id,'cash_session',s.id,jsonb_build_object('amountMinor',p_amount::text),'payment',s.site_id);
    IF p_amount<>expected THEN
      PERFORM private.add_staff_notification(p_organization_id,NULL,NULL,'cash.handover.difference:'||s.id::text,
        'Un écart a été constaté lors du comptage exceptionnel d’une caisse.',
        '/dashboard/cash-sessions?organization='||p_organization_id::text||'&site='||s.site_id::text||'&view=handover');
    END IF;
  ELSIF p_action='close' THEN
    IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 OR p_amount IS NOT NULL OR s.counted_at IS NULL
      THEN RETURN jsonb_build_object('state','conflict'); END IF;
    IF s.closed_at IS NOT NULL THEN
      IF s.exceptional_reason=btrim(p_reason) THEN RETURN private.cash_session_result(s); END IF;
      RETURN jsonb_build_object('state','conflict');
    END IF;
    IF s.counted_by_auth_user_id IS NULL AND private.cash_session_can_collect(p_organization_id,s.site_id,s.person_auth_user_id)
      THEN RETURN jsonb_build_object('state','conflict'); END IF;
    UPDATE app.cash_sessions SET exceptional_reason=btrim(p_reason),note=btrim(p_reason),closed_at=clock_timestamp()
      WHERE organization_id=p_organization_id AND id=s.id RETURNING * INTO s;
    INSERT INTO private.audit_events(id,actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id)
      VALUES(gen_random_uuid(),actor,'cash.exceptional.closed',p_organization_id,'cash_session',s.id,'{}','payment',s.site_id);
  ELSE RETURN jsonb_build_object('state','conflict');
  END IF;
  RETURN private.cash_session_result(s);
END
$$;

CREATE FUNCTION private.cash_late_notice_needed(p_organization_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS(
    SELECT 1 FROM app.cash_sessions s JOIN app.sites site ON site.organization_id=s.organization_id AND site.id=s.site_id
    JOIN app.staff_memberships m ON m.organization_id=s.organization_id AND m.auth_user_id=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid AND m.revoked_at IS NULL
    JOIN app.organizations org ON org.id=s.organization_id AND org.status='active'
    WHERE s.organization_id=p_organization_id AND s.counted_at IS NULL AND now()>=private.cash_closing_deadline(s.opened_at,site.timezone,site.cash_closing_time)
      AND private.credential_gate_allows_business_access() AND (m.role='owner' OR (m.auth_user_id=s.person_auth_user_id AND private.cash_session_can_collect(p_organization_id,s.site_id,m.auth_user_id)))
      AND NOT EXISTS(SELECT 1 FROM app.staff_notifications n WHERE n.staff_membership_id=m.id AND n.event_key='cash.session.late:'||s.id::text)
  )
$$;

CREATE FUNCTION private.sync_cash_late_notices(p_organization_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid; s record; total integer:=0;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN 0; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text,230026));
  FOR s IN SELECT session.id,session.site_id,session.person_auth_user_id
    FROM app.cash_sessions session JOIN app.sites site ON site.organization_id=session.organization_id AND site.id=session.site_id
    WHERE session.organization_id=p_organization_id AND session.counted_at IS NULL AND now()>=private.cash_closing_deadline(session.opened_at,site.timezone,site.cash_closing_time)
      AND (private.cash_session_is_owner(p_organization_id,actor) OR (actor=session.person_auth_user_id AND private.cash_session_can_collect(p_organization_id,site.id,actor)))
      AND EXISTS(SELECT 1 FROM app.staff_memberships m WHERE m.organization_id=p_organization_id AND m.revoked_at IS NULL
        AND (m.role='owner' OR (m.auth_user_id=session.person_auth_user_id AND private.cash_session_can_collect(p_organization_id,site.id,m.auth_user_id)))
        AND NOT EXISTS(SELECT 1 FROM app.staff_notifications n WHERE n.staff_membership_id=m.id AND n.event_key='cash.session.late:'||session.id::text))
    ORDER BY session.opened_at,session.id LIMIT 25
  LOOP
    total:=total+private.add_staff_notification(p_organization_id,
      ARRAY(SELECT id FROM app.staff_memberships WHERE organization_id=p_organization_id AND revoked_at IS NULL
        AND (role='owner' OR (auth_user_id=s.person_auth_user_id AND private.cash_session_can_collect(p_organization_id,s.site_id,auth_user_id)))),
      NULL,'cash.session.late:'||s.id::text,'Une caisse est restée ouverte après l’heure de fermeture.',
      '/dashboard/cash-sessions?organization='||p_organization_id::text||'&site='||s.site_id::text);
  END LOOP;
  RETURN total;
END
$$;

CREATE FUNCTION private.cash_late_notice_on_payment()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF NEW.kind='received' AND NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid=NEW.person_auth_user_id
    AND EXISTS(
      SELECT 1 FROM app.cash_session_movements link
      JOIN app.cash_sessions session ON session.organization_id=link.organization_id AND session.id=link.session_id
      JOIN app.sites site ON site.organization_id=session.organization_id AND site.id=session.site_id
      WHERE link.organization_id=NEW.organization_id AND link.movement_id=NEW.id AND session.counted_at IS NULL
        AND NEW.occurred_at>=private.cash_closing_deadline(session.opened_at,site.timezone,site.cash_closing_time)
    ) THEN
    PERFORM private.sync_cash_late_notices(NEW.organization_id);
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER zz_late_cash_notice AFTER INSERT ON app.cash_movements
  FOR EACH ROW EXECUTE FUNCTION private.cash_late_notice_on_payment();
REVOKE ALL ON FUNCTION private.cash_late_notice_on_payment() FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;

CREATE FUNCTION private.revoke_ineligible_drawer_returns()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  org uuid; staff uuid; role_id uuid;
BEGIN
  IF actor IS NULL THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME='staff_memberships' THEN org:=NEW.organization_id; staff:=NEW.id;
  ELSIF TG_TABLE_NAME='site_assignments' THEN
    IF TG_OP='DELETE' THEN org:=OLD.organization_id;staff:=OLD.staff_membership_id;
    ELSE org:=NEW.organization_id;staff:=NEW.staff_membership_id; END IF;
  ELSE
    IF OLD.permission_key<>'payments.collect' THEN RETURN NULL; END IF;
    role_id:=OLD.staff_role_id;
    SELECT organization_id INTO org FROM app.staff_roles WHERE id=role_id;
  END IF;
  IF org IS NULL OR NOT private.cash_session_is_owner(org,actor) THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(org::text,230026));
  UPDATE app.cash_return_authorizations a SET state='revoked',ended_at=clock_timestamp(),ended_by_auth_user_id=actor
    WHERE a.organization_id=org AND a.state='pending'
      AND (a.staff_membership_id=staff OR (role_id IS NOT NULL AND EXISTS(SELECT 1 FROM app.staff_memberships m WHERE m.id=a.staff_membership_id AND m.custom_role_id=role_id)))
      AND NOT private.cash_session_can_collect(org,a.site_id,a.person_auth_user_id);
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER cash_return_staff_access_trigger AFTER UPDATE ON app.staff_memberships
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.revoke_ineligible_drawer_returns();
CREATE CONSTRAINT TRIGGER cash_return_site_access_trigger AFTER UPDATE OR DELETE ON app.site_assignments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.revoke_ineligible_drawer_returns();
CREATE CONSTRAINT TRIGGER cash_return_permission_access_trigger AFTER DELETE ON app.staff_role_permissions
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION private.revoke_ineligible_drawer_returns();

CREATE OR REPLACE FUNCTION private.cash_handover_list(p_organization_id uuid,p_site_id uuid,p_before uuid,p_status text,p_allow_other boolean)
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
    'openingMinor',s.opening_minor::text,'addedMinor',COALESCE(adjustments.amount,0)::text,'contested',COALESCE(adjustments.contested,false),'contests',COALESCE(contests.items,'[]'::jsonb),'corrections',COALESCE(correction.items,'[]'::jsonb),
    'history',jsonb_build_array(jsonb_build_object('round',1,'action','counted','person',CASE WHEN s.counted_by_auth_user_id IS NOT NULL THEN COALESCE(counter.display_name,'Propriétaire') ELSE COALESCE(person.display_name,'Personne') END,
      'occurredAt',s.counted_at,'countedMinor',s.counted_minor::text,'expectedMinor',s.expected_minor::text,'note',COALESCE(s.exceptional_reason,s.note)))||COALESCE(events.items,'[]'::jsonb)
    ) ORDER BY s.opened_at DESC,s.id DESC),'[]'::jsonb) INTO items
  FROM page s
  LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=s.organization_id AND auth_user_id=s.person_auth_user_id ORDER BY created_at DESC,id DESC LIMIT 1) person ON true
  LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=s.organization_id AND auth_user_id=s.counted_by_auth_user_id ORDER BY created_at DESC,id DESC LIMIT 1) counter ON true
  LEFT JOIN LATERAL (SELECT sum(a.amount_minor) AS amount,bool_or(a.kind='contested') AS contested FROM app.cash_session_adjustments a WHERE a.organization_id=s.organization_id AND a.session_id=s.id) adjustments ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('amountMinor',original.amount_minor::text,'reason',contest.reason)
      ORDER BY contest.occurred_at,contest.id) AS items
    FROM app.cash_session_adjustments contest
    JOIN app.cash_session_adjustments original ON original.organization_id=contest.organization_id AND original.id=contest.related_id
    WHERE contest.organization_id=s.organization_id AND contest.session_id=s.id AND contest.kind='contested'
  ) contests ON true
  LEFT JOIN LATERAL (
    SELECT jsonb_agg(jsonb_build_object('paymentId',r.payment_id,'occurredAt',r.reversed_at,'amountMinor',received.amount_minor::text,
      'returnedMinor',COALESCE(-returned.amount_minor,0)::text,'returnedAt',returned.occurred_at,'source',returned.source)
      ORDER BY r.reversed_at,r.id) AS items
    FROM app.cash_session_movements link
    JOIN app.cash_movements received ON received.organization_id=link.organization_id AND received.id=link.movement_id AND received.kind='received'
    JOIN app.payment_reversals r ON r.organization_id=received.organization_id AND r.payment_id=received.payment_id
    LEFT JOIN app.cash_movements returned ON returned.organization_id=r.organization_id AND returned.payment_id=r.payment_id AND returned.kind='returned'
    WHERE owner AND link.organization_id=s.organization_id AND link.session_id=s.id AND r.reversed_at>=s.counted_at
  ) correction ON true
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

CREATE OR REPLACE FUNCTION private.note_cash_session_difference(p_organization_id uuid,p_session_id uuid,p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  session app.cash_sessions%ROWTYPE;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN jsonb_build_object('state','denied'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text,230026));
  SELECT * INTO session FROM app.cash_sessions s WHERE s.organization_id=p_organization_id AND s.id=p_session_id AND s.person_auth_user_id=actor FOR UPDATE;
  IF NOT FOUND OR NOT private.cash_session_can_collect(p_organization_id,session.site_id,actor) THEN RETURN jsonb_build_object('state','denied'); END IF;
  IF session.counted_by_auth_user_id IS NOT NULL OR p_note IS NULL OR length(btrim(p_note)) NOT BETWEEN 1 AND 500 OR session.counted_at IS NULL OR session.counted_minor=session.expected_minor THEN RETURN jsonb_build_object('state','conflict'); END IF;
  IF session.closed_at IS NOT NULL THEN
    IF session.note=btrim(p_note) THEN RETURN private.cash_session_result(session); END IF;
    RETURN jsonb_build_object('state','conflict');
  END IF;
  UPDATE app.cash_sessions SET note=btrim(p_note),closed_at=clock_timestamp() WHERE organization_id=p_organization_id AND id=p_session_id RETURNING * INTO session;
  RETURN private.cash_session_result(session);
END
$$;

CREATE FUNCTION private.payment_entered_late_cash(p_organization_id uuid,p_payment_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT EXISTS(
    SELECT 1 FROM app.cash_movements movement
    JOIN app.cash_session_movements link ON link.organization_id=movement.organization_id AND link.movement_id=movement.id
    JOIN app.cash_sessions session ON session.organization_id=link.organization_id AND session.id=link.session_id
    JOIN app.sites site ON site.organization_id=session.organization_id AND site.id=session.site_id
    WHERE movement.organization_id=p_organization_id AND movement.payment_id=p_payment_id AND movement.kind='received'
      AND session.counted_at IS NULL AND movement.occurred_at>=private.cash_closing_deadline(session.opened_at,site.timezone,site.cash_closing_time)
      AND private.credential_gate_allows_business_access()
      AND (private.cash_session_is_owner(p_organization_id,NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid)
        OR (movement.person_auth_user_id=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid
          AND private.cash_session_can_collect(p_organization_id,session.site_id,movement.person_auth_user_id)))
  )
$$;
REVOKE ALL ON FUNCTION private.payment_entered_late_cash(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.payment_entered_late_cash(uuid,uuid) TO gymtrack_runtime;

REVOKE ALL ON FUNCTION private.cash_closing_deadline(timestamptz,text,time),private.set_cash_closing_time(uuid,uuid,text),
  private.cash_late_overview(uuid,uuid),private.cash_exceptional_closing(uuid,uuid,text,bigint,text),private.cash_late_notice_needed(uuid),
  private.sync_cash_late_notices(uuid),private.revoke_ineligible_drawer_returns() FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.set_cash_closing_time(uuid,uuid,text),private.cash_late_overview(uuid,uuid),
  private.cash_exceptional_closing(uuid,uuid,text,bigint,text),private.cash_late_notice_needed(uuid),private.sync_cash_late_notices(uuid) TO gymtrack_runtime;
COMMIT;
