BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.announcements
  ADD COLUMN audience_kind text CHECK (audience_kind IN ('roles', 'people')),
  ADD CONSTRAINT announcements_audience_kind_targeted_check CHECK (audience_kind IS NULL OR targeted),
  ADD CONSTRAINT announcements_org_id_published_audience_key UNIQUE (organization_id, id, published_at, audience_kind);

GRANT SELECT (audience_kind), INSERT (audience_kind) ON app.announcements TO gymtrack_runtime;

CREATE TABLE app.announcement_roles (
  organization_id uuid NOT NULL,
  announcement_id uuid NOT NULL,
  role_id uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  audience_kind text NOT NULL DEFAULT 'roles' CHECK (audience_kind = 'roles'),
  PRIMARY KEY (organization_id, announcement_id, role_id),
  CONSTRAINT announcement_roles_announcement_fkey
    FOREIGN KEY (organization_id, announcement_id, published_at, audience_kind)
    REFERENCES app.announcements (organization_id, id, published_at, audience_kind),
  CONSTRAINT announcement_roles_role_fkey
    FOREIGN KEY (organization_id, role_id) REFERENCES app.staff_roles (organization_id, id)
);

CREATE TABLE app.announcement_people (
  organization_id uuid NOT NULL,
  announcement_id uuid NOT NULL,
  staff_membership_id uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  audience_kind text NOT NULL DEFAULT 'people' CHECK (audience_kind = 'people'),
  PRIMARY KEY (organization_id, announcement_id, staff_membership_id),
  CONSTRAINT announcement_people_announcement_fkey
    FOREIGN KEY (organization_id, announcement_id, published_at, audience_kind)
    REFERENCES app.announcements (organization_id, id, published_at, audience_kind),
  CONSTRAINT announcement_people_member_fkey
    FOREIGN KEY (organization_id, staff_membership_id) REFERENCES app.staff_memberships (organization_id, id)
);

CREATE INDEX announcement_roles_org_role_idx
  ON app.announcement_roles (organization_id, role_id, announcement_id);

CREATE INDEX announcement_people_org_member_idx
  ON app.announcement_people (organization_id, staff_membership_id, announcement_id);

ALTER TABLE app.announcement_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.announcement_roles FORCE ROW LEVEL SECURITY;
ALTER TABLE app.announcement_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.announcement_people FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.announcement_roles, app.announcement_people
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (organization_id, announcement_id, role_id), INSERT (organization_id, announcement_id, role_id)
  ON app.announcement_roles TO gymtrack_runtime;
GRANT SELECT (organization_id, announcement_id, staff_membership_id), INSERT (organization_id, announcement_id, staff_membership_id)
  ON app.announcement_people TO gymtrack_runtime;

CREATE FUNCTION private.actor_custom_role_ids() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN ARRAY(
    SELECT m.custom_role_id FROM app.staff_memberships m
    WHERE m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND m.revoked_at IS NULL
      AND m.custom_role_id IS NOT NULL
  );
END
$$;

CREATE FUNCTION private.actor_staff_membership_ids() RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  RETURN ARRAY(
    SELECT m.id FROM app.staff_memberships m
    WHERE m.auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
      AND m.revoked_at IS NULL
  );
END
$$;

REVOKE ALL ON FUNCTION private.actor_custom_role_ids(), private.actor_staff_membership_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.actor_custom_role_ids(), private.actor_staff_membership_ids() TO gymtrack_runtime;

CREATE POLICY announcement_roles_read ON app.announcement_roles
  FOR SELECT TO gymtrack_runtime
  USING (
    (SELECT private.credential_gate_allows_business_access())
    AND (
      organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR role_id = ANY ((SELECT private.actor_custom_role_ids())::uuid[])
    )
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcement_roles.organization_id AND o.status = 'active'
    )
  );

CREATE POLICY announcement_roles_publish ON app.announcement_roles
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    (SELECT private.credential_gate_allows_business_access())
    AND organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcement_roles.organization_id AND o.status = 'active'
    )
  );

CREATE POLICY announcement_people_read ON app.announcement_people
  FOR SELECT TO gymtrack_runtime
  USING (
    (SELECT private.credential_gate_allows_business_access())
    AND (
      organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR staff_membership_id = ANY ((SELECT private.actor_staff_membership_ids())::uuid[])
    )
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcement_people.organization_id AND o.status = 'active'
    )
  );

CREATE POLICY announcement_people_publish ON app.announcement_people
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    (SELECT private.credential_gate_allows_business_access())
    AND organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcement_people.organization_id AND o.status = 'active'
    )
  );

