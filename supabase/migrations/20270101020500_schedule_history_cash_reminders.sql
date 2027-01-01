BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';
ALTER TABLE app.staff_schedule_shifts ADD COLUMN history_series_id uuid;
CREATE INDEX audit_schedule_history_idx ON private.audit_events(organization_id,created_at DESC,id DESC)
 WHERE event_type IN ('staff.schedule_changed','staff.schedule_replacement_accepted','staff.schedule_swap_accepted');
CREATE OR REPLACE FUNCTION private.schedule_add_slice(p_org uuid,p_site uuid,p_staff uuid,p_from timestamptz,p_until timestamptz,p_zone text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE new_id uuid:=gen_random_uuid(); local_start timestamp; local_end timestamp; name text; prior_series uuid; root_series uuid;
BEGIN
  IF NOT private.schedule_slice_valid(p_from,p_until,p_zone) THEN RAISE EXCEPTION 'Invalid shift segment' USING ERRCODE='23514'; END IF;
  local_start:=p_from AT TIME ZONE p_zone;local_end:=p_until AT TIME ZONE p_zone;
  SELECT COALESCE(NULLIF(btrim(display_name),''),'Personnel') INTO name FROM app.staff_memberships WHERE organization_id=p_org AND id=p_staff;
  prior_series:=NULLIF(current_setting('gymtrack.schedule_history_series',true),'')::uuid;
  SELECT COALESCE(history_series_id,series_id) INTO root_series FROM app.staff_schedule_shifts WHERE organization_id=p_org AND series_id=prior_series LIMIT 1;
  INSERT INTO app.staff_schedule_shifts(id,organization_id,site_id,staff_membership_id,series_id,first_day,last_day,start_time,end_time,staff_name,history_series_id)
    VALUES(new_id,p_org,p_site,p_staff,new_id,local_start::date,local_start::date,local_start::time,local_end::time,left(name,201),COALESCE(root_series,prior_series));
END
$$;
CREATE OR REPLACE FUNCTION private.change_staff_schedule_shift(p_org uuid,p_site uuid,p_series uuid,p_day date,p_start time,p_end time,p_future boolean,p_remove boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE segment app.staff_schedule_shifts%ROWTYPE;
DECLARE recurring boolean;
DECLARE actor_staff uuid; old_shift jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  SELECT id INTO actor_staff FROM app.staff_memberships WHERE organization_id=p_org AND auth_user_id=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid AND revoked_at IS NULL;
  IF NOT private.may_edit_staff_schedule(p_org,p_site) AND NOT COALESCE(private.may_change_own_schedule(p_org,p_site,actor_staff),false) THEN RETURN 'denied'; END IF;
  IF p_day IS NULL OR p_future IS NULL OR p_remove IS NULL OR
     (NOT p_remove AND (p_start IS NULL OR p_end IS NULL OR p_start=p_end OR p_start>='24:00'::time OR p_end>='24:00'::time)) THEN RETURN 'invalid'; END IF;
  SELECT * INTO segment FROM app.staff_schedule_shifts WHERE organization_id=p_org AND site_id=p_site AND series_id=p_series
    AND p_day>=first_day AND (last_day IS NULL OR p_day<=last_day) AND (p_day-first_day)%7=0;
  IF NOT FOUND THEN RETURN 'conflict'; END IF;
  IF NOT private.may_edit_staff_schedule(p_org,p_site) AND NOT private.may_change_own_schedule(p_org,p_site,segment.staff_membership_id) THEN RETURN 'denied'; END IF;
  old_shift:=private.schedule_occurrence(p_org,p_site,p_series,p_day);
  IF old_shift IS NULL AND NOT p_remove THEN RETURN 'conflict'; END IF;
  IF NOT p_future AND ((p_remove AND old_shift IS NULL) OR (NOT p_remove AND old_shift->>'start'=left(p_start::text,5) AND old_shift->>'end'=left(p_end::text,5))) THEN RETURN 'saved'; END IF;
  IF p_future AND NOT p_remove AND segment.first_day=p_day AND segment.start_time=p_start AND segment.end_time=p_end AND NOT EXISTS(SELECT 1 FROM app.staff_schedule_shifts WHERE organization_id=p_org AND series_id=p_series AND first_day>p_day) AND NOT EXISTS(SELECT 1 FROM app.staff_schedule_exceptions WHERE organization_id=p_org AND series_id=p_series AND day=p_day) THEN RETURN 'saved'; END IF;
  IF NOT p_remove AND NOT EXISTS (
    SELECT 1 FROM app.staff_memberships m WHERE m.organization_id=p_org AND m.id=segment.staff_membership_id AND m.revoked_at IS NULL
      AND (m.role='owner' OR EXISTS (SELECT 1 FROM app.site_assignments a WHERE a.organization_id=p_org AND a.staff_membership_id=m.id AND a.site_id=p_site AND a.revoked_at IS NULL))
  ) THEN RETURN 'invalid'; END IF;
  SELECT EXISTS (SELECT 1 FROM app.staff_schedule_shifts WHERE organization_id=p_org AND site_id=p_site AND series_id=p_series AND (last_day IS NULL OR last_day>first_day OR first_day>p_day)) INTO recurring;
  IF NOT p_future THEN
    INSERT INTO app.staff_schedule_exceptions(organization_id,series_id,day,start_time,end_time,cancelled)
    VALUES(p_org,p_series,p_day,CASE WHEN p_remove THEN NULL ELSE p_start END,CASE WHEN p_remove THEN NULL ELSE p_end END,p_remove)
    ON CONFLICT(organization_id,series_id,day) DO UPDATE SET start_time=excluded.start_time,end_time=excluded.end_time,cancelled=excluded.cancelled;
  ELSE
    -- Keep every preceding occurrence byte-for-byte and retain individual
    -- exceptions on future edits. Removing the series ends it at this day.
    DELETE FROM app.staff_schedule_shifts WHERE organization_id=p_org AND site_id=p_site AND series_id=p_series AND first_day>=p_day;
    UPDATE app.staff_schedule_shifts SET last_day=p_day-1 WHERE organization_id=p_org AND site_id=p_site AND series_id=p_series AND first_day<p_day AND (last_day IS NULL OR last_day>=p_day);
    IF NOT p_remove THEN
      INSERT INTO app.staff_schedule_shifts(id,organization_id,site_id,staff_membership_id,series_id,first_day,last_day,start_time,end_time,staff_name,history_series_id)
      VALUES(gen_random_uuid(),p_org,p_site,segment.staff_membership_id,p_series,p_day,
        CASE WHEN recurring THEN NULL ELSE p_day END,
        p_start,p_end,segment.staff_name,segment.history_series_id);
      DELETE FROM app.staff_schedule_exceptions WHERE organization_id=p_org AND series_id=p_series AND day=p_day;
    ELSE
      DELETE FROM app.staff_schedule_exceptions WHERE organization_id=p_org AND series_id=p_series AND day>=p_day;
    END IF;
  END IF;
  INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id)
  VALUES(NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid,'staff.schedule_changed',p_org,'staff_membership',segment.staff_membership_id,jsonb_build_object('seriesId',p_series,'historySeriesId',COALESCE(segment.history_series_id,p_series),'day',p_day,'reason',NULLIF(left(btrim(current_setting('gymtrack.schedule_change_reason',true)),500),''),'future',p_future,'removed',p_remove,'oldStart',old_shift->>'start','oldEnd',old_shift->>'end','newStart',CASE WHEN p_remove THEN NULL ELSE left(p_start::text,5) END,'newEnd',CASE WHEN p_remove THEN NULL ELSE left(p_end::text,5) END),'staff',p_site);
  PERFORM private.schedule_notify_direct_change(p_org,p_site,segment.staff_membership_id,p_day,'Horaire modifié : '||COALESCE((old_shift->>'start')||'–'||(old_shift->>'end'),'Retiré')||' → '||CASE WHEN p_remove THEN 'Retiré' ELSE left(p_start::text,5)||'–'||left(p_end::text,5) END||CASE WHEN p_future THEN ' (jours suivants)' ELSE '' END,gen_random_uuid());
  RETURN 'saved';
END
$$;
CREATE OR REPLACE FUNCTION private.respond_staff_schedule_request(p_org uuid,p_id uuid,p_action text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid; m app.staff_memberships%ROWTYPE; r app.staff_schedule_requests%ROWTYPE;
  source jsonb; target jsonb; from_time timestamptz; until_time timestamptz; actual_from timestamptz;
  source_start timestamptz;source_end timestamptz;target_start timestamptz;target_end timestamptz;
  ss uuid;ts uuid;stale boolean:=false;new_state text;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN 'denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  SELECT * INTO m FROM app.staff_memberships WHERE organization_id=p_org AND auth_user_id=actor AND revoked_at IS NULL;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM app.organizations WHERE id=p_org AND status='active') THEN RETURN 'denied'; END IF;
  SELECT * INTO r FROM app.staff_schedule_requests WHERE organization_id=p_org AND id=p_id FOR UPDATE;
  IF NOT FOUND OR p_action IS NULL OR p_action NOT IN ('accept','refuse','cancel')
    OR (p_action='cancel' AND m.id<>r.requester_staff_id) OR (p_action<>'cancel' AND m.id<>r.recipient_staff_id) THEN RETURN 'denied'; END IF;
  IF r.state<>'pending' THEN
    IF r.resolved_by=actor AND r.state=(CASE p_action WHEN 'accept' THEN 'accepted' WHEN 'refuse' THEN 'refused' ELSE 'cancelled' END) THEN RETURN r.state; END IF;
    IF r.state='stale' THEN RETURN 'stale'; END IF;
    RETURN 'conflict';
  END IF;
  ss:=(r.source_snapshot->>'siteId')::uuid;ts:=(r.target_snapshot->>'siteId')::uuid;
  IF p_action='accept' THEN
    source:=private.schedule_occurrence(p_org,ss,(r.source_snapshot->>'seriesId')::uuid,(r.source_snapshot->>'day')::date);
    target:=CASE WHEN r.kind='swap' THEN private.schedule_occurrence(p_org,ts,(r.target_snapshot->>'seriesId')::uuid,(r.target_snapshot->>'day')::date) ELSE NULL END;
    stale:=source IS DISTINCT FROM r.source_snapshot OR target IS DISTINCT FROM r.target_snapshot
      OR NOT EXISTS(SELECT 1 FROM app.organization_schedule_settings WHERE organization_id=p_org AND enabled)
      OR NOT private.schedule_staff_at_site(p_org,r.requester_staff_id,ss)
      OR NOT EXISTS(SELECT 1 FROM app.staff_memberships requester WHERE requester.organization_id=p_org AND requester.id=r.requester_staff_id AND requester.revoked_at IS NULL
        AND (requester.role='owner' OR (SELECT count(*) FROM app.staff_role_permissions permission WHERE permission.staff_role_id=requester.custom_role_id AND permission.permission_key IN ('schedule.read','schedule.own.edit'))=2))
      OR NOT private.schedule_staff_at_site(p_org,r.recipient_staff_id,ss)
      OR (r.kind='swap' AND (NOT private.schedule_staff_at_site(p_org,r.requester_staff_id,ts) OR NOT private.schedule_staff_at_site(p_org,r.recipient_staff_id,ts)));
    IF NOT stale THEN
      source_start:=to_timestamp((source->>'startEpoch')::double precision);source_end:=to_timestamp((source->>'endEpoch')::double precision);
      IF r.kind='replacement' THEN
        actual_from:=clock_timestamp();
        IF actual_from<>date_trunc('minute',actual_from) THEN actual_from:=date_trunc('minute',actual_from)+interval '1 minute'; END IF;
        from_time:=greatest(r.requested_from,actual_from);until_time:=r.requested_until;
        stale:=from_time>=until_time OR NOT private.schedule_slice_valid(from_time,until_time,source->>'zone')
          OR (source_start<from_time AND NOT private.schedule_slice_valid(source_start,from_time,source->>'zone'))
          OR (until_time<source_end AND NOT private.schedule_slice_valid(until_time,source_end,source->>'zone'));
      ELSE
        target_start:=to_timestamp((target->>'startEpoch')::double precision);target_end:=to_timestamp((target->>'endEpoch')::double precision);
        stale:=least(source_start,target_start)<=clock_timestamp()
          OR NOT private.schedule_slice_valid(source_start,source_end,source->>'zone') OR NOT private.schedule_slice_valid(target_start,target_end,target->>'zone');
      END IF;
    END IF;
    IF stale THEN new_state:='stale';
    ELSE
      INSERT INTO app.staff_schedule_exceptions(organization_id,series_id,day,cancelled)
        VALUES(p_org,(source->>'seriesId')::uuid,(source->>'day')::date,true)
        ON CONFLICT(organization_id,series_id,day) DO UPDATE SET cancelled=true,start_time=NULL,end_time=NULL;
      PERFORM set_config('gymtrack.schedule_history_series',source->>'seriesId',true);
      IF r.kind='replacement' THEN
        IF source_start<from_time THEN PERFORM private.schedule_add_slice(p_org,ss,r.requester_staff_id,source_start,from_time,source->>'zone'); END IF;
        PERFORM private.schedule_add_slice(p_org,ss,r.recipient_staff_id,from_time,until_time,source->>'zone');
        IF until_time<source_end THEN PERFORM private.schedule_add_slice(p_org,ss,r.requester_staff_id,until_time,source_end,source->>'zone'); END IF;
      ELSE
        INSERT INTO app.staff_schedule_exceptions(organization_id,series_id,day,cancelled)
          VALUES(p_org,(target->>'seriesId')::uuid,(target->>'day')::date,true)
          ON CONFLICT(organization_id,series_id,day) DO UPDATE SET cancelled=true,start_time=NULL,end_time=NULL;
        PERFORM set_config('gymtrack.schedule_history_series',target->>'seriesId',true);
        PERFORM private.schedule_add_slice(p_org,ss,r.recipient_staff_id,source_start,source_end,source->>'zone');
        PERFORM set_config('gymtrack.schedule_history_series',source->>'seriesId',true);
        PERFORM private.schedule_add_slice(p_org,ts,r.requester_staff_id,target_start,target_end,target->>'zone');
      END IF;
      PERFORM set_config('gymtrack.schedule_history_series','',true);
      new_state:='accepted';
      INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id)
        VALUES(actor,'staff.schedule_'||r.kind||'_accepted',p_org,'staff_membership',r.requester_staff_id,
          jsonb_build_object('requestId',r.id,'seriesId',source->>'seriesId','historySeriesId',COALESCE((SELECT history_series_id::text FROM app.staff_schedule_shifts WHERE organization_id=p_org AND series_id=(source->>'seriesId')::uuid LIMIT 1),source->>'seriesId'),'day',source->>'day','oldStart',source->>'start','oldEnd',source->>'end','newStart',CASE WHEN r.kind='swap' THEN target->>'start' WHEN source_start<from_time THEN source->>'start' WHEN until_time<source_end THEN to_char(until_time AT TIME ZONE (source->>'zone'),'HH24:MI') END,'newEnd',CASE WHEN r.kind='swap' THEN target->>'end' WHEN source_start<from_time THEN to_char(from_time AT TIME ZONE (source->>'zone'),'HH24:MI') WHEN until_time<source_end THEN source->>'end' END,'appliedFrom',from_time,'appliedUntil',until_time,'reason',r.reason),'staff',ss),
        (actor,'staff.schedule_'||r.kind||'_accepted',p_org,'staff_membership',r.recipient_staff_id,
          jsonb_build_object('requestId',r.id,'seriesId',COALESCE(target->>'seriesId',source->>'seriesId'),'historySeriesId',COALESCE((SELECT history_series_id::text FROM app.staff_schedule_shifts WHERE organization_id=p_org AND series_id=COALESCE(target->>'seriesId',source->>'seriesId')::uuid LIMIT 1),target->>'seriesId',source->>'seriesId'),'day',COALESCE(target->>'day',source->>'day'),'oldStart',target->>'start','oldEnd',target->>'end','newStart',CASE WHEN r.kind='swap' THEN source->>'start' ELSE to_char(from_time AT TIME ZONE (source->>'zone'),'HH24:MI') END,'newEnd',CASE WHEN r.kind='swap' THEN source->>'end' ELSE to_char(until_time AT TIME ZONE (source->>'zone'),'HH24:MI') END,'appliedFrom',from_time,'appliedUntil',until_time,'reason',r.reason),'staff',COALESCE(ts,ss));
    END IF;
  ELSE new_state:=CASE WHEN p_action='refuse' THEN 'refused' ELSE 'cancelled' END; END IF;
  UPDATE app.staff_schedule_requests SET state=new_state,resolved_at=clock_timestamp(),resolved_by=actor,
    applied_from=CASE WHEN new_state='accepted' THEN from_time ELSE NULL END,applied_until=CASE WHEN new_state='accepted' THEN until_time ELSE NULL END WHERE id=p_id;
  PERFORM private.add_staff_notification(p_org,ARRAY[r.requester_staff_id,r.recipient_staff_id],NULL,'schedule.request.'||new_state||':'||p_id::text,
    CASE new_state WHEN 'accepted' THEN 'La demande de planning a été acceptée.' WHEN 'stale' THEN 'La demande est périmée : le planning ou les accès ont changé.'
      WHEN 'refused' THEN 'La demande de planning a été refusée.' ELSE 'La demande de planning a été retirée.' END,
    '/dashboard/schedule?organization='||p_org::text||'&view=requests');
  IF new_state='accepted' THEN
    PERFORM private.add_staff_notification(p_org,ARRAY(SELECT id FROM app.staff_memberships WHERE organization_id=p_org AND role='owner' AND revoked_at IS NULL AND id NOT IN(r.requester_staff_id,r.recipient_staff_id)),
      NULL,'schedule.request.accepted:'||p_id::text,
      CASE WHEN r.kind='swap' THEN 'Échange accepté : '||(source->>'start')||'–'||(source->>'end')||' / '||(target->>'start')||'–'||(target->>'end')
        ELSE 'Remplacement accepté : '||(source->>'start')||'–'||(source->>'end')||' → '||to_char(from_time AT TIME ZONE (source->>'zone'),'HH24:MI')||'–'||to_char(until_time AT TIME ZONE (source->>'zone'),'HH24:MI') END,
      '/dashboard/schedule?organization='||p_org::text||'&site='||ss::text||'&week='||(((source->>'day')::date)-(extract(isodow FROM (source->>'day')::date)::int-1))::text);
  END IF;
  RETURN new_state;
END
$$;

CREATE FUNCTION private.list_staff_schedule_history(p_org uuid,p_site uuid,p_person uuid,p_series uuid,p_from date,p_until date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  member app.staff_memberships%ROWTYPE; origin uuid;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN NULL; END IF;
  SELECT * INTO member FROM app.staff_memberships WHERE organization_id=p_org AND auth_user_id=actor AND revoked_at IS NULL;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM app.organizations WHERE id=p_org AND status IN ('active','suspended'))
    OR (member.role IS NULL AND NOT EXISTS(SELECT 1 FROM app.staff_role_permissions WHERE staff_role_id=member.custom_role_id AND permission_key='schedule.read')) THEN RETURN NULL; END IF;
  IF member.role IS DISTINCT FROM 'owner' AND (p_person IS NOT NULL AND p_person<>member.id OR p_site IS NOT NULL AND NOT EXISTS(
    SELECT 1 FROM app.site_assignments a WHERE a.organization_id=p_org AND a.staff_membership_id=member.id AND a.site_id=p_site AND a.revoked_at IS NULL)) THEN RETURN NULL; END IF;
  IF p_site IS NOT NULL AND NOT EXISTS(SELECT 1 FROM app.sites WHERE organization_id=p_org AND id=p_site) THEN RETURN NULL; END IF;
  IF p_series IS NOT NULL THEN
    SELECT coalesce(s.history_series_id,s.series_id) INTO origin FROM app.staff_schedule_shifts s
    WHERE s.organization_id=p_org AND s.series_id=p_series AND (member.role='owner' OR s.staff_membership_id=member.id)
      AND (p_site IS NULL OR s.site_id=p_site) LIMIT 1;
    IF NOT FOUND THEN origin:=p_series; END IF;
  END IF;
  IF p_from IS NOT NULL AND p_until IS NOT NULL AND p_from>p_until THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('people',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',m.id,'name',COALESCE(m.display_name,'Personnel')) ORDER BY m.display_name,m.id) FROM app.staff_memberships m WHERE m.organization_id=p_org AND (member.role='owner' OR m.id=member.id)),'[]'::jsonb),'items',(SELECT COALESCE(jsonb_agg(item ORDER BY at DESC,id DESC),'[]'::jsonb) FROM (
    SELECT a.id,a.created_at AS at,jsonb_build_object('id',a.id,'at',a.created_at,'personId',a.resource_id,
      'person',COALESCE(subject.display_name,'Personnel'),'actor',COALESCE(author.display_name,'Personnel'),
      'siteId',a.site_id,'site',site.name,'day',a.metadata->>'day','seriesId',a.metadata->>'seriesId',
      'kind',a.event_type,'oldStart',a.metadata->>'oldStart','oldEnd',a.metadata->>'oldEnd',
      'newStart',a.metadata->>'newStart','newEnd',a.metadata->>'newEnd','reason',a.metadata->>'reason',
      'appliedFrom',a.metadata->>'appliedFrom','appliedUntil',a.metadata->>'appliedUntil','zone',site.timezone) AS item
    FROM private.audit_events a JOIN app.sites site ON site.organization_id=a.organization_id AND site.id=a.site_id
    LEFT JOIN app.staff_memberships subject ON subject.organization_id=a.organization_id AND subject.id=a.resource_id
    LEFT JOIN LATERAL (SELECT display_name FROM app.staff_memberships m WHERE m.organization_id=a.organization_id AND m.auth_user_id=a.actor_auth_user_id ORDER BY m.revoked_at NULLS FIRST LIMIT 1) author ON true
    WHERE a.organization_id=p_org AND a.event_type IN ('staff.schedule_changed','staff.schedule_replacement_accepted','staff.schedule_swap_accepted')
      AND (member.role='owner' OR (a.resource_id=member.id AND EXISTS(SELECT 1 FROM app.site_assignments sa WHERE sa.organization_id=p_org AND sa.staff_membership_id=member.id AND sa.site_id=a.site_id AND sa.revoked_at IS NULL)))
      AND (p_site IS NULL OR a.site_id=p_site) AND (p_person IS NULL OR a.resource_id=p_person)
      AND (p_series IS NULL OR a.metadata->>'seriesId' IN(p_series::text,origin::text) OR a.metadata->>'historySeriesId'=origin::text)
      AND (p_from IS NULL OR a.created_at >= (p_from::timestamp AT TIME ZONE site.timezone))
      AND (p_until IS NULL OR a.created_at < ((p_until+1)::timestamp AT TIME ZONE site.timezone))
    ORDER BY a.created_at DESC,a.id DESC LIMIT 100
  ) bounded));
