BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.staff_memberships, private.credential_gates IN SHARE ROW EXCLUSIVE MODE;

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
      OR EXISTS (
        SELECT 1 FROM app.announcement_sites s
        WHERE s.organization_id = announcements.organization_id
          AND s.announcement_id = announcements.id
      )
    )
  );

ALTER POLICY announcement_sites_read ON app.announcement_sites
  TO gymtrack_runtime
  USING (
    (SELECT private.credential_gate_allows_business_access())
    AND (
      organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR site_id = ANY ((SELECT private.actor_manager_site_ids())::uuid[])
      OR (
        site_id = ANY ((SELECT private.actor_visible_assigned_site_ids())::uuid[])
        AND organization_id IS DISTINCT FROM NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id', true)), '')::uuid
      )
    )
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcement_sites.organization_id AND o.status = 'active'
    )
  );

CREATE OR REPLACE FUNCTION private.sync_announcement_realtime_channels()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_user_ids uuid[];
  v_topic text;
  v_can_send boolean;
BEGIN
  IF TG_TABLE_SCHEMA = 'app' AND TG_TABLE_NAME = 'organizations' THEN
    SELECT ARRAY(
      SELECT DISTINCT candidate.auth_user_id
      FROM (
        SELECT m.auth_user_id FROM app.staff_memberships m WHERE m.organization_id = NEW.id
        UNION
        SELECT g.auth_user_id FROM private.credential_gates g WHERE g.organization_id = NEW.id
      ) candidate
    ) INTO v_user_ids;
  ELSE
    v_user_ids := ARRAY[]::uuid[];
    IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.auth_user_id IS NOT NULL THEN
      v_user_ids := array_append(v_user_ids, NEW.auth_user_id);
    END IF;
    IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.auth_user_id IS NOT NULL
      AND (TG_OP = 'DELETE' OR OLD.auth_user_id IS DISTINCT FROM NEW.auth_user_id) THEN
      v_user_ids := array_append(v_user_ids, OLD.auth_user_id);
    END IF;
  END IF;

  IF v_user_ids IS NULL OR cardinality(v_user_ids) = 0 THEN
    RETURN NULL;
  END IF;

  v_can_send := pg_catalog.to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL;

  FOR v_topic IN
    DELETE FROM realtime_auth.announcement_channels c
    WHERE c.auth_user_id = ANY(v_user_ids)
      AND NOT EXISTS (
        SELECT 1
        FROM app.staff_memberships m
        JOIN app.organizations o ON o.id = m.organization_id
        WHERE m.organization_id = c.organization_id
          AND m.auth_user_id = c.auth_user_id
          AND m.revoked_at IS NULL
          AND o.status = 'active'
          AND NOT EXISTS (
            SELECT 1
            FROM private.credential_gates gate
            JOIN app.organizations gate_org ON gate_org.id = gate.organization_id
            WHERE gate.auth_user_id = m.auth_user_id
              AND (gate.state <> 'completed' OR gate_org.status = 'provisioning')
          )
      )
    RETURNING c.topic
  LOOP
    IF v_can_send THEN
      PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
    END IF;
  END LOOP;

  FOR v_topic IN
    INSERT INTO realtime_auth.announcement_channels (
      organization_id,
      auth_user_id,
      credential_generation,
      credential_invalid_before_epoch
    )
    SELECT DISTINCT
      m.organization_id,
      m.auth_user_id,
      CASE WHEN gate.auth_user_id IS NOT NULL THEN gate.generation ELSE NULL END,
      CASE WHEN gate.auth_user_id IS NOT NULL THEN pg_catalog.floor(EXTRACT(EPOCH FROM gate.invalid_before))::bigint ELSE NULL END
    FROM app.staff_memberships m
    JOIN app.organizations o ON o.id = m.organization_id
    LEFT JOIN private.credential_gates gate ON gate.auth_user_id = m.auth_user_id
    LEFT JOIN app.organizations gate_org ON gate_org.id = gate.organization_id
    WHERE m.auth_user_id = ANY(v_user_ids)
      AND m.revoked_at IS NULL
      AND o.status = 'active'
      AND (
        gate.auth_user_id IS NULL
        OR (gate.state = 'completed' AND gate_org.status <> 'provisioning')
      )
    ON CONFLICT (organization_id, auth_user_id) DO UPDATE
      SET credential_generation = EXCLUDED.credential_generation,
          credential_invalid_before_epoch = EXCLUDED.credential_invalid_before_epoch
      WHERE realtime_auth.announcement_channels.credential_generation IS DISTINCT FROM EXCLUDED.credential_generation
         OR realtime_auth.announcement_channels.credential_invalid_before_epoch IS DISTINCT FROM EXCLUDED.credential_invalid_before_epoch
    RETURNING topic
  LOOP
    IF v_can_send AND TG_TABLE_SCHEMA = 'app' AND TG_TABLE_NAME = 'staff_memberships' AND TG_OP = 'UPDATE' THEN
      PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
    ELSIF v_can_send AND TG_TABLE_SCHEMA = 'private' AND TG_TABLE_NAME = 'credential_gates' THEN
      PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
    END IF;
  END LOOP;

  IF v_can_send AND TG_TABLE_SCHEMA = 'app' AND TG_TABLE_NAME = 'staff_memberships' AND TG_OP = 'UPDATE' THEN
    IF OLD.role IS DISTINCT FROM NEW.role OR OLD.custom_role_id IS DISTINCT FROM NEW.custom_role_id THEN
      FOR v_topic IN
        SELECT c.topic
        FROM realtime_auth.announcement_channels c
        WHERE c.organization_id = NEW.organization_id
          AND c.auth_user_id = NEW.auth_user_id
      LOOP
        PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
      END LOOP;
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.sync_announcement_realtime_channels()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE OR REPLACE FUNCTION private.send_site_assignment_announcement_hint()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_membership_id uuid;
  v_organization_id uuid;
  v_topic text;
