BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

CREATE TABLE app.cash_session_adjustments (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  session_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('added','cancelled_opening','cancelled_addition','contested')),
  amount_minor bigint NOT NULL,
  giver_auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  recorded_by_auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  related_id uuid REFERENCES app.cash_session_adjustments(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (organization_id,session_id) REFERENCES app.cash_sessions(organization_id,id) ON DELETE RESTRICT,
  CHECK ((kind='added' AND amount_minor>0 AND related_id IS NULL) OR
    (kind='cancelled_opening' AND amount_minor<0 AND related_id IS NULL) OR
    (kind='cancelled_addition' AND amount_minor<0 AND related_id IS NOT NULL) OR
    (kind='contested' AND amount_minor=0 AND related_id IS NOT NULL))
);
CREATE INDEX cash_session_adjustments_session_idx ON app.cash_session_adjustments(organization_id,session_id,occurred_at,id);
CREATE INDEX cash_session_adjustments_giver_idx ON app.cash_session_adjustments(giver_auth_user_id);
CREATE INDEX cash_session_adjustments_recorder_idx ON app.cash_session_adjustments(recorded_by_auth_user_id);
CREATE INDEX cash_session_adjustments_related_idx ON app.cash_session_adjustments(related_id);
CREATE UNIQUE INDEX cash_session_cancel_opening_once_idx ON app.cash_session_adjustments(session_id) WHERE kind='cancelled_opening';
CREATE UNIQUE INDEX cash_session_cancel_addition_once_idx ON app.cash_session_adjustments(related_id) WHERE kind='cancelled_addition';
CREATE UNIQUE INDEX cash_session_contest_once_idx ON app.cash_session_adjustments(related_id,recorded_by_auth_user_id) WHERE kind='contested';