END
$$;

-- A read-only projection, scoped to the signed-in user's uncounted cash sessions.
-- No notification is persisted for a shift that no longer exists; the same due end is one item.
CREATE FUNCTION private.cash_shift_reminders(p_org uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH own AS MATERIALIZED (
   SELECT c.id,c.site_id,c.opened_at,m.id AS staff_id,s.timezone,s.name
   FROM app.cash_sessions c JOIN app.staff_memberships m ON m.organization_id=c.organization_id AND m.auth_user_id=c.person_auth_user_id AND m.revoked_at IS NULL
   JOIN app.sites s ON s.organization_id=c.organization_id AND s.id=c.site_id
   JOIN app.organizations o ON o.id=c.organization_id AND o.status='active'
   JOIN app.organization_schedule_settings settings ON settings.organization_id=c.organization_id AND settings.enabled
   WHERE c.organization_id=p_org AND c.person_auth_user_id=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid
    AND c.counted_at IS NULL AND private.credential_gate_allows_business_access()
    AND (m.role='owner' OR EXISTS(SELECT 1 FROM app.site_assignments a WHERE a.organization_id=p_org AND a.staff_membership_id=m.id AND a.site_id=c.site_id AND a.revoked_at IS NULL))
 ), ends AS (
   SELECT own.id,own.site_id,own.name,own.timezone,matched.ends_at
   FROM own CROSS JOIN LATERAL (
     SELECT min(t.ends_at) AS ends_at FROM app.staff_schedule_shifts sh
     CROSS JOIN LATERAL generate_series(
        (sh.first_day+greatest(0,((own.opened_at AT TIME ZONE own.timezone)::date-1-sh.first_day+6)/7)*7)::timestamp,
        least(COALESCE(sh.last_day,'infinity'::date),(statement_timestamp() AT TIME ZONE own.timezone)::date+1)::timestamp,interval '7 days') d(day)
     LEFT JOIN app.staff_schedule_exceptions ex ON ex.organization_id=sh.organization_id AND ex.series_id=sh.series_id AND ex.day=d.day::date
     CROSS JOIN LATERAL (SELECT (d.day::date+COALESCE(ex.end_time,sh.end_time)+CASE WHEN COALESCE(ex.end_time,sh.end_time)<COALESCE(ex.start_time,sh.start_time) THEN interval '1 day' ELSE interval '0 day' END) AT TIME ZONE own.timezone AS ends_at) t
     WHERE sh.organization_id=p_org AND sh.site_id=own.site_id AND sh.staff_membership_id=own.staff_id
       AND NOT COALESCE(ex.cancelled,false) AND t.ends_at>=own.opened_at
   ) matched WHERE matched.ends_at IS NOT NULL
 ), due AS (SELECT *,ends_at-interval '30 minutes' AS due_at FROM ends)
 SELECT jsonb_build_object('items',COALESCE(jsonb_agg(jsonb_build_object('id',id::text||':'||extract(epoch FROM ends_at)::text,'siteId',site_id,'site',name,'end',ends_at,'zone',timezone)
  ORDER BY ends_at,site_id) FILTER (WHERE due_at<=statement_timestamp()),'[]'::jsonb),
  'delay',extract(epoch FROM (min(due_at) FILTER(WHERE due_at>statement_timestamp())-statement_timestamp()))*1000) FROM due
$$;

-- Reuse the existing authenticated notification invalidation channel. No external push.
CREATE FUNCTION private.refresh_cash_shift_reminders() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE org uuid; person uuid; topic_name text;
BEGIN
 IF TG_TABLE_NAME='cash_sessions' THEN
   org:=NEW.organization_id;person:=NEW.person_auth_user_id;
 ELSE
   org:=NEW.organization_id;
   SELECT auth_user_id INTO person FROM app.staff_memberships WHERE organization_id=org AND id=NEW.resource_id;
 END IF;
 IF person IS NOT NULL AND to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL THEN
   FOR topic_name IN SELECT topic FROM realtime_auth.announcement_channels WHERE organization_id=org AND auth_user_id=person LOOP
     PERFORM realtime.send('{}'::jsonb,'announcements.changed',topic_name,true);
   END LOOP;
 END IF;
 RETURN NEW;
END
$$;
CREATE TRIGGER cash_shift_reminder_refresh AFTER INSERT OR UPDATE OF counted_at,closed_at ON app.cash_sessions
FOR EACH ROW EXECUTE FUNCTION private.refresh_cash_shift_reminders();
CREATE TRIGGER schedule_history_reminder_refresh AFTER INSERT ON private.audit_events
FOR EACH ROW WHEN (NEW.event_type IN ('staff.schedule_changed','staff.schedule_created','staff.schedule_replacement_accepted','staff.schedule_swap_accepted'))
EXECUTE FUNCTION private.refresh_cash_shift_reminders();

REVOKE ALL ON FUNCTION private.list_staff_schedule_history(uuid,uuid,uuid,uuid,date,date),private.cash_shift_reminders(uuid),private.refresh_cash_shift_reminders()
 FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.list_staff_schedule_history(uuid,uuid,uuid,uuid,date,date),private.cash_shift_reminders(uuid) TO gymtrack_runtime;
COMMIT;
