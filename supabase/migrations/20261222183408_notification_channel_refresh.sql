BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION private.sync_announcement_realtime_channels()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  v_user_ids uuid[];
  v_topic text;
  v_can_send boolean;
BEGIN
  IF TG_TABLE_SCHEMA = 'app' AND TG_TABLE_NAME = 'organizations' THEN
    SELECT ARRAY(SELECT DISTINCT candidate.auth_user_id FROM (
      SELECT m.auth_user_id FROM app.staff_memberships m WHERE m.organization_id = NEW.id
      UNION SELECT g.auth_user_id FROM private.credential_gates g WHERE g.organization_id = NEW.id
    ) candidate) INTO v_user_ids;
  ELSE
    v_user_ids := ARRAY[]::uuid[];
    IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.auth_user_id IS NOT NULL THEN v_user_ids := array_append(v_user_ids, NEW.auth_user_id); END IF;
    IF TG_OP IN ('UPDATE', 'DELETE') AND OLD.auth_user_id IS NOT NULL
      AND (TG_OP = 'DELETE' OR OLD.auth_user_id IS DISTINCT FROM NEW.auth_user_id) THEN v_user_ids := array_append(v_user_ids, OLD.auth_user_id); END IF;
  END IF;
  IF v_user_ids IS NULL OR cardinality(v_user_ids) = 0 THEN RETURN NULL; END IF;
  v_can_send := pg_catalog.to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL;

  FOR v_topic IN
    DELETE FROM realtime_auth.announcement_channels c
    WHERE c.auth_user_id = ANY(v_user_ids) AND NOT EXISTS (
      SELECT 1 FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
      WHERE m.organization_id = c.organization_id AND m.auth_user_id = c.auth_user_id
        AND m.revoked_at IS NULL AND o.status = 'active'
        AND NOT EXISTS (SELECT 1 FROM private.credential_gates gate JOIN app.organizations gate_org ON gate_org.id = gate.organization_id
          WHERE gate.auth_user_id = m.auth_user_id AND (gate.state <> 'completed' OR gate_org.status = 'provisioning'))
    ) RETURNING c.topic
  LOOP
    IF v_can_send THEN PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true); END IF;
  END LOOP;

  FOR v_topic IN
    INSERT INTO realtime_auth.announcement_channels (organization_id, auth_user_id, credential_generation, credential_invalid_before_epoch)
    SELECT DISTINCT m.organization_id, m.auth_user_id,
      CASE WHEN gate.auth_user_id IS NOT NULL THEN gate.generation ELSE NULL END,
      CASE WHEN gate.auth_user_id IS NOT NULL THEN pg_catalog.floor(EXTRACT(EPOCH FROM gate.invalid_before))::bigint ELSE NULL END
    FROM app.staff_memberships m JOIN app.organizations o ON o.id = m.organization_id
    LEFT JOIN private.credential_gates gate ON gate.auth_user_id = m.auth_user_id
    LEFT JOIN app.organizations gate_org ON gate_org.id = gate.organization_id
    WHERE m.auth_user_id = ANY(v_user_ids) AND m.revoked_at IS NULL AND o.status = 'active'
      AND (gate.auth_user_id IS NULL OR (gate.state = 'completed' AND gate_org.status <> 'provisioning'))
    ON CONFLICT (organization_id, auth_user_id) DO UPDATE
      SET credential_generation = EXCLUDED.credential_generation,
          credential_invalid_before_epoch = EXCLUDED.credential_invalid_before_epoch
      WHERE realtime_auth.announcement_channels.credential_generation IS DISTINCT FROM EXCLUDED.credential_generation
         OR realtime_auth.announcement_channels.credential_invalid_before_epoch IS DISTINCT FROM EXCLUDED.credential_invalid_before_epoch
    RETURNING topic
  LOOP
    IF v_can_send THEN PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true); END IF;
  END LOOP;
  IF v_can_send AND TG_TABLE_SCHEMA = 'app' AND TG_TABLE_NAME = 'staff_memberships'
    AND TG_OP = 'UPDATE' THEN
    IF OLD.role IS DISTINCT FROM NEW.role OR OLD.custom_role_id IS DISTINCT FROM NEW.custom_role_id THEN
      FOR v_topic IN
        SELECT c.topic FROM realtime_auth.announcement_channels c
        WHERE c.organization_id = NEW.organization_id AND c.auth_user_id = NEW.auth_user_id
      LOOP PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true); END LOOP;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.sync_announcement_realtime_channels() FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

COMMIT;
