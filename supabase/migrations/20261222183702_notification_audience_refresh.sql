BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION private.send_announcement_hint()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE v_topic text;
BEGIN
  IF pg_catalog.to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' AND (NEW.targeted OR NEW.targeted_roles) THEN RETURN NULL; END IF;
  IF TG_OP = 'UPDATE' AND NOT (OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL) THEN RETURN NULL; END IF;
  FOR v_topic IN
    SELECT c.topic FROM realtime_auth.announcement_channels c
    JOIN app.staff_memberships m ON m.organization_id = c.organization_id AND m.auth_user_id = c.auth_user_id
    WHERE c.organization_id = NEW.organization_id AND m.revoked_at IS NULL
      AND (NOT NEW.targeted_roles OR EXISTS (
        SELECT 1 FROM app.announcement_roles r
        WHERE r.organization_id = NEW.organization_id AND r.announcement_id = NEW.id
          AND (r.role = m.role OR r.custom_role_id = m.custom_role_id)
      ))
      AND (NOT NEW.targeted OR (m.role = 'owner' AND m.id <> NEW.created_by)
        OR (m.role IS DISTINCT FROM 'owner' AND EXISTS (
          SELECT 1 FROM app.announcement_sites s
          JOIN app.site_assignments sa ON sa.organization_id = s.organization_id AND sa.site_id = s.site_id
          WHERE s.organization_id = NEW.organization_id AND s.announcement_id = NEW.id
            AND sa.staff_membership_id = m.id AND sa.revoked_at IS NULL
        )))
  LOOP PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true); END LOOP;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.send_announcement_hint() FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

COMMIT;
