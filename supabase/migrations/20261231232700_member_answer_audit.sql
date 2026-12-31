BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
ALTER TABLE app.member_answers ADD COLUMN archive_requested boolean NOT NULL DEFAULT false, ADD COLUMN running_confirmed boolean NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION private.record_member_answer(p_org uuid,p_member uuid,p_id uuid,p_answer text,p_reason text,p_note text,p_confirm boolean,p_archive boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF((SELECT current_setting('gymtrack.auth_user_id',true)),'')::uuid;
DECLARE staff app.staff_memberships%ROWTYPE;
DECLARE member app.customers%ROWTYPE;
DECLARE cycle bigint;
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
  SELECT COALESCE(max(id),0) INTO cycle FROM app.member_archive_events WHERE organization_id=p_org AND customer_id=p_member;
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
      answer_state:='departed';
    ELSE
      answer_state:='pending';
      PERFORM private.add_staff_notification(p_org,NULL,member.site_id,'member-answer:'||p_member::text||':'||cycle::text,'Un membre ne revient pas. Vérifiez sa réponse.','/dashboard/members/'||p_member::text);
    END IF;
  END IF;
  UPDATE app.member_answers SET state='dismissed' WHERE organization_id=p_org AND customer_id=p_member AND state='pending';
  INSERT INTO app.member_answers(id,organization_id,customer_id,site_id,actor_auth_user_id,actor_name,answer,reason,note,archive_cycle,state,archive_event_id,archive_requested,running_confirmed)
  VALUES(p_id,p_org,p_member,member.site_id,actor,COALESCE(NULLIF(btrim(staff.display_name),''),'Personnel'),p_answer,p_reason,p_note,cycle,answer_state,archive_id,p_archive,p_confirm);
  INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id,member_id)
  VALUES(actor,'member.answer_recorded',p_org,'member',p_member,'{}'::jsonb,'member',member.site_id,p_member);
  RETURN answer_state;
END
$$;
REVOKE ALL ON FUNCTION private.record_member_answer(uuid,uuid,uuid,text,text,text,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.record_member_answer(uuid,uuid,uuid,text,text,text,boolean,boolean) TO gymtrack_runtime;
CREATE OR REPLACE FUNCTION private.resolve_member_answer(p_org uuid,p_member uuid,p_answer_id uuid,p_archive boolean,p_confirm boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF((SELECT current_setting('gymtrack.auth_user_id',true)),'')::uuid;
  saved app.member_answers%ROWTYPE;
  current_cycle bigint;
  archive_id bigint;
  result text;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() OR p_archive IS NULL OR p_confirm IS NULL THEN RETURN 'denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  IF NOT EXISTS (SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id=m.organization_id WHERE m.organization_id=p_org AND m.auth_user_id=actor AND m.role='owner' AND m.revoked_at IS NULL AND o.status='active') THEN RETURN 'denied'; END IF;
  SELECT * INTO saved FROM app.member_answers WHERE organization_id=p_org AND customer_id=p_member AND id=p_answer_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF saved.state<>'pending' THEN RETURN saved.state; END IF;
  PERFORM 1 FROM app.customers WHERE organization_id=p_org AND id=p_member FOR UPDATE;
  SELECT COALESCE(max(id),0) INTO current_cycle FROM app.member_archive_events WHERE organization_id=p_org AND customer_id=p_member;
  IF NOT p_archive OR current_cycle<>saved.archive_cycle THEN
    UPDATE app.member_answers SET state='dismissed' WHERE id=p_answer_id;
    INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id,member_id) VALUES(actor,'member.answer_resolved',p_org,'member',p_member,'{}'::jsonb,'member',saved.site_id,p_member);
    RETURN 'dismissed';
  END IF;
  result:=private.set_member_archived(p_org,p_member,true,p_confirm);
  IF result<>'changed' THEN RETURN result; END IF;
  SELECT id INTO archive_id FROM app.member_archive_events WHERE organization_id=p_org AND customer_id=p_member AND action='archived' AND origin='manual' ORDER BY id DESC LIMIT 1;
  UPDATE app.member_answers SET state='departed',archive_event_id=archive_id WHERE id=p_answer_id;
  INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id,member_id) VALUES(actor,'member.answer_resolved',p_org,'member',p_member,'{}'::jsonb,'member',saved.site_id,p_member);
  RETURN 'departed';
END
$$;
REVOKE ALL ON FUNCTION private.resolve_member_answer(uuid,uuid,uuid,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.resolve_member_answer(uuid,uuid,uuid,boolean,boolean) TO gymtrack_runtime;
COMMIT;