ALTER POLICY announcements_staff_read ON app.announcements
  TO gymtrack_runtime
  USING (
    withdrawn_at IS NULL
    AND published_at <= now()
    AND (expires_at IS NULL OR expires_at > now())
    AND (SELECT private.credential_gate_allows_business_access())
    AND organization_id = ANY ((SELECT private.actor_member_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcements.organization_id AND o.status = 'active'
    )
    AND (
      NOT targeted
      OR (audience_kind IS NULL AND EXISTS (
        SELECT 1 FROM app.announcement_sites s
        WHERE s.organization_id = announcements.organization_id
          AND s.announcement_id = announcements.id
      ))
      OR (audience_kind = 'roles' AND EXISTS (
        SELECT 1 FROM app.announcement_roles r
        WHERE r.organization_id = announcements.organization_id
          AND r.announcement_id = announcements.id
      ))
      OR (audience_kind = 'people' AND EXISTS (
        SELECT 1 FROM app.announcement_people p
        WHERE p.organization_id = announcements.organization_id
          AND p.announcement_id = announcements.id
      ))
    )
  );

CREATE OR REPLACE FUNCTION private.send_announcement_hint()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_topic text;
BEGIN
  IF pg_catalog.to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' AND NOT (OLD.withdrawn_at IS NULL AND NEW.withdrawn_at IS NOT NULL) THEN
    RETURN NULL;
  END IF;

  IF NOT NEW.targeted THEN
    FOR v_topic IN
      SELECT c.topic
      FROM realtime_auth.announcement_channels c
      WHERE c.organization_id = NEW.organization_id
    LOOP
      PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
    END LOOP;
    RETURN NULL;
  END IF;

  IF TG_OP = 'INSERT' THEN
    FOR v_topic IN
      SELECT DISTINCT c.topic
      FROM realtime_auth.announcement_channels c
      JOIN app.staff_memberships m
        ON m.organization_id = c.organization_id
       AND m.auth_user_id = c.auth_user_id
      WHERE c.organization_id = NEW.organization_id
        AND m.revoked_at IS NULL
        AND m.custom_role_id IS NULL
        AND m.role = 'owner'
    LOOP
      PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
    END LOOP;
    RETURN NULL;
  END IF;

  FOR v_topic IN
    SELECT DISTINCT c.topic
    FROM realtime_auth.announcement_channels c
    JOIN app.staff_memberships m
      ON m.organization_id = c.organization_id
     AND m.auth_user_id = c.auth_user_id
    WHERE c.organization_id = NEW.organization_id
      AND m.revoked_at IS NULL
      AND (
        m.role = 'owner'
        OR (NEW.audience_kind IS NULL AND EXISTS (
          SELECT 1
          FROM app.announcement_sites s
          JOIN app.site_assignments sa
            ON sa.organization_id = s.organization_id
           AND sa.site_id = s.site_id
          WHERE s.organization_id = NEW.organization_id
            AND s.announcement_id = NEW.id
            AND sa.staff_membership_id = m.id
            AND sa.revoked_at IS NULL
        ))
        OR (NEW.audience_kind = 'roles' AND EXISTS (
          SELECT 1
          FROM app.announcement_roles r
          WHERE r.organization_id = NEW.organization_id
            AND r.announcement_id = NEW.id
            AND r.role_id = m.custom_role_id
        ))
        OR (NEW.audience_kind = 'people' AND EXISTS (
          SELECT 1
          FROM app.announcement_people p
          WHERE p.organization_id = NEW.organization_id
            AND p.announcement_id = NEW.id
            AND p.staff_membership_id = m.id
        ))
      )
  LOOP
    PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
  END LOOP;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.send_announcement_hint()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.send_announcement_target_hints()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_topic text;
BEGIN
  IF pg_catalog.to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    RETURN NULL;
  END IF;

  FOR v_topic IN
    SELECT DISTINCT c.topic
    FROM (SELECT DISTINCT i.organization_id, i.announcement_id FROM inserted_targets i) t
    JOIN app.announcements a
      ON a.organization_id = t.organization_id
     AND a.id = t.announcement_id
     AND a.withdrawn_at IS NULL
    JOIN app.staff_memberships m
      ON m.organization_id = t.organization_id
     AND m.revoked_at IS NULL
     AND m.role IS DISTINCT FROM 'owner'
    JOIN realtime_auth.announcement_channels c
      ON c.organization_id = m.organization_id
     AND c.auth_user_id = m.auth_user_id
    WHERE EXISTS (
        SELECT 1
        FROM app.announcement_roles r
        WHERE r.organization_id = t.organization_id
          AND r.announcement_id = t.announcement_id
          AND r.role_id = m.custom_role_id
      )
      OR EXISTS (
        SELECT 1
        FROM app.announcement_people p
        WHERE p.organization_id = t.organization_id
          AND p.announcement_id = t.announcement_id
          AND p.staff_membership_id = m.id
      )
  LOOP
    PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
  END LOOP;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.send_announcement_target_hints()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER announcement_roles_realtime_hint
AFTER INSERT ON app.announcement_roles
REFERENCING NEW TABLE AS inserted_targets
FOR EACH STATEMENT
EXECUTE FUNCTION private.send_announcement_target_hints();

CREATE TRIGGER announcement_people_realtime_hint
AFTER INSERT ON app.announcement_people
REFERENCING NEW TABLE AS inserted_targets
FOR EACH STATEMENT
EXECUTE FUNCTION private.send_announcement_target_hints();

COMMIT;
