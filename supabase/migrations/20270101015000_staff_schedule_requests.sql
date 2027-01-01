BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='30s';

ALTER TABLE app.staff_role_permissions DROP CONSTRAINT staff_role_permissions_key_check;
ALTER TABLE app.staff_role_permissions ADD CONSTRAINT staff_role_permissions_key_check CHECK (permission_key IN (
  'members.read','members.create','members.update','members.move','members.archive',
  'plans.read','memberships.read','memberships.create','memberships.update',
  'periods.read','periods.generate','payments.read','payments.collect','payments.price.change','payments.summary.read',
  'closures.manage','receipts.find','schedule.read','schedule.edit','schedule.own.edit','cash.handover.read'
));

ALTER TABLE app.staff_schedule_shifts ADD COLUMN revision uuid;
ALTER TABLE app.staff_schedule_shifts ALTER COLUMN revision SET DEFAULT gen_random_uuid();
ALTER TABLE app.staff_schedule_exceptions ADD COLUMN revision uuid;
ALTER TABLE app.staff_schedule_exceptions ALTER COLUMN revision SET DEFAULT gen_random_uuid();
CREATE FUNCTION private.bump_schedule_revision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN NEW.revision:=gen_random_uuid(); RETURN NEW; END
$$;
CREATE TRIGGER staff_schedule_revision_trigger BEFORE UPDATE ON app.staff_schedule_shifts FOR EACH ROW EXECUTE FUNCTION private.bump_schedule_revision();
CREATE TRIGGER staff_schedule_exception_revision_trigger BEFORE UPDATE ON app.staff_schedule_exceptions FOR EACH ROW EXECUTE FUNCTION private.bump_schedule_revision();

CREATE TABLE app.staff_schedule_requests (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  requester_staff_id uuid NOT NULL,
  recipient_staff_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('replacement','swap')),
  payload jsonb NOT NULL,
  source_snapshot jsonb NOT NULL,
  target_snapshot jsonb,
  reason text CHECK (reason IS NULL OR char_length(btrim(reason)) BETWEEN 1 AND 500),
  requested_from timestamptz,
  requested_until timestamptz,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','accepted','refused','cancelled','stale')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  applied_from timestamptz,
  applied_until timestamptz,
  FOREIGN KEY (organization_id,requester_staff_id) REFERENCES app.staff_memberships(organization_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id,recipient_staff_id) REFERENCES app.staff_memberships(organization_id,id) ON DELETE RESTRICT,
  CHECK (requester_staff_id<>recipient_staff_id),
  CHECK ((kind='replacement' AND target_snapshot IS NULL AND requested_from IS NOT NULL AND requested_until IS NOT NULL AND requested_until>requested_from)
    OR (kind='swap' AND target_snapshot IS NOT NULL AND requested_from IS NULL AND requested_until IS NULL)),
  CHECK ((state='pending' AND resolved_at IS NULL AND resolved_by IS NULL) OR (state<>'pending' AND resolved_at IS NOT NULL AND resolved_by IS NOT NULL))
);
CREATE INDEX staff_schedule_requests_requester_idx ON app.staff_schedule_requests(organization_id,requester_staff_id,created_at DESC,id);
CREATE INDEX staff_schedule_requests_recipient_idx ON app.staff_schedule_requests(organization_id,recipient_staff_id,created_at DESC,id);
CREATE INDEX staff_schedule_requests_resolver_idx ON app.staff_schedule_requests(resolved_by);
ALTER TABLE app.staff_schedule_requests OWNER TO postgres;
ALTER TABLE app.staff_schedule_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.staff_schedule_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.staff_schedule_requests FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT SELECT ON app.staff_schedule_requests TO gymtrack_runtime;
CREATE POLICY schedule_requests_credential_gate ON app.staff_schedule_requests AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY schedule_requests_owner_read ON app.staff_schedule_requests FOR SELECT TO gymtrack_runtime
  USING (organization_id=ANY((SELECT private.actor_owner_organization_ids())::uuid[]));

