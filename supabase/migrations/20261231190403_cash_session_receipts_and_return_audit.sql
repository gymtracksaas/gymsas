BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION private.cash_session_adjustment(p_organization_id uuid,p_session_id uuid,p_request_id uuid,p_action text,p_giver_id uuid,p_amount_minor bigint,p_related_id uuid,p_reason text)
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
      'Un ajout d’argent a été enregistré en votre nom.','/dashboard/cash-sessions?organization='||p_organization_id::text||'&site='||session.site_id::text);
  ELSIF p_action='contested' THEN
    PERFORM private.add_staff_notification(p_organization_id,NULL,NULL,'cash.contested:'||p_request_id::text,
      'Un ajout de caisse est contesté.','/dashboard/cash-sessions?organization='||p_organization_id::text||'&site='||session.site_id::text);
  END IF;
  RETURN jsonb_build_object('state','saved','id',p_request_id);
END
$$;

CREATE OR REPLACE FUNCTION private.cash_session_details(p_organization_id uuid,p_site_id uuid)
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
        AND (sm.role='owner' OR EXISTS(SELECT 1 FROM app.site_assignments sa WHERE sa.organization_id=sm.organization_id AND sa.staff_membership_id=sm.id AND sa.site_id=p_site_id AND sa.revoked_at IS NULL)) ORDER BY sm.display_name,sm.id LIMIT 100) m),'[]'::jsonb),
    'adjustments',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',a.id,'kind',a.kind,'amountMinor',a.amount_minor::text,'reason',a.reason,'relatedId',a.related_id,'occurredAt',a.occurred_at,
        'giver',COALESCE(g.display_name,'Personne'),'recorder',COALESCE(r.display_name,'Personne'),'isGiver',a.giver_auth_user_id=actor,'sessionId',a.session_id,'canCancel',a.session_open AND (owner OR a.session_person=actor),'contested',EXISTS(SELECT 1 FROM app.cash_session_adjustments c WHERE c.related_id=a.id AND c.kind='contested')) ORDER BY a.occurred_at,a.id)
      FROM (SELECT x.*,s.counted_at IS NULL AS session_open,s.person_auth_user_id AS session_person FROM app.cash_session_adjustments x JOIN app.cash_sessions s ON s.organization_id=x.organization_id AND s.id=x.session_id WHERE x.organization_id=p_organization_id AND s.site_id=p_site_id AND (owner OR s.person_auth_user_id=actor OR x.giver_auth_user_id=actor) ORDER BY x.occurred_at DESC,x.id LIMIT 100) a
      LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=p_organization_id AND auth_user_id=a.giver_auth_user_id ORDER BY created_at DESC LIMIT 1) g ON true
      LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=p_organization_id AND auth_user_id=a.recorded_by_auth_user_id ORDER BY created_at DESC LIMIT 1) r ON true),'[]'::jsonb),
    'movements',CASE WHEN owner THEN COALESCE((SELECT jsonb_agg(jsonb_build_object('id',m.id,'sessionId',l.session_id,'kind',m.kind,'amountMinor',m.amount_minor::text,'occurredAt',m.occurred_at,'person',COALESCE(person.display_name,'Personne')) ORDER BY m.occurred_at,m.id)
      FROM app.cash_session_movements l JOIN app.cash_movements m ON m.organization_id=l.organization_id AND m.id=l.movement_id
      JOIN app.cash_sessions s ON s.organization_id=l.organization_id AND s.id=l.session_id
      LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=p_organization_id AND auth_user_id=m.person_auth_user_id ORDER BY created_at DESC LIMIT 1) person ON true
      WHERE l.organization_id=p_organization_id AND s.site_id=p_site_id AND s.id IN (SELECT id FROM app.cash_sessions WHERE organization_id=p_organization_id AND site_id=p_site_id ORDER BY opened_at DESC,id LIMIT 25)),'[]'::jsonb) ELSE '[]'::jsonb END,
    'ownerSessions',CASE WHEN owner THEN COALESCE((SELECT jsonb_agg(private.cash_session_result(s) || jsonb_build_object('person',COALESCE(m.display_name,'Personne'),'canCancelOpening',s.counted_at IS NULL AND s.opening_minor>0 AND NOT EXISTS(SELECT 1 FROM app.cash_session_adjustments a WHERE a.session_id=s.id AND a.kind='cancelled_opening')) ORDER BY s.opened_at DESC)
      FROM (SELECT * FROM app.cash_sessions WHERE organization_id=p_organization_id AND site_id=p_site_id ORDER BY opened_at DESC,id LIMIT 25) s
      LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=p_organization_id AND auth_user_id=s.person_auth_user_id ORDER BY created_at DESC LIMIT 1) m ON true),'[]'::jsonb) ELSE '[]'::jsonb END
  );
END
$$;

CREATE OR REPLACE FUNCTION private.authorize_cash_drawer_return(p_organization_id uuid,p_payment_id uuid,p_staff_id uuid,p_site_id uuid,p_amount_minor bigint,p_request_id uuid)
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

CREATE OR REPLACE FUNCTION private.confirm_cash_drawer_return(p_organization_id uuid,p_authorization_id uuid,p_opening_minor bigint)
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

CREATE OR REPLACE FUNCTION private.cash_drawer_return_list(p_organization_id uuid,p_site_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  owner boolean;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() OR NOT private.cash_session_can_collect(p_organization_id,p_site_id,actor) THEN RETURN jsonb_build_object('state','denied'); END IF;
  owner:=private.cash_session_is_owner(p_organization_id,actor);
  RETURN jsonb_build_object('state','listed','items',COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id',a.id,'memberName',concat_ws(' ',c.first_name,c.last_name),'memberCode',c.member_code::text,'amountMinor',a.amount_minor::text,
      'authorizedAt',a.authorized_at,'state',a.state,'own',a.person_auth_user_id=actor)
      ||CASE WHEN owner THEN jsonb_build_object('paymentId',a.payment_id,'person',m.display_name,'siteId',a.site_id,'authorizedBy',COALESCE(author.display_name,'Personne'),'endedAt',a.ended_at) ELSE '{}'::jsonb END ORDER BY a.authorized_at DESC,a.id)
    FROM (SELECT * FROM app.cash_return_authorizations r WHERE r.organization_id=p_organization_id AND r.site_id=p_site_id
      AND (owner OR r.person_auth_user_id=actor) ORDER BY authorized_at DESC,id LIMIT 50) a
    JOIN app.payments p ON p.organization_id=a.organization_id AND p.id=a.payment_id
    LEFT JOIN app.membership_periods period ON period.organization_id=p.organization_id AND period.id=p.membership_period_id
    JOIN app.customers c ON c.organization_id=p.organization_id AND c.id=COALESCE(period.customer_id,p.customer_id)
    LEFT JOIN app.staff_memberships m ON m.organization_id=a.organization_id AND m.id=a.staff_membership_id
    LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships WHERE organization_id=a.organization_id AND auth_user_id=a.authorized_by_auth_user_id ORDER BY created_at DESC LIMIT 1) author ON true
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

COMMIT;
