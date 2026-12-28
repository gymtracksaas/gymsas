BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX customers_active_limit_idx
  ON app.customers (organization_id)
  WHERE archived_at IS NULL;

CREATE FUNCTION private.organization_member_limit(p_organization_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH known AS (
    SELECT s.id, s.member_limit, s.starts_at, s.ends_at,
      s.starts_at <= statement_timestamp() AS started,
      s.ends_at IS NOT NULL AND s.ends_at <= statement_timestamp() AS ended
    FROM app.gym_subscriptions s
    WHERE s.organization_id = p_organization_id
      AND s.cancelled_at IS NULL
  ), current AS (
    SELECT k.* FROM known k
    ORDER BY (k.started AND NOT k.ended) DESC, k.ended DESC,
      CASE WHEN k.ended THEN k.ends_at END DESC, k.starts_at
    LIMIT 1
  )
  SELECT CASE WHEN c.member_limit IS NOT NULL THEN (
    SELECT CASE WHEN bool_or(kn.member_limit IS NULL) THEN NULL ELSE max(kn.member_limit) END
    FROM known kn WHERE kn.id = c.id OR NOT kn.started
  ) END
  FROM current c
$$;

CREATE FUNCTION private.notify_owners_member_limit(
  p_organization_id uuid,
  p_event_key text,
  p_message text
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_link text := '/dashboard/subscription?organization=' || p_organization_id::text;
  v_added uuid[] := ARRAY[]::uuid[];
  v_topic text;
BEGIN
  WITH inserted AS (
    INSERT INTO app.staff_notifications (
      organization_id, staff_membership_id, site_id, event_key, message, link
    )
    SELECT m.organization_id, m.id, NULL, p_event_key, p_message, v_link
    FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id
      AND m.role = 'owner'
      AND m.revoked_at IS NULL
    ON CONFLICT ON CONSTRAINT staff_notifications_event_key DO NOTHING
    RETURNING staff_membership_id
  )
  SELECT COALESCE(array_agg(DISTINCT i.staff_membership_id), ARRAY[]::uuid[]) INTO v_added FROM inserted i;

  IF cardinality(v_added) > 0
    AND to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL
  THEN
    FOR v_topic IN
      SELECT DISTINCT c.topic
      FROM app.staff_memberships m
      JOIN realtime_auth.announcement_channels c
        ON c.organization_id = m.organization_id
       AND c.auth_user_id = m.auth_user_id
      WHERE m.organization_id = p_organization_id
        AND m.id = ANY (v_added)
    LOOP
      PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
    END LOOP;
  END IF;

  RETURN cardinality(v_added);
END;
$$;

CREATE FUNCTION private.enforce_member_limit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_limit integer;
  v_count integer;
BEGIN
  IF (TG_OP = 'INSERT' AND NEW.archived_at IS NULL)
    OR (TG_OP = 'UPDATE' AND OLD.archived_at IS NOT NULL AND NEW.archived_at IS NULL)
  THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.organization_id::text, 230031));
    v_limit := private.organization_member_limit(NEW.organization_id);
    IF v_limit IS NOT NULL THEN
      SELECT count(*)::integer INTO v_count
      FROM app.customers
      WHERE organization_id = NEW.organization_id
        AND archived_at IS NULL;
      IF v_count >= v_limit THEN
        RAISE EXCEPTION 'Member limit reached' USING ERRCODE = 'GT001';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER customers_member_limit_trigger
BEFORE INSERT OR UPDATE OF archived_at ON app.customers
FOR EACH ROW EXECUTE FUNCTION private.enforce_member_limit();