CREATE TABLE app.cash_return_authorizations (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  site_id uuid NOT NULL,
  person_auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  staff_membership_id uuid NOT NULL,
  authorized_by_auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  authorized_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  amount_minor bigint NOT NULL CHECK (amount_minor>0),
  held_minor bigint NOT NULL CHECK (held_minor>=amount_minor),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','confirmed','revoked','invalidated')),
  ended_at timestamptz,
  ended_by_auth_user_id uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  movement_id uuid UNIQUE REFERENCES app.cash_movements(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (organization_id,payment_id) REFERENCES app.payments(organization_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id,site_id) REFERENCES app.sites(organization_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id,staff_membership_id) REFERENCES app.staff_memberships(organization_id,id) ON DELETE RESTRICT,
  CHECK ((state='pending')=(ended_at IS NULL)),
  CHECK ((state='confirmed')=(movement_id IS NOT NULL))
);
CREATE UNIQUE INDEX cash_return_pending_payment_idx ON app.cash_return_authorizations(organization_id,payment_id) WHERE state='pending';
CREATE INDEX cash_return_payment_idx ON app.cash_return_authorizations(organization_id,payment_id);
CREATE INDEX cash_return_site_idx ON app.cash_return_authorizations(organization_id,site_id);
CREATE INDEX cash_return_staff_idx ON app.cash_return_authorizations(organization_id,staff_membership_id);
CREATE INDEX cash_return_person_idx ON app.cash_return_authorizations(person_auth_user_id,organization_id,site_id,authorized_at DESC);
CREATE INDEX cash_return_authorized_by_idx ON app.cash_return_authorizations(authorized_by_auth_user_id);
CREATE INDEX cash_return_ended_by_idx ON app.cash_return_authorizations(ended_by_auth_user_id);

ALTER TABLE app.cash_session_adjustments OWNER TO postgres;
ALTER TABLE app.cash_return_authorizations OWNER TO postgres;
ALTER TABLE app.cash_session_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.cash_session_adjustments FORCE ROW LEVEL SECURITY;
ALTER TABLE app.cash_return_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.cash_return_authorizations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.cash_session_adjustments,app.cash_return_authorizations FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT SELECT ON app.cash_session_adjustments,app.cash_return_authorizations TO gymtrack_runtime;
CREATE POLICY credential_gate_business_access ON app.cash_session_adjustments AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY cash_session_adjustments_owner_select ON app.cash_session_adjustments FOR SELECT TO gymtrack_runtime
  USING (organization_id=ANY((SELECT private.actor_owner_organization_ids())::uuid[]));
CREATE POLICY credential_gate_business_access ON app.cash_return_authorizations AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY cash_return_authorizations_owner_select ON app.cash_return_authorizations FOR SELECT TO gymtrack_runtime
  USING (organization_id=ANY((SELECT private.actor_owner_organization_ids())::uuid[]));
CREATE TRIGGER cash_session_adjustments_append_only_trigger BEFORE UPDATE OR DELETE ON app.cash_session_adjustments
  FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();

CREATE FUNCTION private.cash_session_is_owner(p_organization_id uuid,p_actor uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id=m.organization_id
    WHERE m.organization_id=p_organization_id AND m.auth_user_id=p_actor AND m.role='owner' AND m.revoked_at IS NULL AND o.status='active')
$$;

CREATE FUNCTION private.cash_session_balance(p_organization_id uuid,p_session_id uuid)
RETURNS bigint LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT s.opening_minor + COALESCE((SELECT sum(m.amount_minor)::bigint FROM app.cash_session_movements l
    JOIN app.cash_movements m ON m.id=l.movement_id AND m.organization_id=l.organization_id
    WHERE l.organization_id=s.organization_id AND l.session_id=s.id),0)
    + COALESCE((SELECT sum(a.amount_minor)::bigint FROM app.cash_session_adjustments a
    WHERE a.organization_id=s.organization_id AND a.session_id=s.id),0)
  FROM app.cash_sessions s WHERE s.organization_id=p_organization_id AND s.id=p_session_id
$$;

CREATE OR REPLACE FUNCTION private.count_cash_session(p_organization_id uuid,p_session_id uuid,p_counted_minor bigint)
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
  expected:=private.cash_session_balance(p_organization_id,p_session_id);
  counted_time:=clock_timestamp();
  UPDATE app.cash_sessions SET counted_minor=p_counted_minor,expected_minor=expected,counted_at=counted_time,
    closed_at=CASE WHEN p_counted_minor=expected THEN counted_time ELSE NULL END WHERE organization_id=p_organization_id AND id=p_session_id RETURNING * INTO session;
  RETURN private.cash_session_result(session);
END
$$;

CREATE FUNCTION private.cash_session_adjustment(p_organization_id uuid,p_session_id uuid,p_request_id uuid,p_action text,p_giver_id uuid,p_amount_minor bigint,p_related_id uuid,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  session app.cash_sessions%ROWTYPE;
  original app.cash_session_adjustments%ROWTYPE;
  previous app.cash_session_adjustments%ROWTYPE;
  giver uuid;
  giver_staff uuid;
  owner boolean;
  amount bigint;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN jsonb_build_object('state','denied'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text,230026));
  SELECT * INTO session FROM app.cash_sessions s WHERE s.organization_id=p_organization_id AND s.id=p_session_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','denied'); END IF;
  owner:=private.cash_session_is_owner(p_organization_id,actor);
  IF NOT owner AND NOT private.cash_session_can_collect(p_organization_id,session.site_id,actor) THEN RETURN jsonb_build_object('state','denied'); END IF;
  IF p_reason IS NULL OR length(btrim(p_reason)) NOT BETWEEN 1 AND 500 OR p_request_id IS NULL THEN RETURN jsonb_build_object('state','conflict'); END IF;
  IF p_action='added' THEN
    IF NOT owner AND session.person_auth_user_id<>actor THEN RETURN jsonb_build_object('state','denied'); END IF;
    SELECT m.auth_user_id,m.id INTO giver,giver_staff FROM app.staff_memberships m WHERE m.organization_id=p_organization_id AND m.id=p_giver_id AND m.revoked_at IS NULL AND (m.role='owner' OR EXISTS(SELECT 1 FROM app.site_assignments sa WHERE sa.organization_id=p_organization_id AND sa.staff_membership_id=m.id AND sa.site_id=session.site_id AND sa.revoked_at IS NULL));
    IF giver IS NULL OR p_amount_minor IS NULL OR p_amount_minor<=0 OR p_related_id IS NOT NULL THEN RETURN jsonb_build_object('state','conflict'); END IF;
    amount:=p_amount_minor;
  ELSIF p_action='cancelled_opening' THEN
    IF NOT owner AND session.person_auth_user_id<>actor THEN RETURN jsonb_build_object('state','denied'); END IF;
    giver:=session.person_auth_user_id; amount:=-session.opening_minor;
    IF amount>=0 OR p_related_id IS NOT NULL THEN RETURN jsonb_build_object('state','conflict'); END IF;
  ELSIF p_action IN ('cancelled_addition','contested') THEN
    SELECT * INTO original FROM app.cash_session_adjustments a WHERE a.organization_id=p_organization_id AND a.session_id=p_session_id AND a.id=p_related_id AND a.kind='added';
    IF NOT FOUND THEN RETURN jsonb_build_object('state','denied'); END IF;
    giver:=original.giver_auth_user_id;
    IF p_action='contested' THEN
      IF NOT owner AND giver<>actor THEN RETURN jsonb_build_object('state','denied'); END IF;
      amount:=0;
    ELSE
      IF NOT owner AND session.person_auth_user_id<>actor THEN RETURN jsonb_build_object('state','denied'); END IF;
      amount:=-original.amount_minor;
    END IF;
  ELSE RETURN jsonb_build_object('state','conflict');
  END IF;
  SELECT * INTO previous FROM app.cash_session_adjustments a WHERE a.id=p_request_id AND a.organization_id=p_organization_id;
  IF FOUND THEN
    IF previous.session_id=p_session_id AND previous.kind=p_action AND previous.amount_minor=amount AND previous.giver_auth_user_id=giver AND previous.recorded_by_auth_user_id=actor AND previous.related_id IS NOT DISTINCT FROM p_related_id AND previous.reason=btrim(p_reason) THEN
      RETURN jsonb_build_object('state','saved','id',previous.id);
    END IF;
    RETURN jsonb_build_object('state','conflict');
  END IF;
  IF p_action<>'contested' AND session.counted_at IS NOT NULL THEN RETURN jsonb_build_object('state','conflict'); END IF;
  IF amount<0 AND private.cash_session_balance(p_organization_id,p_session_id)<-amount THEN RETURN jsonb_build_object('state','insufficient'); END IF;
  IF (p_action='cancelled_opening' AND EXISTS(SELECT 1 FROM app.cash_session_adjustments a WHERE a.session_id=p_session_id AND a.kind=p_action))
    OR (p_action='cancelled_addition' AND EXISTS(SELECT 1 FROM app.cash_session_adjustments a WHERE a.related_id=p_related_id AND a.kind=p_action))
    OR (p_action='contested' AND EXISTS(SELECT 1 FROM app.cash_session_adjustments a WHERE a.related_id=p_related_id AND a.kind=p_action AND a.recorded_by_auth_user_id=actor)) THEN
    RETURN jsonb_build_object('state','conflict');
  END IF;
  INSERT INTO app.cash_session_adjustments(id,organization_id,session_id,kind,amount_minor,giver_auth_user_id,recorded_by_auth_user_id,related_id,reason)
    VALUES(p_request_id,p_organization_id,p_session_id,p_action,amount,giver,actor,p_related_id,btrim(p_reason));
  IF p_action='added' THEN
    PERFORM private.add_staff_notification(p_organization_id,ARRAY[giver_staff],NULL,'cash.added:'||p_request_id::text,
      'Un ajout d’argent a été enregistré en votre nom.','/dashboard/cash-sessions?organization='||p_organization_id::text);
  ELSIF p_action='contested' THEN
    PERFORM private.add_staff_notification(p_organization_id,NULL,NULL,'cash.contested:'||p_request_id::text,
      'Un ajout de caisse est contesté.','/dashboard/cash-sessions?organization='||p_organization_id::text);
  END IF;
  RETURN jsonb_build_object('state','saved','id',p_request_id);
END
$$;

CREATE FUNCTION private.cash_session_details(p_organization_id uuid,p_site_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  own jsonb; owner boolean;
BEGIN
  own:=private.cash_session_current(p_organization_id,p_site_id);
  IF own->>'state'='denied' THEN RETURN own; END IF;
  owner:=private.cash_session_is_owner(p_organization_id,actor);
  RETURN own || jsonb_build_object(
    'people',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',m.id,'name',COALESCE(m.display_name,'Personne'),'collects',private.cash_session_can_collect(p_organization_id,p_site_id,m.auth_user_id)) ORDER BY m.display_name,m.id)
      FROM (SELECT sm.id,sm.display_name,sm.auth_user_id FROM app.staff_memberships sm WHERE sm.organization_id=p_organization_id AND sm.revoked_at IS NULL
        AND (owner OR sm.role='owner' OR EXISTS(SELECT 1 FROM app.site_assignments sa WHERE sa.organization_id=sm.organization_id AND sa.staff_membership_id=sm.id AND sa.site_id=p_site_id AND sa.revoked_at IS NULL)) ORDER BY sm.display_name,sm.id LIMIT 100) m),'[]'::jsonb),
    'adjustments',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'kind',a.kind,'amountMinor',a.amount_minor::text,'reason',a.reason,'relatedId',a.related_id,'occurredAt',a.occurred_at,
        'giver',COALESCE(g.display_name,'Personne'),'recorder',COALESCE(r.display_name,'Personne'),'isGiver',a.giver_auth_user_id=actor,'sessionId',a.session_id,'canCancel',a.session_open AND (owner OR a.session_person=actor)) ORDER BY a.occurred_at,a.id)
      FROM (SELECT x.*,s.counted_at IS NULL AS session_open,s.person_auth_user_id AS session_person FROM app.cash_session_adjustments x JOIN app.cash_sessions s ON s.organization_id=x.organization_id AND s.id=x.session_id WHERE x.organization_id=p_organization_id AND s.site_id=p_site_id AND (owner OR s.person_auth_user_id=actor OR x.giver_auth_user_id=actor) ORDER BY x.occurred_at DESC,x.id LIMIT 100) a
      LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=p_organization_id AND auth_user_id=a.giver_auth_user_id ORDER BY created_at DESC LIMIT 1) g ON true
      LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=p_organization_id AND auth_user_id=a.recorded_by_auth_user_id ORDER BY created_at DESC LIMIT 1) r ON true),'[]'::jsonb),
    'ownerSessions',CASE WHEN owner THEN COALESCE((SELECT jsonb_agg(private.cash_session_result(s) || jsonb_build_object('person',COALESCE(m.display_name,'Personne')) ORDER BY s.opened_at DESC)
      FROM (SELECT * FROM app.cash_sessions WHERE organization_id=p_organization_id AND site_id=p_site_id ORDER BY opened_at DESC,id LIMIT 25) s
      LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=p_organization_id AND auth_user_id=s.person_auth_user_id ORDER BY created_at DESC LIMIT 1) m ON true),'[]'::jsonb) ELSE '[]'::jsonb END
  );