CREATE FUNCTION private.schedule_staff_at_site(p_org uuid,p_staff uuid,p_site uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT EXISTS(SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id=m.organization_id
    JOIN app.sites site ON site.organization_id=m.organization_id AND site.id=p_site
    WHERE m.organization_id=p_org AND m.id=p_staff AND m.revoked_at IS NULL AND o.status='active'
      AND (m.role='owner' OR EXISTS(SELECT 1 FROM app.site_assignments a WHERE a.organization_id=p_org AND a.staff_membership_id=m.id AND a.site_id=p_site AND a.revoked_at IS NULL)))
$$;

CREATE FUNCTION private.may_change_own_schedule(p_org uuid,p_site uuid,p_staff uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
  SELECT private.credential_gate_allows_business_access()
    AND EXISTS(SELECT 1 FROM app.organization_schedule_settings WHERE organization_id=p_org AND enabled)
    AND private.schedule_staff_at_site(p_org,p_staff,p_site)
    AND EXISTS(SELECT 1 FROM app.staff_memberships m WHERE m.organization_id=p_org AND m.id=p_staff
      AND m.auth_user_id=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid
      AND (m.role='owner' OR (m.custom_role_id IS NOT NULL AND
        (SELECT count(*) FROM app.staff_role_permissions p WHERE p.staff_role_id=m.custom_role_id AND p.permission_key IN ('schedule.read','schedule.own.edit'))=2)))
$$;

CREATE FUNCTION private.schedule_occurrence(p_org uuid,p_site uuid,p_series uuid,p_day date)
RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object('segmentId',s.id,'revision',s.revision,'exceptionRevision',e.revision,'seriesId',s.series_id,
    'siteId',s.site_id,'siteName',site.name,'zone',site.timezone,'staffId',s.staff_membership_id,'staffName',s.staff_name,'day',p_day::text,
    'start',left(COALESCE(e.start_time,s.start_time)::text,5),'end',left(COALESCE(e.end_time,s.end_time)::text,5),
    'startEpoch',extract(epoch FROM ((p_day+COALESCE(e.start_time,s.start_time)) AT TIME ZONE site.timezone)),
    'endEpoch',extract(epoch FROM ((p_day+COALESCE(e.end_time,s.end_time)+CASE WHEN COALESCE(e.end_time,s.end_time)<COALESCE(e.start_time,s.start_time) THEN interval '1 day' ELSE interval '0 day' END) AT TIME ZONE site.timezone)))
  FROM app.staff_schedule_shifts s JOIN app.sites site ON site.organization_id=s.organization_id AND site.id=s.site_id
  LEFT JOIN app.staff_schedule_exceptions e ON e.organization_id=s.organization_id AND e.series_id=s.series_id AND e.day=p_day
  WHERE s.organization_id=p_org AND s.site_id=p_site AND s.series_id=p_series AND p_day>=s.first_day AND (s.last_day IS NULL OR p_day<=s.last_day)
    AND (p_day-s.first_day)%7=0 AND NOT COALESCE(e.cancelled,false)
  ORDER BY s.first_day DESC LIMIT 1
$$;

CREATE FUNCTION private.schedule_notify_direct_change(p_org uuid,p_site uuid,p_staff uuid,p_day date,p_message text,p_key uuid)
RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  batch text:=NULLIF(current_setting('gymtrack.schedule_batch',true),'');
BEGIN
  RETURN private.add_staff_notification(p_org,
    ARRAY(SELECT id FROM app.staff_memberships WHERE organization_id=p_org AND revoked_at IS NULL AND auth_user_id<>actor AND (id=p_staff OR role='owner')),
    NULL,COALESCE('schedule.copied:'||batch,'schedule.changed:'||p_key::text),
    CASE WHEN batch IS NULL THEN p_message ELSE 'Les horaires de la semaine précédente ont été copiés.' END,
    '/dashboard/schedule?organization='||p_org::text||'&site='||p_site::text||'&week='||(p_day-(extract(isodow FROM p_day)::int-1))::text);
END
$$;

CREATE FUNCTION private.propose_staff_schedule_request(p_org uuid,p_id uuid,p_kind text,p_site uuid,p_series uuid,p_day date,
 p_recipient uuid,p_start time,p_end time,p_target_site uuid,p_target_series uuid,p_target_day date,p_reason text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid;
  m app.staff_memberships%ROWTYPE; previous app.staff_schedule_requests%ROWTYPE; source jsonb; target jsonb; payload jsonb;
  requested_from timestamptz; requested_until timestamptz; first_day date; last_day date; zone text;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN 'denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  SELECT * INTO m FROM app.staff_memberships WHERE organization_id=p_org AND auth_user_id=actor AND revoked_at IS NULL;
  IF NOT FOUND OR NOT private.may_change_own_schedule(p_org,p_site,m.id) THEN RETURN 'denied'; END IF;
  IF p_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('replacement','swap') OR p_day IS NULL OR p_recipient IS NULL OR p_recipient=m.id
    OR (p_reason IS NOT NULL AND char_length(btrim(p_reason)) NOT BETWEEN 1 AND 500) THEN RETURN 'invalid'; END IF;
  IF NOT private.schedule_staff_at_site(p_org,p_recipient,p_site) THEN RETURN 'denied'; END IF;
  payload:=jsonb_build_object('kind',p_kind,'site',p_site,'series',p_series,'day',p_day,'recipient',p_recipient,'from',p_start,'until',p_end,
    'targetSite',p_target_site,'targetSeries',p_target_series,'targetDay',p_target_day,'reason',btrim(p_reason));
  SELECT * INTO previous FROM app.staff_schedule_requests WHERE organization_id=p_org AND id=p_id;
  IF FOUND THEN
    IF previous.requester_staff_id=m.id AND previous.payload=payload THEN RETURN previous.state; END IF;
    RETURN 'conflict';
  END IF;
  source:=private.schedule_occurrence(p_org,p_site,p_series,p_day);
  IF source IS NULL OR (source->>'staffId')::uuid<>m.id THEN RETURN 'denied'; END IF;
  IF to_timestamp((source->>'endEpoch')::double precision)<=clock_timestamp() THEN RETURN 'conflict'; END IF;
  IF p_kind='replacement' THEN
    IF p_start IS NULL OR p_end IS NULL OR p_start=p_end OR p_start>='24:00'::time OR p_end>='24:00'::time
      OR p_target_site IS NOT NULL OR p_target_series IS NOT NULL OR p_target_day IS NOT NULL THEN RETURN 'invalid'; END IF;
    zone:=source->>'zone'; first_day:=p_day;
    IF (source->>'end')::time<(source->>'start')::time AND p_start<(source->>'start')::time THEN first_day:=p_day+1; END IF;
    last_day:=first_day+CASE WHEN p_end<p_start THEN 1 ELSE 0 END;
    requested_from:=(first_day+p_start) AT TIME ZONE zone;
    requested_until:=(last_day+p_end) AT TIME ZONE zone;
    IF requested_from<to_timestamp((source->>'startEpoch')::double precision) OR requested_until>to_timestamp((source->>'endEpoch')::double precision)
      OR requested_until<=greatest(requested_from,clock_timestamp()) THEN RETURN 'invalid'; END IF;
  ELSE
    IF p_start IS NOT NULL OR p_end IS NOT NULL OR p_target_site IS NULL OR p_target_series IS NULL OR p_target_day IS NULL THEN RETURN 'invalid'; END IF;
    IF NOT private.schedule_staff_at_site(p_org,m.id,p_target_site) OR NOT private.schedule_staff_at_site(p_org,p_recipient,p_target_site) THEN RETURN 'denied'; END IF;
    target:=private.schedule_occurrence(p_org,p_target_site,p_target_series,p_target_day);
    IF target IS NULL OR (target->>'staffId')::uuid<>p_recipient THEN RETURN 'conflict'; END IF;
    IF least(to_timestamp((source->>'startEpoch')::double precision),to_timestamp((target->>'startEpoch')::double precision))<=clock_timestamp() THEN RETURN 'conflict'; END IF;
  END IF;
  INSERT INTO app.staff_schedule_requests(id,organization_id,requester_staff_id,recipient_staff_id,kind,payload,source_snapshot,target_snapshot,reason,requested_from,requested_until)
    VALUES(p_id,p_org,m.id,p_recipient,p_kind,payload,source,target,btrim(p_reason),requested_from,requested_until);
  PERFORM private.add_staff_notification(p_org,ARRAY[p_recipient],NULL,'schedule.request:'||p_id::text,
    CASE WHEN p_kind='swap' THEN 'Un collègue vous propose un échange d’horaires.' ELSE 'Un collègue vous propose un remplacement.' END,
    '/dashboard/schedule?organization='||p_org::text||'&view=requests');
  RETURN 'pending';
END
$$;

CREATE FUNCTION private.schedule_slice_valid(p_from timestamptz,p_until timestamptz,p_zone text)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT p_from<p_until AND p_until-p_from<=interval '25 hours'
    AND ((p_from AT TIME ZONE p_zone) AT TIME ZONE p_zone)=p_from
    AND ((p_until AT TIME ZONE p_zone) AT TIME ZONE p_zone)=p_until
    AND (p_from AT TIME ZONE p_zone)::time<>(p_until AT TIME ZONE p_zone)::time
    AND (p_until AT TIME ZONE p_zone)::date=(p_from AT TIME ZONE p_zone)::date+CASE WHEN (p_until AT TIME ZONE p_zone)::time<(p_from AT TIME ZONE p_zone)::time THEN 1 ELSE 0 END
$$;

CREATE FUNCTION private.schedule_add_slice(p_org uuid,p_site uuid,p_staff uuid,p_from timestamptz,p_until timestamptz,p_zone text)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE new_id uuid:=gen_random_uuid(); local_start timestamp; local_end timestamp; name text;
BEGIN
  IF NOT private.schedule_slice_valid(p_from,p_until,p_zone) THEN RAISE EXCEPTION 'Invalid shift segment' USING ERRCODE='23514'; END IF;
  local_start:=p_from AT TIME ZONE p_zone;local_end:=p_until AT TIME ZONE p_zone;
  SELECT COALESCE(NULLIF(btrim(display_name),''),'Personnel') INTO name FROM app.staff_memberships WHERE organization_id=p_org AND id=p_staff;
  INSERT INTO app.staff_schedule_shifts(id,organization_id,site_id,staff_membership_id,series_id,first_day,last_day,start_time,end_time,staff_name)
    VALUES(new_id,p_org,p_site,p_staff,new_id,local_start::date,local_start::date,local_start::time,local_end::time,left(name,201));
END
$$;

CREATE FUNCTION private.respond_staff_schedule_request(p_org uuid,p_id uuid,p_action text)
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
      IF r.kind='replacement' THEN
        IF source_start<from_time THEN PERFORM private.schedule_add_slice(p_org,ss,r.requester_staff_id,source_start,from_time,source->>'zone'); END IF;
        PERFORM private.schedule_add_slice(p_org,ss,r.recipient_staff_id,from_time,until_time,source->>'zone');
        IF until_time<source_end THEN PERFORM private.schedule_add_slice(p_org,ss,r.requester_staff_id,until_time,source_end,source->>'zone'); END IF;
      ELSE
        INSERT INTO app.staff_schedule_exceptions(organization_id,series_id,day,cancelled)
          VALUES(p_org,(target->>'seriesId')::uuid,(target->>'day')::date,true)
          ON CONFLICT(organization_id,series_id,day) DO UPDATE SET cancelled=true,start_time=NULL,end_time=NULL;
        PERFORM private.schedule_add_slice(p_org,ss,r.recipient_staff_id,source_start,source_end,source->>'zone');
        PERFORM private.schedule_add_slice(p_org,ts,r.requester_staff_id,target_start,target_end,target->>'zone');
      END IF;
      new_state:='accepted';
      INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id)
        VALUES(actor,'staff.schedule_'||r.kind||'_accepted',p_org,'staff_membership',r.requester_staff_id,
          jsonb_build_object('requestId',r.id,'day',source->>'day','oldStart',source->>'start','oldEnd',source->>'end'),'staff',ss),
        (actor,'staff.schedule_'||r.kind||'_accepted',p_org,'staff_membership',r.recipient_staff_id,
          jsonb_build_object('requestId',r.id,'day',COALESCE(target->>'day',source->>'day'),'oldStart',COALESCE(target->>'start',source->>'start'),'oldEnd',COALESCE(target->>'end',source->>'end')),'staff',COALESCE(ts,ss));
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

CREATE FUNCTION private.list_staff_schedule_requests(p_org uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid; m app.staff_memberships%ROWTYPE;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN NULL; END IF;
  SELECT * INTO m FROM app.staff_memberships WHERE organization_id=p_org AND auth_user_id=actor AND revoked_at IS NULL;
  IF NOT FOUND OR NOT EXISTS(SELECT 1 FROM app.organizations WHERE id=p_org AND status='active') THEN RETURN NULL; END IF;
  RETURN COALESCE((SELECT jsonb_agg(jsonb_build_object('id',r.id,'kind',r.kind,'state',r.state,'sent',r.requester_staff_id=m.id,
    'reason',r.reason,'createdAt',r.created_at,'requestedFrom',r.requested_from,'requestedUntil',r.requested_until,'appliedFrom',r.applied_from,'appliedUntil',r.applied_until,
    'requesterName',COALESCE((SELECT display_name FROM app.staff_memberships WHERE organization_id=p_org AND id=r.requester_staff_id),'Personnel'),
    'recipientName',COALESCE((SELECT display_name FROM app.staff_memberships WHERE organization_id=p_org AND id=r.recipient_staff_id),'Personnel'),
    'source',r.source_snapshot-ARRAY['segmentId','revision','exceptionRevision','startEpoch','endEpoch'],
    'target',r.target_snapshot-ARRAY['segmentId','revision','exceptionRevision','startEpoch','endEpoch']) ORDER BY (r.state='pending') DESC,r.created_at DESC,r.id)
    FROM (SELECT * FROM app.staff_schedule_requests WHERE organization_id=p_org AND (requester_staff_id=m.id OR recipient_staff_id=m.id)
      AND private.schedule_staff_at_site(p_org,m.id,(source_snapshot->>'siteId')::uuid)
      AND (kind='replacement' OR private.schedule_staff_at_site(p_org,m.id,(target_snapshot->>'siteId')::uuid))
      ORDER BY (state='pending') DESC,created_at DESC,id LIMIT 100) r),'[]'::jsonb);
END
$$;

CREATE OR REPLACE FUNCTION private.create_staff_schedule_shift(p_org uuid,p_site uuid,p_staff uuid,p_id uuid,p_day date,p_start time,p_end time,p_weekly boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF((SELECT current_setting('gymtrack.auth_user_id',true)),'')::uuid;
  target_name text;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN 'denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  IF NOT EXISTS (
    SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id=m.organization_id
    WHERE m.organization_id=p_org AND m.auth_user_id=actor AND m.revoked_at IS NULL AND o.status='active'
      AND (m.role='owner' OR (m.custom_role_id IS NOT NULL
        AND (SELECT count(*) FROM app.staff_role_permissions p WHERE p.staff_role_id=m.custom_role_id AND p.permission_key IN ('schedule.read','schedule.edit'))=2
        AND EXISTS (SELECT 1 FROM app.site_assignments a WHERE a.organization_id=p_org AND a.staff_membership_id=m.id AND a.site_id=p_site AND a.revoked_at IS NULL)))
  ) THEN RETURN 'denied'; END IF;
  IF NOT EXISTS (SELECT 1 FROM app.organization_schedule_settings WHERE organization_id=p_org AND enabled) THEN RETURN 'disabled'; END IF;
  IF p_id IS NULL OR p_day IS NULL OR p_start IS NULL OR p_end IS NULL OR p_start=p_end OR p_start>='24:00'::time OR p_end>='24:00'::time OR p_weekly IS NULL THEN RETURN 'invalid'; END IF;
  SELECT COALESCE(NULLIF(btrim(m.display_name),''),'Personnel') INTO target_name
  FROM app.staff_memberships m WHERE m.organization_id=p_org AND m.id=p_staff AND m.revoked_at IS NULL
  AND EXISTS (SELECT 1 FROM app.sites s WHERE s.organization_id=p_org AND s.id=p_site)
  AND (m.role='owner' OR EXISTS (SELECT 1 FROM app.site_assignments a WHERE a.organization_id=p_org AND a.staff_membership_id=m.id AND a.site_id=p_site AND a.revoked_at IS NULL));
  IF target_name IS NULL THEN RETURN 'invalid'; END IF;
  IF EXISTS (SELECT 1 FROM app.staff_schedule_shifts WHERE id=p_id) THEN
    IF EXISTS (SELECT 1 FROM app.staff_schedule_shifts WHERE id=p_id AND organization_id=p_org AND site_id=p_site AND staff_membership_id=p_staff AND first_day=p_day AND start_time=p_start AND end_time=p_end AND last_day IS NOT DISTINCT FROM CASE WHEN p_weekly THEN NULL ELSE p_day END) THEN RETURN 'saved'; END IF;
    RETURN 'conflict';
  END IF;
  INSERT INTO app.staff_schedule_shifts(id,organization_id,site_id,staff_membership_id,series_id,first_day,last_day,start_time,end_time,staff_name)
  VALUES(p_id,p_org,p_site,p_staff,p_id,p_day,CASE WHEN p_weekly THEN NULL ELSE p_day END,p_start,p_end,left(target_name,201));
  INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id)
  VALUES(actor,'staff.schedule_created',p_org,'staff_membership',p_staff,'{}'::jsonb,'staff',p_site);
  PERFORM private.schedule_notify_direct_change(p_org,p_site,p_staff,p_day,'Horaire ajouté : '||left(p_start::text,5)||'–'||left(p_end::text,5),p_id);
  RETURN 'saved';
END
$$;
CREATE OR REPLACE FUNCTION private.change_staff_schedule_shift(p_org uuid,p_site uuid,p_series uuid,p_day date,p_start time,p_end time,p_future boolean,p_remove boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE segment app.staff_schedule_shifts%ROWTYPE;
DECLARE series_end date;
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
  SELECT CASE WHEN bool_or(last_day IS NULL) THEN NULL ELSE max(last_day) END INTO series_end
  FROM app.staff_schedule_shifts WHERE organization_id=p_org AND series_id=p_series;
  IF NOT p_future THEN
    INSERT INTO app.staff_schedule_exceptions(organization_id,series_id,day,start_time,end_time,cancelled)
    VALUES(p_org,p_series,p_day,CASE WHEN p_remove THEN NULL ELSE p_start END,CASE WHEN p_remove THEN NULL ELSE p_end END,p_remove)
    ON CONFLICT(organization_id,series_id,day) DO UPDATE SET start_time=excluded.start_time,end_time=excluded.end_time,cancelled=excluded.cancelled;
  ELSE
    DELETE FROM app.staff_schedule_shifts WHERE organization_id=p_org AND site_id=p_site AND series_id=p_series AND first_day>=p_day;
    UPDATE app.staff_schedule_shifts SET last_day=p_day-1 WHERE organization_id=p_org AND site_id=p_site AND series_id=p_series AND first_day<p_day AND (last_day IS NULL OR last_day>=p_day);
    IF NOT p_remove THEN
      INSERT INTO app.staff_schedule_shifts(id,organization_id,site_id,staff_membership_id,series_id,first_day,last_day,start_time,end_time,staff_name)
      VALUES(gen_random_uuid(),p_org,p_site,segment.staff_membership_id,p_series,p_day,
        series_end,p_start,p_end,segment.staff_name);
      DELETE FROM app.staff_schedule_exceptions WHERE organization_id=p_org AND series_id=p_series AND day=p_day;
    ELSE
      DELETE FROM app.staff_schedule_exceptions WHERE organization_id=p_org AND series_id=p_series AND day>=p_day;
    END IF;
  END IF;
  INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id)
  VALUES(NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid,'staff.schedule_changed',p_org,'staff_membership',segment.staff_membership_id,jsonb_build_object('day',p_day,'future',p_future,'removed',p_remove,'oldStart',old_shift->>'start','oldEnd',old_shift->>'end','newStart',CASE WHEN p_remove THEN NULL ELSE left(p_start::text,5) END,'newEnd',CASE WHEN p_remove THEN NULL ELSE left(p_end::text,5) END),'staff',p_site);
  PERFORM private.schedule_notify_direct_change(p_org,p_site,segment.staff_membership_id,p_day,'Horaire modifié : '||COALESCE((old_shift->>'start')||'–'||(old_shift->>'end'),'Retiré')||' → '||CASE WHEN p_remove THEN 'Retiré' ELSE left(p_start::text,5)||'–'||left(p_end::text,5) END||CASE WHEN p_future THEN ' (jours suivants)' ELSE '' END,gen_random_uuid());
  RETURN 'saved';
END
$$;
CREATE OR REPLACE FUNCTION private.copy_staff_schedule_week(p_org uuid,p_site uuid,p_monday date) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE source jsonb; target jsonb; item jsonb; id uuid; copied integer:=0; status text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  IF NOT private.may_edit_staff_schedule(p_org,p_site) OR p_monday IS NULL OR extract(isodow FROM p_monday)<>1 THEN RETURN -1; END IF;
  source:=private.read_staff_schedule_week(p_org,p_site,p_monday-7);
  target:=private.read_staff_schedule_week(p_org,p_site,p_monday);
  PERFORM set_config('gymtrack.schedule_batch',gen_random_uuid()::text,true);
  FOR item IN SELECT value FROM jsonb_array_elements(source->'shifts') LOOP
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(target->'shifts') t
      WHERE t->>'staffId'=item->>'staffId' AND (t->>'day')::date=(item->>'day')::date+7
      AND (t->>'seriesId'=item->>'seriesId' OR (t->>'start'=item->>'start' AND t->>'end'=item->>'end'))) THEN CONTINUE; END IF;
    IF EXISTS (SELECT 1 FROM app.staff_schedule_shifts s WHERE s.organization_id=p_org AND s.site_id=p_site AND s.series_id=(item->>'seriesId')::uuid AND (item->>'day')::date+7>=s.first_day AND (s.last_day IS NULL OR (item->>'day')::date+7<=s.last_day)) THEN CONTINUE; END IF;
    id:=gen_random_uuid();
    status:=private.create_staff_schedule_shift(p_org,p_site,(item->>'staffId')::uuid,id,(item->>'day')::date+7,(item->>'start')::time,(item->>'end')::time,false);
    IF status='saved' THEN
      copied:=copied+1;
      target:=jsonb_set(target,'{shifts}',(target->'shifts')||jsonb_build_array(jsonb_build_object('staffId',item->>'staffId','day',((item->>'day')::date+7)::text,'start',item->>'start','end',item->>'end','seriesId',id)));
    END IF;
  END LOOP;
  PERFORM set_config('gymtrack.schedule_batch','',true);
  RETURN copied;
END
$$;
CREATE FUNCTION private.change_own_staff_schedule_shift(p_org uuid,p_site uuid,p_series uuid,p_day date,p_start time,p_end time,p_future boolean,p_remove boolean)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE subject uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  SELECT staff_membership_id INTO subject FROM app.staff_schedule_shifts WHERE organization_id=p_org AND site_id=p_site AND series_id=p_series
    AND p_day>=first_day AND (last_day IS NULL OR p_day<=last_day) AND (p_day-first_day)%7=0;
  IF NOT FOUND OR NOT private.may_change_own_schedule(p_org,p_site,subject) THEN RETURN 'denied'; END IF;
  RETURN private.change_staff_schedule_shift(p_org,p_site,p_series,p_day,p_start,p_end,p_future,p_remove);
END
$$;
REVOKE ALL ON FUNCTION private.change_own_staff_schedule_shift(uuid,uuid,uuid,date,time,time,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.change_own_staff_schedule_shift(uuid,uuid,uuid,date,time,time,boolean,boolean) TO gymtrack_runtime;

REVOKE ALL ON FUNCTION private.bump_schedule_revision(),private.schedule_staff_at_site(uuid,uuid,uuid),
  private.may_change_own_schedule(uuid,uuid,uuid),private.schedule_occurrence(uuid,uuid,uuid,date),
  private.schedule_notify_direct_change(uuid,uuid,uuid,date,text,uuid),private.propose_staff_schedule_request(uuid,uuid,text,uuid,uuid,date,uuid,time,time,uuid,uuid,date,text),
  private.schedule_slice_valid(timestamptz,timestamptz,text),private.schedule_add_slice(uuid,uuid,uuid,timestamptz,timestamptz,text),
  private.respond_staff_schedule_request(uuid,uuid,text),private.list_staff_schedule_requests(uuid) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.propose_staff_schedule_request(uuid,uuid,text,uuid,uuid,date,uuid,time,time,uuid,uuid,date,text),
  private.respond_staff_schedule_request(uuid,uuid,text),private.list_staff_schedule_requests(uuid) TO gymtrack_runtime;
COMMIT;
