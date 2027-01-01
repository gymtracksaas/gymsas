BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.organization_schedule_settings (
  organization_id uuid PRIMARY KEY REFERENCES app.organizations(id) ON DELETE CASCADE,
  enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE app.staff_schedule_shifts (
  id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  staff_membership_id uuid NOT NULL,
  series_id uuid NOT NULL,
  first_day date NOT NULL,
  last_day date,
  start_time time without time zone NOT NULL,
  end_time time without time zone NOT NULL,
  staff_name text NOT NULL,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, site_id) REFERENCES app.sites(organization_id,id) ON DELETE RESTRICT,
  FOREIGN KEY (organization_id, staff_membership_id) REFERENCES app.staff_memberships(organization_id,id) ON DELETE RESTRICT,
  CHECK (last_day IS NULL OR last_day >= first_day),
  CHECK (start_time <> end_time AND start_time < '24:00'::time AND end_time < '24:00'::time),
  CHECK (char_length(staff_name) BETWEEN 1 AND 201)
);
CREATE INDEX staff_schedule_current_idx ON app.staff_schedule_shifts(organization_id,last_day,first_day);
CREATE INDEX staff_schedule_staff_week_idx ON app.staff_schedule_shifts(organization_id,staff_membership_id,first_day,last_day);
CREATE UNIQUE INDEX staff_schedule_unique_segment_idx ON app.staff_schedule_shifts(organization_id,series_id,first_day);
CREATE TABLE app.staff_schedule_exceptions (
  organization_id uuid NOT NULL,
  series_id uuid NOT NULL,
  day date NOT NULL,
  start_time time without time zone,
  end_time time without time zone,
  cancelled boolean NOT NULL DEFAULT false,
  PRIMARY KEY(organization_id,series_id,day),
  CHECK ((cancelled AND start_time IS NULL AND end_time IS NULL) OR
    (NOT cancelled AND start_time IS NOT NULL AND end_time IS NOT NULL AND start_time <> end_time
      AND start_time < '24:00'::time AND end_time < '24:00'::time))
);
CREATE INDEX staff_schedule_exception_day_idx ON app.staff_schedule_exceptions(organization_id,day);

ALTER TABLE app.organization_setup_checklists ADD COLUMN skipped_schedule boolean NOT NULL DEFAULT false;
GRANT SELECT (skipped_schedule), INSERT (skipped_schedule), UPDATE (skipped_schedule) ON app.organization_setup_checklists TO gymtrack_runtime;

ALTER TABLE app.organization_schedule_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.organization_schedule_settings FORCE ROW LEVEL SECURITY;
ALTER TABLE app.staff_schedule_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.staff_schedule_shifts FORCE ROW LEVEL SECURITY;
ALTER TABLE app.staff_schedule_exceptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.staff_schedule_exceptions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.organization_schedule_settings,app.staff_schedule_shifts,app.staff_schedule_exceptions FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT SELECT ON app.organization_schedule_settings,app.staff_schedule_shifts,app.staff_schedule_exceptions TO gymtrack_runtime;
CREATE POLICY schedule_settings_gate ON app.organization_schedule_settings AS RESTRICTIVE FOR ALL TO gymtrack_runtime USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY schedule_settings_read ON app.organization_schedule_settings FOR SELECT TO gymtrack_runtime USING (organization_id = ANY ((SELECT private.actor_member_organization_ids())::uuid[]));
CREATE POLICY schedule_shifts_gate ON app.staff_schedule_shifts AS RESTRICTIVE FOR ALL TO gymtrack_runtime USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY schedule_shifts_read ON app.staff_schedule_shifts FOR SELECT TO gymtrack_runtime USING (
  organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
  OR site_id = ANY ((SELECT private.actor_manager_site_ids())::uuid[])
  OR site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['schedule.read']::text[]))::uuid[])
);
CREATE POLICY schedule_exceptions_gate ON app.staff_schedule_exceptions AS RESTRICTIVE FOR ALL TO gymtrack_runtime USING ((SELECT private.credential_gate_allows_business_access())) WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY schedule_exceptions_read ON app.staff_schedule_exceptions FOR SELECT TO gymtrack_runtime USING (
  EXISTS (SELECT 1 FROM app.staff_schedule_shifts s WHERE s.organization_id=staff_schedule_exceptions.organization_id AND s.series_id=staff_schedule_exceptions.series_id)
);

