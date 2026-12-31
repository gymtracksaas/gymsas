BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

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
DECLARE recurring boolean;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_org::text,230026));
  IF NOT private.may_edit_staff_schedule(p_org,p_site) THEN RETURN 'denied'; END IF;
  IF p_day IS NULL OR p_future IS NULL OR p_remove IS NULL OR
     (NOT p_remove AND (p_start IS NULL OR p_end IS NULL OR p_start=p_end OR p_start>='24:00'::time OR p_end>='24:00'::time)) THEN RETURN 'invalid'; END IF;
  SELECT * INTO segment FROM app.staff_schedule_shifts WHERE organization_id=p_org AND site_id=p_site AND series_id=p_series
    AND p_day>=first_day AND (last_day IS NULL OR p_day<=last_day) AND (p_day-first_day)%7=0;
  IF NOT FOUND THEN RETURN 'conflict'; END IF;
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
      INSERT INTO app.staff_schedule_shifts(id,organization_id,site_id,staff_membership_id,series_id,first_day,last_day,start_time,end_time,staff_name)
      VALUES(gen_random_uuid(),p_org,p_site,segment.staff_membership_id,p_series,p_day,
        CASE WHEN recurring THEN NULL ELSE p_day END,
        p_start,p_end,segment.staff_name);
      DELETE FROM app.staff_schedule_exceptions WHERE organization_id=p_org AND series_id=p_series AND day=p_day;
    ELSE
      DELETE FROM app.staff_schedule_exceptions WHERE organization_id=p_org AND series_id=p_series AND day>=p_day;
    END IF;
  END IF;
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