END
$$;

CREATE FUNCTION private.authorize_cash_drawer_return(p_organization_id uuid,p_payment_id uuid,p_staff_id uuid,p_site_id uuid,p_amount_minor bigint,p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  person uuid;
  due bigint; held bigint;
  previous app.cash_return_authorizations%ROWTYPE;
  ended record;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN jsonb_build_object('state','denied'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text,230026));
  IF NOT private.cash_session_is_owner(p_organization_id,actor) THEN RETURN jsonb_build_object('state','denied'); END IF;
  SELECT m.auth_user_id INTO person FROM app.staff_memberships m WHERE m.organization_id=p_organization_id AND m.id=p_staff_id AND m.revoked_at IS NULL;
  IF person IS NULL OR NOT private.cash_session_can_collect(p_organization_id,p_site_id,person) THEN RETURN jsonb_build_object('state','denied'); END IF;
  SELECT * INTO previous FROM app.cash_return_authorizations a WHERE a.organization_id=p_organization_id AND a.id=p_request_id;
  IF FOUND THEN
    IF previous.payment_id=p_payment_id AND previous.staff_membership_id=p_staff_id AND previous.site_id=p_site_id AND previous.amount_minor=p_amount_minor AND previous.authorized_by_auth_user_id=actor THEN
      RETURN jsonb_build_object('state',previous.state,'id',previous.id);
    END IF;
    RETURN jsonb_build_object('state','conflict');
  END IF;
  IF NOT EXISTS(SELECT 1 FROM app.payment_reversals r WHERE r.organization_id=p_organization_id AND r.payment_id=p_payment_id) THEN RETURN jsonb_build_object('state','conflict'); END IF;
  SELECT x.due_minor,x.held_minor INTO due,held FROM private.payment_cash_position(p_organization_id,p_payment_id) x;
  IF due IS NULL OR due<=0 OR p_amount_minor IS DISTINCT FROM due OR p_request_id IS NULL THEN RETURN jsonb_build_object('state','conflict'); END IF;
  FOR ended IN UPDATE app.cash_return_authorizations a SET state='revoked',ended_at=clock_timestamp(),ended_by_auth_user_id=actor
    WHERE a.organization_id=p_organization_id AND a.payment_id=p_payment_id AND a.state='pending' RETURNING id,staff_membership_id LOOP
    PERFORM private.add_staff_notification(p_organization_id,ARRAY[ended.staff_membership_id],NULL,'cash.return.revoked:'||ended.id::text,
      'Une autorisation de remboursement a été retirée.','/dashboard/cash-sessions?organization='||p_organization_id::text);
  END LOOP;
  INSERT INTO app.cash_return_authorizations(id,organization_id,payment_id,site_id,person_auth_user_id,staff_membership_id,authorized_by_auth_user_id,amount_minor,held_minor)
    VALUES(p_request_id,p_organization_id,p_payment_id,p_site_id,person,p_staff_id,actor,p_amount_minor,held);
  IF person<>actor THEN
    PERFORM private.add_staff_notification(p_organization_id,ARRAY[p_staff_id],p_site_id,'cash.return.authorized:'||p_request_id::text,
      'Le propriétaire vous autorise à rendre de l’argent.','/dashboard/cash-sessions?organization='||p_organization_id::text||'&site='||p_site_id::text);
  END IF;
  RETURN jsonb_build_object('state','pending','id',p_request_id);