ALTER TABLE app.staff_role_permissions DROP CONSTRAINT staff_role_permissions_key_check;
ALTER TABLE app.staff_role_permissions ADD CONSTRAINT staff_role_permissions_key_check CHECK (permission_key IN (
  'members.read','members.create','members.update','members.move','members.archive',
  'plans.read','memberships.read','memberships.create','memberships.update',
  'periods.read','periods.generate','payments.read','payments.collect','payments.price.change','payments.summary.read',
  'closures.manage','receipts.find','schedule.read','schedule.edit'
));

CREATE FUNCTION private.set_schedule_enabled(p_org uuid,p_enabled boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF((SELECT current_setting('gymtrack.auth_user_id',true)),'')::uuid;
BEGIN
  IF actor IS NULL OR p_enabled IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  IF NOT EXISTS (SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id=m.organization_id WHERE m.organization_id=p_org AND m.auth_user_id=actor AND m.revoked_at IS NULL AND m.role='owner' AND o.status='active') THEN RETURN false; END IF;
  IF COALESCE((SELECT enabled FROM app.organization_schedule_settings WHERE organization_id=p_org),false) IS DISTINCT FROM p_enabled THEN
    INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category)
    VALUES(actor,'settings.schedule_updated',p_org,'organization',p_org,jsonb_build_object('enabled',p_enabled),'settings');
  END IF;
  INSERT INTO app.organization_schedule_settings(organization_id,enabled) VALUES(p_org,p_enabled)
  ON CONFLICT(organization_id) DO UPDATE SET enabled=excluded.enabled;
  RETURN true;
END
$$;
REVOKE ALL ON FUNCTION private.set_schedule_enabled(uuid,boolean) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.set_schedule_enabled(uuid,boolean) TO gymtrack_runtime;

CREATE FUNCTION private.create_staff_schedule_shift(p_org uuid,p_site uuid,p_staff uuid,p_id uuid,p_day date,p_start time,p_end time,p_weekly boolean) RETURNS text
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
  RETURN 'saved';
