BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.member_answers (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  site_id uuid NOT NULL,
  actor_auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  actor_name text NOT NULL,
  answer text NOT NULL CHECK (answer IN ('will_pay','returns_soon','not_returning')),
  reason text CHECK (reason IN ('price','moved','no_time','other_gym','personal','other')),
  note text CHECK (char_length(note) <= 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  archive_requested boolean NOT NULL,
  running_confirmed boolean NOT NULL,
  state text NOT NULL CHECK(state IN ('recorded','pending','dismissed','departed')),
  archive_event_id bigint UNIQUE REFERENCES app.member_archive_events(id) ON DELETE RESTRICT,
  CHECK (answer='not_returning' OR (reason IS NULL AND state='recorded')),
  CHECK ((state='departed')=(archive_event_id IS NOT NULL)),
  FOREIGN KEY (organization_id,customer_id) REFERENCES app.customers(organization_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id,site_id) REFERENCES app.sites(organization_id,id) ON DELETE RESTRICT
);
CREATE INDEX member_answers_latest_idx ON app.member_answers(organization_id,customer_id,created_at DESC,id DESC);
CREATE INDEX member_answers_site_idx ON app.member_answers(organization_id,site_id,customer_id);
CREATE INDEX member_answers_departures_idx ON app.member_answers(organization_id,archive_event_id) WHERE state='departed';
CREATE UNIQUE INDEX member_answers_pending_idx ON app.member_answers(organization_id,customer_id) WHERE state='pending';
CREATE INDEX membership_periods_answer_priority_idx ON app.membership_periods(organization_id,customer_id,created_at) WHERE origin='unpaid';
ALTER TABLE app.member_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.member_answers FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.member_answers FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT SELECT ON app.member_answers TO gymtrack_runtime;
CREATE POLICY member_answers_gate ON app.member_answers AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY member_answers_read ON app.member_answers FOR SELECT TO gymtrack_runtime USING (
  organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
  OR EXISTS (
    SELECT 1 FROM app.customers c
    WHERE c.organization_id=member_answers.organization_id AND c.id=member_answers.customer_id
      AND (c.site_id = ANY ((SELECT private.actor_manager_site_ids())::uuid[])
        OR c.site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['members.read']::text[]))::uuid[]))
  )
);

CREATE FUNCTION private.close_pending_member_answer() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  UPDATE app.member_answers
  SET state=CASE WHEN NEW.origin='manual' THEN 'departed' ELSE 'dismissed' END,
      archive_event_id=CASE WHEN NEW.origin='manual' THEN NEW.id END
  WHERE organization_id=NEW.organization_id AND customer_id=NEW.customer_id AND state='pending';
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION private.close_pending_member_answer() FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
CREATE TRIGGER member_archive_events_close_answer_trigger AFTER INSERT ON app.member_archive_events
FOR EACH ROW WHEN (NEW.action='archived') EXECUTE FUNCTION private.close_pending_member_answer();