END
$$;

CREATE FUNCTION private.confirm_cash_drawer_return(p_organization_id uuid,p_authorization_id uuid,p_opening_minor bigint)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  a app.cash_return_authorizations%ROWTYPE;
  session_id uuid;
  prepared bigint;
  due bigint; held bigint;
  movement uuid:=gen_random_uuid();
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN jsonb_build_object('state','denied'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text,230026));
  SELECT * INTO a FROM app.cash_return_authorizations r WHERE r.organization_id=p_organization_id AND r.id=p_authorization_id FOR UPDATE;
  IF NOT FOUND OR a.person_auth_user_id<>actor OR NOT private.cash_session_can_collect(p_organization_id,a.site_id,actor) THEN RETURN jsonb_build_object('state','denied'); END IF;
  IF a.state='confirmed' THEN RETURN jsonb_build_object('state','confirmed','id',a.id); END IF;
  IF a.state<>'pending' THEN RETURN jsonb_build_object('state','conflict'); END IF;
  SELECT x.due_minor,x.held_minor INTO due,held FROM private.payment_cash_position(p_organization_id,a.payment_id) x;
  IF due IS DISTINCT FROM a.amount_minor OR held IS DISTINCT FROM a.held_minor THEN RETURN jsonb_build_object('state','conflict'); END IF;
  SELECT s.id INTO session_id FROM app.cash_sessions s WHERE s.organization_id=p_organization_id AND s.site_id=a.site_id AND s.person_auth_user_id=actor AND s.counted_at IS NULL FOR UPDATE;
  IF session_id IS NULL THEN
    SELECT o.amount_minor INTO prepared FROM app.cash_session_openings o WHERE o.organization_id=p_organization_id AND o.site_id=a.site_id AND o.person_auth_user_id=actor;
    IF COALESCE(p_opening_minor,prepared) IS NULL THEN RETURN jsonb_build_object('state','needs_opening'); END IF;
    IF COALESCE(p_opening_minor,prepared)<0 THEN RETURN jsonb_build_object('state','conflict'); END IF;
    DELETE FROM app.cash_session_openings o WHERE o.organization_id=p_organization_id AND o.site_id=a.site_id AND o.person_auth_user_id=actor;
    INSERT INTO app.cash_sessions(organization_id,site_id,person_auth_user_id,opening_minor)
      VALUES(p_organization_id,a.site_id,actor,COALESCE(p_opening_minor,prepared)) RETURNING id INTO session_id;
  END IF;
  IF private.cash_session_balance(p_organization_id,session_id)<a.amount_minor THEN RETURN jsonb_build_object('state','insufficient'); END IF;
  UPDATE app.cash_return_authorizations SET state='confirmed',ended_at=clock_timestamp(),ended_by_auth_user_id=actor,movement_id=movement WHERE id=a.id;
  INSERT INTO app.cash_movements(id,organization_id,site_id,payment_id,kind,amount_minor,person_auth_user_id,source,recorded_by_auth_user_id,occurred_at)
    VALUES(movement,p_organization_id,a.site_id,a.payment_id,'returned',-a.amount_minor,actor,'drawer',actor,clock_timestamp());
  INSERT INTO private.audit_events(id,actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id,member_id)
    SELECT gen_random_uuid(),actor,'payment.return',p_organization_id,'payment',p.id,
      jsonb_build_object('amountMinor',a.amount_minor::text,'source','drawer','staffMembershipId',a.staff_membership_id,'membershipId',period.membership_id),
      'payment',a.site_id,COALESCE(period.customer_id,p.customer_id)
    FROM app.payments p LEFT JOIN app.membership_periods period ON period.organization_id=p.organization_id AND period.id=p.membership_period_id
    WHERE p.organization_id=p_organization_id AND p.id=a.payment_id;
  RETURN jsonb_build_object('state','confirmed','id',a.id);
