BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE OR REPLACE FUNCTION private.set_schedule_enabled(p_org uuid,p_enabled boolean) RETURNS boolean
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
  RETURN 'saved';
END
$$;
REVOKE ALL ON FUNCTION private.create_staff_schedule_shift(uuid,uuid,uuid,uuid,date,time,time,boolean) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.create_staff_schedule_shift(uuid,uuid,uuid,uuid,date,time,time,boolean) TO gymtrack_runtime;
CREATE OR REPLACE FUNCTION private.change_staff_schedule_shift(p_org uuid,p_site uuid,p_series uuid,p_day date,p_start time,p_end time,p_future boolean,p_remove boolean) RETURNS text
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
  INSERT INTO private.audit_events(actor_auth_user_id,event_type,organization_id,resource_type,resource_id,metadata,history_category,site_id)
  VALUES(NULLIF(current_setting('gymtrack.auth_user_id',true),'')::uuid,'staff.schedule_changed',p_org,'staff_membership',segment.staff_membership_id,jsonb_build_object('day',p_day,'future',p_future,'removed',p_remove),'staff',p_site);
  RETURN 'saved';
END
$$;
REVOKE ALL ON FUNCTION private.change_staff_schedule_shift(uuid,uuid,uuid,date,time,time,boolean,boolean) FROM PUBLIC,anon,authenticated,service_role,gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.change_staff_schedule_shift(uuid,uuid,uuid,date,time,time,boolean,boolean) TO gymtrack_runtime;

COMMIT;