BEGIN
  IF pg_catalog.to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NULL THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE'
    AND OLD.revoked_at IS NOT DISTINCT FROM NEW.revoked_at
    AND OLD.site_id IS NOT DISTINCT FROM NEW.site_id
    AND OLD.staff_membership_id IS NOT DISTINCT FROM NEW.staff_membership_id THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'DELETE' THEN
    v_membership_id := OLD.staff_membership_id;
    v_organization_id := OLD.organization_id;
  ELSE
    v_membership_id := NEW.staff_membership_id;
    v_organization_id := NEW.organization_id;
  END IF;

  FOR v_topic IN
    SELECT DISTINCT c.topic
    FROM app.staff_memberships m
    JOIN realtime_auth.announcement_channels c
      ON c.organization_id = m.organization_id
     AND c.auth_user_id = m.auth_user_id
    WHERE m.organization_id = v_organization_id
      AND m.id = v_membership_id
      AND m.revoked_at IS NULL
      AND m.role IS DISTINCT FROM 'owner'
  LOOP
    PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
  END LOOP;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.send_site_assignment_announcement_hint()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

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
        OR EXISTS (
          SELECT 1
          FROM app.announcement_sites s
          JOIN app.site_assignments sa
            ON sa.organization_id = s.organization_id
           AND sa.site_id = s.site_id
          WHERE s.organization_id = NEW.organization_id
            AND s.announcement_id = NEW.id
            AND sa.staff_membership_id = m.id
            AND sa.revoked_at IS NULL
        )
      )
  LOOP
    PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
  END LOOP;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.send_announcement_hint()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE OR REPLACE FUNCTION private.send_announcement_site_hints()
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
    FROM inserted_sites s
    JOIN app.announcements a
      ON a.organization_id = s.organization_id
     AND a.id = s.announcement_id
    JOIN app.site_assignments sa
      ON sa.organization_id = s.organization_id
     AND sa.site_id = s.site_id
     AND sa.revoked_at IS NULL
    JOIN app.staff_memberships m
      ON m.organization_id = sa.organization_id
     AND m.id = sa.staff_membership_id
     AND m.revoked_at IS NULL
     AND m.role IS DISTINCT FROM 'owner'
    JOIN realtime_auth.announcement_channels c
      ON c.organization_id = m.organization_id
     AND c.auth_user_id = m.auth_user_id
    WHERE a.withdrawn_at IS NULL
  LOOP
    PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
  END LOOP;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.send_announcement_site_hints()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

INSERT INTO realtime_auth.announcement_channels (
  organization_id,
  auth_user_id,
  credential_generation,
  credential_invalid_before_epoch
)
SELECT DISTINCT
  m.organization_id,
  m.auth_user_id,
  CASE WHEN gate.auth_user_id IS NOT NULL THEN gate.generation ELSE NULL END,
  CASE WHEN gate.auth_user_id IS NOT NULL THEN pg_catalog.floor(EXTRACT(EPOCH FROM gate.invalid_before))::bigint ELSE NULL END
FROM app.staff_memberships m
JOIN app.organizations o ON o.id = m.organization_id
LEFT JOIN private.credential_gates gate ON gate.auth_user_id = m.auth_user_id
LEFT JOIN app.organizations gate_org ON gate_org.id = gate.organization_id
WHERE m.revoked_at IS NULL
  AND o.status = 'active'
  AND (
    gate.auth_user_id IS NULL
    OR (gate.state = 'completed' AND gate_org.status <> 'provisioning')
  )
ON CONFLICT (organization_id, auth_user_id) DO NOTHING;

COMMIT;