END
$$;
REVOKE ALL ON FUNCTION private.create_staff_schedule_shift(uuid,uuid,uuid,uuid,date,time,time,boolean) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.create_staff_schedule_shift(uuid,uuid,uuid,uuid,date,time,time,boolean) TO gymtrack_runtime;
CREATE FUNCTION private.read_staff_schedule_week(p_org uuid,p_site uuid,p_monday date) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE actor uuid:=NULLIF((SELECT current_setting('gymtrack.auth_user_id',true)),'')::uuid;
  staff app.staff_memberships%ROWTYPE;
  site_name text;
  enabled boolean;
  result jsonb;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN RETURN NULL; END IF;
  SELECT * INTO staff FROM app.staff_memberships WHERE organization_id=p_org AND auth_user_id=actor AND revoked_at IS NULL;
  IF NOT FOUND OR (staff.role IS NULL AND NOT EXISTS (SELECT 1 FROM app.staff_role_permissions WHERE staff_role_id=staff.custom_role_id AND permission_key='schedule.read'))
    OR (staff.role IS DISTINCT FROM 'owner' AND NOT EXISTS (SELECT 1 FROM app.site_assignments WHERE organization_id=p_org AND staff_membership_id=staff.id AND site_id=p_site AND revoked_at IS NULL)) THEN RETURN NULL; END IF;
  SELECT name INTO site_name FROM app.sites WHERE organization_id=p_org AND id=p_site;
  IF site_name IS NULL OR p_monday IS NULL OR extract(isodow FROM p_monday)<>1 THEN RETURN NULL; END IF;
  SELECT COALESCE((SELECT s.enabled FROM app.organization_schedule_settings s WHERE organization_id=p_org),false) INTO enabled;
  IF NOT enabled THEN RETURN jsonb_build_object('enabled',false,'siteName',site_name,'staff','[]'::jsonb,'shifts','[]'::jsonb); END IF;
  WITH occurrences AS MATERIALIZED (
    SELECT s.id,s.series_id,s.site_id,s.staff_membership_id,s.staff_name,s.first_day,s.last_day,
      day.d::date AS day,COALESCE(e.start_time,s.start_time) AS starts,COALESCE(e.end_time,s.end_time) AS ends,
      COALESCE(e.cancelled,false) AS cancelled,
      site.name AS site_name,site.timezone,sm.revoked_at IS NOT NULL OR (sm.role IS DISTINCT FROM 'owner' AND NOT EXISTS (
        SELECT 1 FROM app.site_assignments a WHERE a.organization_id=p_org AND a.site_id=s.site_id AND a.staff_membership_id=s.staff_membership_id AND a.revoked_at IS NULL
      )) AS needs_replacement
    FROM app.staff_schedule_shifts s JOIN app.sites site ON site.organization_id=s.organization_id AND site.id=s.site_id
    JOIN app.staff_memberships sm ON sm.organization_id=s.organization_id AND sm.id=s.staff_membership_id
    CROSS JOIN generate_series((p_monday-1)::timestamp,(p_monday+7)::timestamp,'1 day') day(d)
    LEFT JOIN app.staff_schedule_exceptions e ON e.organization_id=s.organization_id AND e.series_id=s.series_id AND e.day=day.d::date
    WHERE s.organization_id=p_org AND s.first_day<=p_monday+7 AND (s.last_day IS NULL OR s.last_day>=p_monday-1) AND day.d::date>=s.first_day AND (s.last_day IS NULL OR day.d::date<=s.last_day)
      AND (day.d::date-s.first_day)%7=0
      AND (staff.role='owner' OR EXISTS (SELECT 1 FROM app.site_assignments readable WHERE readable.organization_id=p_org AND readable.staff_membership_id=staff.id AND readable.site_id=s.site_id AND readable.revoked_at IS NULL))
  ), timed AS MATERIALIZED (
    SELECT o.*, (o.day+o.starts) AT TIME ZONE o.timezone AS starts_at,
      (o.day+o.ends+CASE WHEN o.ends<o.starts THEN interval '1 day' ELSE interval '0 day' END) AT TIME ZONE o.timezone AS ends_at
    FROM occurrences o WHERE NOT cancelled
  )
  SELECT jsonb_build_object('enabled',true,'siteName',site_name,
    'staff',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',m.id,'name',COALESCE(NULLIF(btrim(m.display_name),''),'Personnel')) ORDER BY m.display_name,m.id)
      FROM app.staff_memberships m WHERE m.organization_id=p_org AND m.revoked_at IS NULL
      AND (m.role='owner' OR EXISTS (SELECT 1 FROM app.site_assignments a WHERE a.organization_id=p_org AND a.staff_membership_id=m.id AND a.site_id=p_site AND a.revoked_at IS NULL))), '[]'::jsonb),
    'shifts',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',o.id,'seriesId',o.series_id,'staffId',o.staff_membership_id,'staffName',o.staff_name,'day',o.day::text,
      'start',to_char(o.starts::interval,'HH24:MI'),'end',to_char(o.ends::interval,'HH24:MI'),'weekly',o.last_day IS NULL OR o.last_day>o.first_day,
      'needsReplacement',o.needs_replacement AND o.day>=(statement_timestamp() AT TIME ZONE o.timezone)::date,
      'overlaps',COALESCE((SELECT jsonb_agg(jsonb_build_object('day',other.day::text,'siteName',other.site_name,'start',to_char(other.starts::interval,'HH24:MI'),'end',to_char(other.ends::interval,'HH24:MI')))
        FROM timed other WHERE other.staff_membership_id=o.staff_membership_id AND (other.id,other.day)<>(o.id,o.day) AND other.starts_at<o.ends_at AND other.ends_at>o.starts_at),'[]'::jsonb))
      ORDER BY o.day,o.starts,o.staff_name,o.id) FROM timed o WHERE o.site_id=p_site AND o.day BETWEEN p_monday AND p_monday+6),'[]'::jsonb)) INTO result;
  RETURN result;