END
$$;

CREATE FUNCTION private.revoke_cash_drawer_return(p_organization_id uuid,p_authorization_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  a app.cash_return_authorizations%ROWTYPE;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN jsonb_build_object('state','denied'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text,230026));
  IF NOT private.cash_session_is_owner(p_organization_id,actor) THEN RETURN jsonb_build_object('state','denied'); END IF;
  SELECT * INTO a FROM app.cash_return_authorizations r WHERE r.organization_id=p_organization_id AND r.id=p_authorization_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','denied'); END IF;
  IF a.state='revoked' THEN RETURN jsonb_build_object('state','revoked','id',a.id); END IF;
  IF a.state<>'pending' THEN RETURN jsonb_build_object('state','conflict'); END IF;
  UPDATE app.cash_return_authorizations SET state='revoked',ended_at=clock_timestamp(),ended_by_auth_user_id=actor WHERE id=a.id;
  PERFORM private.add_staff_notification(p_organization_id,ARRAY[a.staff_membership_id],NULL,'cash.return.revoked:'||a.id::text,
    'Une autorisation de remboursement a été retirée.','/dashboard/cash-sessions?organization='||p_organization_id::text);
  RETURN jsonb_build_object('state','revoked','id',a.id);
END
$$;

CREATE FUNCTION private.cash_drawer_return_list(p_organization_id uuid,p_site_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  owner boolean;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() OR NOT private.cash_session_can_collect(p_organization_id,p_site_id,actor) THEN RETURN jsonb_build_object('state','denied'); END IF;
  owner:=private.cash_session_is_owner(p_organization_id,actor);
  RETURN jsonb_build_object('state','listed','items',COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id',a.id,'memberName',concat_ws(' ',c.first_name,c.last_name),'memberCode',c.member_code::text,'amountMinor',a.amount_minor::text,
      'authorizedAt',a.authorized_at,'state',a.state,'own',a.person_auth_user_id=actor)
      ||CASE WHEN owner THEN jsonb_build_object('paymentId',a.payment_id,'person',m.display_name,'siteId',a.site_id) ELSE '{}'::jsonb END ORDER BY a.authorized_at DESC,a.id)
    FROM (SELECT * FROM app.cash_return_authorizations r WHERE r.organization_id=p_organization_id AND r.site_id=p_site_id
      AND (owner OR (r.person_auth_user_id=actor AND r.state='pending')) ORDER BY authorized_at DESC,id LIMIT 50) a
    JOIN app.payments p ON p.organization_id=a.organization_id AND p.id=a.payment_id
    LEFT JOIN app.membership_periods period ON period.organization_id=p.organization_id AND period.id=p.membership_period_id
    JOIN app.customers c ON c.organization_id=p.organization_id AND c.id=COALESCE(period.customer_id,p.customer_id)
    LEFT JOIN app.staff_memberships m ON m.organization_id=a.organization_id AND m.id=a.staff_membership_id
  ),'[]'::jsonb));
