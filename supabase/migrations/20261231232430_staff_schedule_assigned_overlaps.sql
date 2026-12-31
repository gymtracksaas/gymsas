BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE OR REPLACE FUNCTION private.read_staff_schedule_week(p_org uuid,p_site uuid,p_monday date) RETURNS jsonb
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
    WHERE s.organization_id=p_org AND day.d::date>=s.first_day AND (s.last_day IS NULL OR day.d::date<=s.last_day)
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
COMMIT;