END
$$;
REVOKE ALL ON FUNCTION private.read_staff_schedule_week(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.read_staff_schedule_week(uuid,uuid,date) TO gymtrack_runtime;

CREATE FUNCTION private.may_edit_staff_schedule(p_org uuid,p_site uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
SELECT private.credential_gate_allows_business_access() AND EXISTS (
  SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id=m.organization_id
  JOIN app.organization_schedule_settings setting ON setting.organization_id=o.id AND setting.enabled
  JOIN app.sites site ON site.organization_id=o.id AND site.id=p_site
  WHERE m.organization_id=p_org AND m.auth_user_id=NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid
    AND m.revoked_at IS NULL AND o.status='active'
    AND (m.role='owner' OR (m.custom_role_id IS NOT NULL
      AND (SELECT count(*) FROM app.staff_role_permissions p WHERE p.staff_role_id=m.custom_role_id AND p.permission_key IN ('schedule.read','schedule.edit'))=2
      AND EXISTS (SELECT 1 FROM app.site_assignments a WHERE a.organization_id=p_org AND a.staff_membership_id=m.id AND a.site_id=p_site AND a.revoked_at IS NULL)))
);
$$;
REVOKE ALL ON FUNCTION private.may_edit_staff_schedule(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;

CREATE FUNCTION private.change_staff_schedule_shift(p_org uuid,p_site uuid,p_series uuid,p_day date,p_start time,p_end time,p_future boolean,p_remove boolean) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE segment app.staff_schedule_shifts%ROWTYPE;
  series_end date;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  IF NOT private.may_edit_staff_schedule(p_org,p_site) THEN RETURN 'denied'; END IF;
  IF p_day IS NULL OR p_future IS NULL OR p_remove IS NULL OR
     (NOT p_remove AND (p_start IS NULL OR p_end IS NULL OR p_start=p_end OR p_start>='24:00'::time OR p_end>='24:00'::time)) THEN RETURN 'invalid'; END IF;
  SELECT * INTO segment FROM app.staff_schedule_shifts WHERE organization_id=p_org AND site_id=p_site AND series_id=p_series
    AND p_day>=first_day AND (last_day IS NULL OR p_day<=last_day) AND (p_day-first_day)%7=0;
  IF NOT FOUND OR EXISTS (SELECT 1 FROM app.staff_schedule_exceptions WHERE organization_id=p_org AND series_id=p_series AND day=p_day AND cancelled) THEN RETURN 'conflict'; END IF;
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
  VALUES(NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid,'staff.schedule_changed',p_org,'staff_membership',segment.staff_membership_id,jsonb_build_object('day',p_day,'future',p_future,'removed',p_remove),'staff',p_site);
  RETURN 'saved';
END
$$;
REVOKE ALL ON FUNCTION private.change_staff_schedule_shift(uuid,uuid,uuid,date,time,time,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.change_staff_schedule_shift(uuid,uuid,uuid,date,time,time,boolean,boolean) TO gymtrack_runtime;

CREATE FUNCTION private.copy_staff_schedule_week(p_org uuid,p_site uuid,p_monday date) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE source jsonb; target jsonb; item jsonb; id uuid; copied integer:=0; status text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  IF NOT private.may_edit_staff_schedule(p_org,p_site) OR p_monday IS NULL OR extract(isodow FROM p_monday)<>1 THEN RETURN -1; END IF;
  source:=private.read_staff_schedule_week(p_org,p_site,p_monday-7);
  target:=private.read_staff_schedule_week(p_org,p_site,p_monday);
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
  RETURN copied;
END
$$;
REVOKE ALL ON FUNCTION private.copy_staff_schedule_week(uuid,uuid,date) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.copy_staff_schedule_week(uuid,uuid,date) TO gymtrack_runtime;
COMMIT;