END
$$;

CREATE OR REPLACE FUNCTION private.record_payment_return(
  p_organization_id uuid,
  p_payment_id uuid,
  p_amount_minor bigint,
  p_staff_membership_id uuid,
  p_source text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  organization_status text;
  payment app.payments%ROWTYPE;
  person uuid;
  due bigint;
  member_id uuid;
  agreement_id uuid;
  code integer;
  authorized jsonb;
  result_state text:='returned';
  authorization_id uuid;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  PERFORM 1 FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.auth_user_id = actor
    AND m.role = 'owner'
    AND m.revoked_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  SELECT o.status INTO organization_status
  FROM app.organizations o
  WHERE o.id = p_organization_id
  FOR SHARE;
  IF organization_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;

  SELECT * INTO payment
  FROM app.payments p
  WHERE p.organization_id = p_organization_id
    AND p.id = p_payment_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  SELECT m.auth_user_id INTO person
  FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.id = p_staff_membership_id
    AND m.revoked_at IS NULL
    AND (
      m.role = 'owner'
      OR EXISTS (
        SELECT 1 FROM app.site_assignments a
        WHERE a.organization_id = m.organization_id
          AND a.staff_membership_id = m.id
          AND a.site_id = payment.collected_site_id
          AND a.revoked_at IS NULL
      )
    )
  FOR SHARE;
  IF person IS NULL THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  SELECT cash.due_minor INTO due
  FROM private.payment_cash_position(p_organization_id, p_payment_id) AS cash;
  IF due <= 0
    OR p_amount_minor IS DISTINCT FROM due
    OR p_source IS NULL
    OR p_source NOT IN ('drawer', 'other')
  THEN
    RETURN jsonb_build_object('state', 'conflict');
  END IF;

  IF p_source='drawer' THEN
    IF EXISTS(SELECT 1 FROM app.cash_return_authorizations a WHERE a.organization_id=p_organization_id AND a.payment_id=p_payment_id AND a.state='pending') THEN RETURN jsonb_build_object('state','conflict'); END IF;
    authorization_id:=md5(p_organization_id::text||p_payment_id::text||p_staff_membership_id::text||p_amount_minor::text||actor::text)::uuid;
    authorized:=private.authorize_cash_drawer_return(p_organization_id,p_payment_id,p_staff_membership_id,payment.collected_site_id,p_amount_minor,authorization_id);
    IF authorized->>'state' NOT IN ('pending','confirmed') THEN RETURN jsonb_build_object('state','conflict'); END IF;
    IF person=actor THEN
      authorized:=private.confirm_cash_drawer_return(p_organization_id,authorization_id,0);
      IF authorized->>'state'<>'confirmed' THEN RETURN jsonb_build_object('state','conflict'); END IF;
    ELSE
      result_state:='authorized';
    END IF;
  ELSE
    IF person<>actor THEN RETURN jsonb_build_object('state','denied'); END IF;
    INSERT INTO app.cash_movements (
      organization_id, site_id, payment_id, kind, amount_minor,
      person_auth_user_id, source, recorded_by_auth_user_id, occurred_at
    ) VALUES (
      p_organization_id, payment.collected_site_id, p_payment_id, 'returned', -p_amount_minor,
      person, p_source, actor, now()
    );
  END IF;

  SELECT c.id, c.member_code, p.membership_id
  INTO member_id, code, agreement_id
  FROM app.customers c
  LEFT JOIN app.membership_periods p
    ON p.organization_id = c.organization_id
   AND p.id = payment.membership_period_id
  WHERE c.organization_id = p_organization_id
    AND c.id = COALESCE(p.customer_id, payment.customer_id);

  RETURN jsonb_build_object(
    'state', result_state,
    'siteId', payment.collected_site_id,
    'memberId', member_id,
    'memberCode', code::text,
    'membershipId', agreement_id
  );
END
$$;

CREATE FUNCTION private.invalidate_cash_return_authorizations()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  organization uuid:=NEW.organization_id;
  payment uuid;
  root uuid;
  pending record;
  due bigint; held bigint;
BEGIN
  IF TG_TABLE_NAME='payments' THEN payment:=NEW.id; ELSE payment:=NEW.payment_id; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(organization::text,230026));
  SELECT COALESCE((SELECT r.root_payment_id FROM app.payment_replacements r WHERE r.organization_id=organization AND r.payment_id=payment),payment) INTO root;
  FOR pending IN SELECT a.id,a.payment_id,a.staff_membership_id,a.amount_minor,a.held_minor FROM app.cash_return_authorizations a
    WHERE a.organization_id=organization AND a.state='pending' AND (a.payment_id=root OR a.payment_id IN(SELECT r.payment_id FROM app.payment_replacements r WHERE r.organization_id=organization AND r.root_payment_id=root)) LOOP
    SELECT x.due_minor,x.held_minor INTO due,held FROM private.payment_cash_position(organization,pending.payment_id) x;
    IF due IS DISTINCT FROM pending.amount_minor OR held IS DISTINCT FROM pending.held_minor THEN
      UPDATE app.cash_return_authorizations SET state='invalidated',ended_at=clock_timestamp(),ended_by_auth_user_id=actor WHERE id=pending.id;
      IF actor IS NOT NULL THEN
        PERFORM private.add_staff_notification(organization,ARRAY[pending.staff_membership_id],NULL,'cash.return.invalidated:'||pending.id::text,
          'Une autorisation de remboursement a changé.','/dashboard/cash-sessions?organization='||organization::text);
        PERFORM private.add_staff_notification(organization,NULL,NULL,'cash.return.invalidated:'||pending.id::text,
          'Une autorisation de remboursement doit être revue.','/dashboard/cash-sessions?organization='||organization::text);
      END IF;
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
CREATE TRIGGER zz_payment_cash_return_invalidate AFTER INSERT ON app.payments FOR EACH ROW EXECUTE FUNCTION private.invalidate_cash_return_authorizations();
CREATE TRIGGER zz_reversal_cash_return_invalidate AFTER INSERT ON app.payment_reversals FOR EACH ROW EXECUTE FUNCTION private.invalidate_cash_return_authorizations();
CREATE TRIGGER zz_movement_cash_return_invalidate AFTER INSERT ON app.cash_movements FOR EACH ROW EXECUTE FUNCTION private.invalidate_cash_return_authorizations();

REVOKE ALL ON FUNCTION private.cash_session_is_owner(uuid,uuid),private.cash_session_balance(uuid,uuid),
  private.cash_session_adjustment(uuid,uuid,uuid,text,uuid,bigint,uuid,text),private.cash_session_details(uuid,uuid),
  private.authorize_cash_drawer_return(uuid,uuid,uuid,uuid,bigint,uuid),private.confirm_cash_drawer_return(uuid,uuid,bigint),
  private.revoke_cash_drawer_return(uuid,uuid),private.cash_drawer_return_list(uuid,uuid),private.invalidate_cash_return_authorizations()
  FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.cash_session_adjustment(uuid,uuid,uuid,text,uuid,bigint,uuid,text),private.cash_session_details(uuid,uuid),
  private.authorize_cash_drawer_return(uuid,uuid,uuid,uuid,bigint,uuid),private.confirm_cash_drawer_return(uuid,uuid,bigint),
  private.revoke_cash_drawer_return(uuid,uuid),private.cash_drawer_return_list(uuid,uuid) TO gymtrack_runtime;

COMMIT;