CREATE FUNCTION private.record_member_answer(p_org uuid,p_member uuid,p_id uuid,p_answer text,p_reason text,p_note text,p_confirm boolean,p_archive boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF((SELECT current_setting('gymtrack.auth_user_id',true)),'')::uuid;
DECLARE staff app.staff_memberships%ROWTYPE;
DECLARE member app.customers%ROWTYPE;
DECLARE archive_id bigint;
DECLARE result text;
DECLARE answer_state text:='recorded';
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN 'denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  SELECT m.* INTO staff FROM app.staff_memberships m JOIN app.organizations o ON o.id=m.organization_id
  WHERE m.organization_id=p_org AND m.auth_user_id=actor AND m.revoked_at IS NULL AND o.status='active';
  IF NOT FOUND OR (staff.role IS NULL AND (SELECT count(*) FROM app.staff_role_permissions WHERE staff_role_id=staff.custom_role_id AND permission_key IN ('members.read','members.update'))<>2) THEN RETURN 'denied'; END IF;
  SELECT * INTO member FROM app.customers WHERE organization_id=p_org AND id=p_member FOR UPDATE;
  IF NOT FOUND OR (staff.role IS DISTINCT FROM 'owner' AND NOT EXISTS (SELECT 1 FROM app.site_assignments a WHERE a.organization_id=p_org AND a.staff_membership_id=staff.id AND a.site_id=member.site_id AND a.revoked_at IS NULL)) THEN RETURN 'not_found'; END IF;
  IF p_id IS NULL OR p_answer IS NULL OR p_answer NOT IN ('will_pay','returns_soon','not_returning') OR p_reason NOT IN ('price','moved','no_time','other_gym','personal','other') OR (p_answer<>'not_returning' AND p_reason IS NOT NULL) OR char_length(p_note)>500 OR p_confirm IS NULL OR p_archive IS NULL THEN RETURN 'invalid'; END IF;
  IF EXISTS (SELECT 1 FROM app.member_answers WHERE id=p_id) THEN
    IF EXISTS(SELECT 1 FROM app.member_answers WHERE id=p_id AND organization_id=p_org AND customer_id=p_member AND actor_auth_user_id=actor AND answer=p_answer AND reason IS NOT DISTINCT FROM p_reason AND note IS NOT DISTINCT FROM p_note AND archive_requested=p_archive AND running_confirmed=p_confirm) THEN
      RETURN (SELECT state FROM app.member_answers WHERE id=p_id);
    END IF;
    RETURN 'conflict';
  END IF;
  IF p_answer='not_returning' AND member.archived_at IS NULL THEN
    IF p_archive AND (staff.role='owner' OR (staff.custom_role_id IS NOT NULL AND EXISTS(SELECT 1 FROM app.staff_role_permissions WHERE staff_role_id=staff.custom_role_id AND permission_key='members.archive'))) THEN
      result:=private.set_member_archived(p_org,p_member,true,p_confirm);
      IF result<>'changed' THEN RETURN result; END IF;
      SELECT id INTO archive_id FROM app.member_archive_events WHERE organization_id=p_org AND customer_id=p_member AND action='archived' AND origin='manual' ORDER BY id DESC LIMIT 1;
      UPDATE app.member_answers SET state='dismissed',archive_event_id=NULL WHERE organization_id=p_org AND customer_id=p_member AND archive_event_id=archive_id;
      answer_state:='departed';
    ELSE
      answer_state:='pending';
      IF NOT EXISTS (SELECT 1 FROM app.member_answers WHERE organization_id=p_org AND customer_id=p_member AND state='pending') THEN
        PERFORM private.add_staff_notification(p_org,NULL,member.site_id,'member-answer:'||p_id::text,'Un membre ne revient pas. Vérifiez sa réponse.','/dashboard/members/'||p_member::text);
      END IF;
    END IF;
  END IF;
  UPDATE app.member_answers SET state='dismissed' WHERE organization_id=p_org AND customer_id=p_member AND state='pending';
  INSERT INTO app.member_answers(id,organization_id,customer_id,site_id,actor_auth_user_id,actor_name,answer,reason,note,state,archive_event_id,archive_requested,running_confirmed)
  VALUES(p_id,p_org,p_member,member.site_id,actor,COALESCE(NULLIF(btrim(staff.display_name),''),'Personnel'),p_answer,p_reason,p_note,answer_state,archive_id,p_archive,p_confirm);
  INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id,member_id)
  VALUES(actor,'member.answer_recorded',p_org,'member',p_member,'{}'::jsonb,'member',member.site_id,p_member);
  RETURN answer_state;
END
$$;
REVOKE ALL ON FUNCTION private.record_member_answer(uuid,uuid,uuid,text,text,text,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.record_member_answer(uuid,uuid,uuid,text,text,text,boolean,boolean) TO gymtrack_runtime;
CREATE FUNCTION private.resolve_member_answer(p_org uuid,p_member uuid,p_answer_id uuid,p_archive boolean,p_confirm boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF((SELECT current_setting('gymtrack.auth_user_id',true)),'')::uuid;
  saved app.member_answers%ROWTYPE;
  result text;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() OR p_archive IS NULL OR p_confirm IS NULL THEN RETURN 'denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  IF NOT EXISTS (SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id=m.organization_id WHERE m.organization_id=p_org AND m.auth_user_id=actor AND m.role='owner' AND m.revoked_at IS NULL AND o.status='active') THEN RETURN 'denied'; END IF;
  PERFORM 1 FROM app.customers WHERE organization_id=p_org AND id=p_member FOR UPDATE;
  SELECT * INTO saved FROM app.member_answers WHERE organization_id=p_org AND customer_id=p_member AND id=p_answer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF saved.state<>'pending' THEN RETURN saved.state; END IF;
  IF NOT p_archive THEN
    UPDATE app.member_answers SET state='dismissed' WHERE id=p_answer_id;
    INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id,member_id) VALUES(actor,'member.answer_resolved',p_org,'member',p_member,'{}'::jsonb,'member',saved.site_id,p_member);
    RETURN 'dismissed';
  END IF;
  result:=private.set_member_archived(p_org,p_member,true,p_confirm);
  IF result<>'changed' THEN RETURN result; END IF;
  INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id,member_id) VALUES(actor,'member.answer_resolved',p_org,'member',p_member,'{}'::jsonb,'member',saved.site_id,p_member);
  RETURN 'departed';
END
$$;
REVOKE ALL ON FUNCTION private.resolve_member_answer(uuid,uuid,uuid,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.resolve_member_answer(uuid,uuid,uuid,boolean,boolean) TO gymtrack_runtime;
COMMIT;
