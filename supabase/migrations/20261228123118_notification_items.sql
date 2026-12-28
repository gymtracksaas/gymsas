BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.staff_notifications (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  staff_membership_id uuid NOT NULL,
  site_id uuid,
  event_key text NOT NULL,
  message text NOT NULL,
  link text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  CONSTRAINT staff_notifications_pkey PRIMARY KEY (id),
  CONSTRAINT staff_notifications_event_key UNIQUE (staff_membership_id, event_key),
  CONSTRAINT staff_notifications_event_key_check CHECK (event_key ~ '^[a-z][a-z0-9_.:-]{2,199}$'),
  CONSTRAINT staff_notifications_message_check
    CHECK (message = btrim(message) AND char_length(message) BETWEEN 1 AND 200),
  CONSTRAINT staff_notifications_link_check
    CHECK (char_length(link) <= 300
      AND link ~ '^/dashboard(/[A-Za-z0-9_-]+)*(\?[A-Za-z0-9_=&.%-]+)?$'),
  CONSTRAINT staff_notifications_member_fkey FOREIGN KEY (organization_id, staff_membership_id)
    REFERENCES app.staff_memberships (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT staff_notifications_site_fkey FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites (organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX staff_notifications_member_created_idx
  ON app.staff_notifications (organization_id, staff_membership_id, created_at DESC, id DESC);
CREATE INDEX staff_notifications_member_unread_idx
  ON app.staff_notifications (organization_id, staff_membership_id)
  WHERE read_at IS NULL;

ALTER TABLE app.staff_notifications OWNER TO postgres;
ALTER TABLE app.staff_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.staff_notifications FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.staff_notifications
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (id, organization_id, staff_membership_id, site_id, message, link, created_at, read_at)
  ON app.staff_notifications TO gymtrack_runtime;
GRANT UPDATE (read_at) ON app.staff_notifications TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.staff_notifications
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY staff_notifications_own_read ON app.staff_notifications
  FOR SELECT TO gymtrack_runtime
  USING (
    staff_membership_id = ANY ((SELECT private.actor_staff_membership_ids())::uuid[])
    AND (
      site_id IS NULL
      OR organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR EXISTS (
        SELECT 1 FROM app.site_assignments assignment
        WHERE assignment.organization_id = staff_notifications.organization_id
          AND assignment.staff_membership_id = staff_notifications.staff_membership_id
          AND assignment.site_id = staff_notifications.site_id
          AND assignment.revoked_at IS NULL
      )
    )
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = staff_notifications.organization_id
        AND organization.status = 'active'
    )
  );

CREATE POLICY staff_notifications_own_mark_read ON app.staff_notifications
  FOR UPDATE TO gymtrack_runtime
  USING (staff_membership_id = ANY ((SELECT private.actor_staff_membership_ids())::uuid[]))
  WITH CHECK (
    staff_membership_id = ANY ((SELECT private.actor_staff_membership_ids())::uuid[])
    AND read_at IS NOT NULL
  );

CREATE FUNCTION private.add_staff_notification(
  p_organization_id uuid,
  p_staff_membership_ids uuid[],
  p_site_id uuid,
  p_event_key text,
  p_message text,
  p_link text
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  added uuid[];
  v_topic text;
BEGIN
  IF actor IS NULL
    OR NOT private.credential_gate_allows_business_access()
    OR NOT (
      private.actor_is_platform_admin()
      OR EXISTS (
        SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = p_organization_id
          AND m.auth_user_id = actor
          AND m.revoked_at IS NULL
      )
    )
  THEN
    RAISE EXCEPTION 'Notification refused' USING ERRCODE = '42501';
  END IF;

  WITH inserted AS (
    INSERT INTO app.staff_notifications (
      organization_id, staff_membership_id, site_id, event_key, message, link
    )
    SELECT m.organization_id, m.id, p_site_id, p_event_key, p_message, p_link
    FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id
      AND m.revoked_at IS NULL
      AND (
        CASE WHEN p_staff_membership_ids IS NULL THEN m.role = 'owner'
          ELSE m.id = ANY (p_staff_membership_ids) END
      )
      AND (
        p_site_id IS NULL
        OR m.role = 'owner'
        OR EXISTS (
          SELECT 1 FROM app.site_assignments a
          WHERE a.organization_id = m.organization_id
            AND a.staff_membership_id = m.id
            AND a.site_id = p_site_id
            AND a.revoked_at IS NULL
        )
      )
    ON CONFLICT ON CONSTRAINT staff_notifications_event_key DO NOTHING
    RETURNING staff_membership_id
  )
  SELECT COALESCE(array_agg(i.staff_membership_id), ARRAY[]::uuid[]) INTO added FROM inserted i;

  IF cardinality(added) > 0
    AND to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL
  THEN
    FOR v_topic IN
      SELECT DISTINCT c.topic
      FROM app.staff_memberships m
      JOIN realtime_auth.announcement_channels c
        ON c.organization_id = m.organization_id
       AND c.auth_user_id = m.auth_user_id
      WHERE m.organization_id = p_organization_id
        AND m.id = ANY (added)
    LOOP
      PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
    END LOOP;
  END IF;

  RETURN cardinality(added);
END
$$;

REVOKE ALL ON FUNCTION private.add_staff_notification(uuid, uuid[], uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.add_staff_notification(uuid, uuid[], uuid, text, text, text)
  TO gymtrack_runtime;

CREATE TABLE private.platform_notifications (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  auth_user_id uuid NOT NULL,
  event_key text NOT NULL,
  message text NOT NULL,
  link text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  CONSTRAINT platform_notifications_pkey PRIMARY KEY (id),
  CONSTRAINT platform_notifications_event_key UNIQUE (auth_user_id, event_key),
  CONSTRAINT platform_notifications_event_key_check CHECK (event_key ~ '^[a-z][a-z0-9_.:-]{2,199}$'),
  CONSTRAINT platform_notifications_message_check
    CHECK (message = btrim(message) AND char_length(message) BETWEEN 1 AND 200),
  CONSTRAINT platform_notifications_link_check
    CHECK (char_length(link) <= 300
      AND link ~ '^/admin(/[A-Za-z0-9_-]+)*(\?[A-Za-z0-9_=&.%-]+)?$'),
  CONSTRAINT platform_notifications_admin_fkey FOREIGN KEY (auth_user_id)
    REFERENCES private.platform_admins (auth_user_id) ON DELETE RESTRICT
);

CREATE INDEX platform_notifications_admin_created_idx
  ON private.platform_notifications (auth_user_id, created_at DESC, id DESC);
CREATE INDEX platform_notifications_admin_unread_idx
  ON private.platform_notifications (auth_user_id)
  WHERE read_at IS NULL;

ALTER TABLE private.platform_notifications OWNER TO postgres;
ALTER TABLE private.platform_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.platform_notifications FORCE ROW LEVEL SECURITY;

REVOKE ALL ON private.platform_notifications
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (id, auth_user_id, message, link, created_at, read_at)
  ON private.platform_notifications TO gymtrack_runtime;
GRANT UPDATE (read_at) ON private.platform_notifications TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON private.platform_notifications
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY platform_notifications_own_read ON private.platform_notifications
  FOR SELECT TO gymtrack_runtime
  USING (
    auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    AND (SELECT private.actor_is_platform_admin())
  );

CREATE POLICY platform_notifications_own_mark_read ON private.platform_notifications
  FOR UPDATE TO gymtrack_runtime
  USING (
    auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    AND (SELECT private.actor_is_platform_admin())
  )
  WITH CHECK (
    auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    AND (SELECT private.actor_is_platform_admin())
    AND read_at IS NOT NULL
  );

CREATE FUNCTION private.add_platform_notification(
  p_event_key text,
  p_message text,
  p_link text
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  added integer;
BEGIN
  IF NULLIF(current_setting('gymtrack.auth_user_id', true), '') IS NULL
    OR NOT private.credential_gate_allows_business_access()
  THEN
    RAISE EXCEPTION 'Notification refused' USING ERRCODE = '42501';
  END IF;

  INSERT INTO private.platform_notifications (auth_user_id, event_key, message, link)
  SELECT admin.auth_user_id, p_event_key, p_message, p_link
  FROM private.platform_admins admin
  WHERE admin.revoked_at IS NULL
  ON CONFLICT ON CONSTRAINT platform_notifications_event_key DO NOTHING;
  GET DIAGNOSTICS added = ROW_COUNT;
  RETURN added;
END
$$;

REVOKE ALL ON FUNCTION private.add_platform_notification(text, text, text)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.add_platform_notification(text, text, text) TO gymtrack_runtime;

COMMIT;