CREATE FUNCTION private.sync_member_limit_threshold(p_organization_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  v_timezone text;
  v_org_status text;
  v_limit integer;
  v_count integer;
  v_level integer;
  v_week text;
  v_event_key text;
  v_message text;
BEGIN
  IF p_organization_id IS NULL THEN
    RETURN 0;
  END IF;

  IF actor IS NOT NULL THEN
    IF NOT private.credential_gate_allows_business_access() THEN
      RETURN 0;
    END IF;
    PERFORM 1 FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id
      AND m.auth_user_id = actor
      AND m.revoked_at IS NULL;
    IF NOT FOUND THEN
      RETURN 0;
    END IF;
  END IF;

  SELECT o.timezone, o.status INTO v_timezone, v_org_status
  FROM app.organizations o
  WHERE o.id = p_organization_id;
  IF NOT FOUND OR v_org_status IS DISTINCT FROM 'active' THEN
    RETURN 0;
  END IF;

  v_limit := private.organization_member_limit(p_organization_id);
  IF v_limit IS NULL OR v_limit <= 0 THEN
    RETURN 0;
  END IF;

  SELECT count(*)::integer INTO v_count
  FROM app.customers
  WHERE organization_id = p_organization_id
    AND archived_at IS NULL;

  v_level := CASE
    WHEN v_count >= v_limit THEN 100
    WHEN v_count * 10 >= v_limit * 9 THEN 90
    WHEN v_count * 10 >= v_limit * 8 THEN 80
    ELSE NULL
  END;
  IF v_level IS NULL THEN
    RETURN 0;
  END IF;

  v_week := to_char((statement_timestamp() AT TIME ZONE v_timezone)::date, 'iyyy-"w"iw');
  v_event_key := 'member_limit.threshold:' || v_level::text || ':' || v_week;

  IF v_level = 100 THEN
    v_message := 'Limite de membres atteinte (' || v_count::text || '/' || v_limit::text || '). Archivez des membres ou contactez GymTrack.';
  ELSIF v_level = 90 THEN
    v_message := 'Votre salle atteint 90 % de sa limite de membres (' || v_count::text || '/' || v_limit::text || '). Pensez à archiver ou changer de formule.';
  ELSE
    v_message := 'Votre salle atteint 80 % de sa limite de membres (' || v_count::text || '/' || v_limit::text || ').';
  END IF;

  RETURN private.notify_owners_member_limit(p_organization_id, v_event_key, v_message);
END;
$$;

CREATE FUNCTION private.sync_member_limit_after_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_org_id uuid;
BEGIN
  FOR v_org_id IN
    SELECT DISTINCT organization_id
    FROM new_rows
    WHERE archived_at IS NULL
  LOOP
    PERFORM private.sync_member_limit_threshold(v_org_id);
  END LOOP;
  RETURN NULL;
END;
$$;

CREATE TRIGGER customers_member_limit_notify_insert_trigger
AFTER INSERT ON app.customers
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION private.sync_member_limit_after_change();

CREATE TRIGGER customers_member_limit_notify_update_trigger
AFTER UPDATE OF archived_at ON app.customers
REFERENCING NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION private.sync_member_limit_after_change();

CREATE FUNCTION private.notify_owner_member_limit_reached(
  p_organization_id uuid,
  p_site_id uuid
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
  v_timezone text;
  v_org_status text;
  v_limit integer;
  v_count integer;
  v_local_today text;
  v_event_key text;
  v_message text;
  v_added integer;
BEGIN
  IF actor IS NULL
    OR p_organization_id IS NULL
    OR p_site_id IS NULL
    OR NOT private.credential_gate_allows_business_access()
  THEN
    RETURN 'denied';
  END IF;

  SELECT * INTO staff FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.auth_user_id = actor
    AND m.revoked_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RETURN 'denied';
  END IF;

  SELECT o.timezone, o.status INTO v_timezone, v_org_status
  FROM app.organizations o
  WHERE o.id = p_organization_id
  FOR SHARE;
  IF NOT FOUND OR v_org_status IS DISTINCT FROM 'active' THEN
    RETURN 'inactive';
  END IF;

  PERFORM 1 FROM app.sites s
  WHERE s.organization_id = p_organization_id
    AND s.id = p_site_id;
  IF NOT FOUND THEN
    RETURN 'denied';
  END IF;

  IF staff.role IS DISTINCT FROM 'owner' THEN
    IF NOT EXISTS (
      SELECT 1 FROM app.site_assignments a
      WHERE a.organization_id = p_organization_id
        AND a.staff_membership_id = staff.id
        AND a.site_id = p_site_id
        AND a.revoked_at IS NULL
    ) THEN
      RETURN 'denied';
    END IF;

    IF staff.role IS DISTINCT FROM 'manager' AND (
      staff.custom_role_id IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM app.staff_role_permissions p
        WHERE p.staff_role_id = staff.custom_role_id
          AND p.permission_key IN ('members.create', 'members.archive')
      )
    ) THEN
      RETURN 'denied';
    END IF;
  END IF;

  v_limit := private.organization_member_limit(p_organization_id);
  IF v_limit IS NULL OR v_limit <= 0 THEN
    RETURN 'not_at_limit';
  END IF;

  SELECT count(*)::integer INTO v_count
  FROM app.customers
  WHERE organization_id = p_organization_id
    AND archived_at IS NULL;
  IF v_count < v_limit THEN
    RETURN 'not_at_limit';
  END IF;

  v_local_today := to_char((statement_timestamp() AT TIME ZONE v_timezone)::date, 'yyyy-mm-dd');
  v_event_key := 'member_limit.staff_alert:' || v_local_today;
  v_message := 'Un membre de l’équipe est bloqué par la limite de membres (' || v_count::text || '/' || v_limit::text || '). Archivez des membres ou changez de formule.';
  v_added := private.notify_owners_member_limit(p_organization_id, v_event_key, v_message);

  RETURN CASE WHEN v_added > 0 THEN 'notified' ELSE 'already_notified' END;
END;
$$;

CREATE FUNCTION private.owner_archive_members_batch(
  p_organization_id uuid,
  p_member_ids uuid[]
) RETURNS TABLE (
  state text,
  archived_count integer,
  members_used integer,
  member_limit integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  v_org_status text;
  v_ids uuid[];
  v_changed timestamptz;
  v_archived_count integer;
  v_used integer;
  v_limit integer;
BEGIN
  IF actor IS NULL
    OR p_organization_id IS NULL
    OR NOT private.credential_gate_allows_business_access()
  THEN
    RETURN QUERY SELECT 'denied'::text, 0, NULL::integer, NULL::integer;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  PERFORM 1 FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.auth_user_id = actor
    AND m.role = 'owner'
    AND m.revoked_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'denied'::text, 0, NULL::integer, NULL::integer;
    RETURN;
  END IF;

  SELECT o.status INTO v_org_status
  FROM app.organizations o
  WHERE o.id = p_organization_id
  FOR SHARE;
  IF NOT FOUND OR v_org_status IS DISTINCT FROM 'active' THEN
    RETURN QUERY SELECT 'inactive'::text, 0, NULL::integer, NULL::integer;
    RETURN;
  END IF;

  SELECT COALESCE(array_agg(DISTINCT id), ARRAY[]::uuid[])
  INTO v_ids
  FROM unnest(COALESCE(p_member_ids, ARRAY[]::uuid[])) AS id
  WHERE id IS NOT NULL;

  IF cardinality(v_ids) < 1 OR cardinality(v_ids) > 50 THEN
    RETURN QUERY SELECT 'invalid'::text, 0, NULL::integer, NULL::integer;
    RETURN;
  END IF;

  v_changed := clock_timestamp();

  WITH archived AS (
    UPDATE app.customers
    SET archived_at = v_changed, updated_at = v_changed
    WHERE organization_id = p_organization_id
      AND id = ANY (v_ids)
      AND archived_at IS NULL
    RETURNING id
  ), logged AS (
    INSERT INTO app.member_archive_events (
      organization_id, customer_id, action, origin, occurred_at, actor_auth_user_id
    )
    SELECT p_organization_id, a.id, 'archived', 'manual', v_changed, actor
    FROM archived a
    RETURNING customer_id
  )
  SELECT count(*)::integer INTO v_archived_count FROM logged;

  SELECT count(*)::integer INTO v_used
  FROM app.customers
  WHERE organization_id = p_organization_id
    AND archived_at IS NULL;

  v_limit := private.organization_member_limit(p_organization_id);

  RETURN QUERY SELECT 'archived'::text, v_archived_count, v_used, v_limit;
END;
$$;

REVOKE ALL ON FUNCTION private.organization_member_limit(uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

REVOKE ALL ON FUNCTION private.notify_owners_member_limit(uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

REVOKE ALL ON FUNCTION private.enforce_member_limit()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

REVOKE ALL ON FUNCTION private.sync_member_limit_after_change()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

REVOKE ALL ON FUNCTION private.sync_member_limit_threshold(uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.sync_member_limit_threshold(uuid) TO gymtrack_runtime;

REVOKE ALL ON FUNCTION private.notify_owner_member_limit_reached(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.notify_owner_member_limit_reached(uuid, uuid) TO gymtrack_runtime;

REVOKE ALL ON FUNCTION private.owner_archive_members_batch(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.owner_archive_members_batch(uuid, uuid[]) TO gymtrack_runtime;

COMMIT;
