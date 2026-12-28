BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.owner_gym_subscription(p_organization_id uuid)
RETURNS TABLE (
  subscription_id uuid,
  plan_name text,
  price_minor bigint,
  duration_months integer,
  member_limit integer,
  members_used integer,
  state text,
  is_trial boolean,
  starts_at timestamptz,
  ends_at timestamptz,
  timezone text,
  local_today date,
  ends_on date,
  days_remaining integer,
  reminder_kind text,
  needs_reminder_sync boolean
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH known AS (
    SELECT s.*, o.timezone, o.status AS organization_status,
      s.starts_at <= statement_timestamp() AS started,
      s.ends_at IS NOT NULL AND s.ends_at <= statement_timestamp() AS ended
    FROM app.gym_subscriptions s
    JOIN app.organizations o ON o.id = s.organization_id
    WHERE s.organization_id = p_organization_id
      AND s.cancelled_at IS NULL
      AND (SELECT private.credential_gate_allows_business_access())
      AND EXISTS (
        SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = p_organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.role = 'owner'
          AND m.revoked_at IS NULL
      )
  ), current AS (
    SELECT k.* FROM known k
    ORDER BY (k.started AND NOT k.ended) DESC, k.ended DESC,
      CASE WHEN k.ended THEN k.ends_at END DESC, k.starts_at
    LIMIT 1
  ), evaluated AS (
    SELECT c.*,
      (statement_timestamp() AT TIME ZONE c.timezone)::date AS local_today,
      CASE WHEN c.ends_at IS NULL THEN NULL ELSE (c.ends_at AT TIME ZONE c.timezone)::date END AS ends_on,
      CASE WHEN c.ends_at IS NULL THEN NULL
        ELSE (c.ends_at AT TIME ZONE c.timezone)::date - (statement_timestamp() AT TIME ZONE c.timezone)::date
      END AS days_remaining,
      c.ends_at IS NOT NULL AND EXISTS (SELECT 1 FROM known k WHERE k.starts_at = c.ends_at) AS has_next
    FROM current c
  ), classified AS (
    SELECT e.*,
      CASE
        WHEN e.ended THEN 'expired'
        WHEN NOT e.started THEN 'scheduled'
        WHEN e.is_trial THEN 'trial'
        WHEN e.days_remaining IS NOT NULL AND e.days_remaining <= 5 AND NOT e.has_next THEN 'ending_soon'
        ELSE 'active'
      END AS computed_state,
      CASE
        WHEN e.ends_at IS NULL OR e.is_trial OR NOT e.started THEN NULL
        WHEN e.ended THEN 'expired'
        WHEN e.days_remaining <= 5 AND NOT e.has_next THEN 'ending_soon'
        ELSE NULL
      END AS computed_reminder_kind
    FROM evaluated e
  ), keyed AS (
    SELECT cl.*,
      CASE WHEN cl.computed_reminder_kind IS NULL THEN NULL
        ELSE 'gym_subscription.reminder:' || cl.id::text || ':' || to_char(cl.ends_on, 'YYYY-MM-DD') || ':' || cl.computed_reminder_kind
      END AS expected_event_key
    FROM classified cl
  )
  SELECT k.id, k.plan_name, k.price_minor, k.duration_months,
    CASE WHEN k.member_limit IS NOT NULL THEN (
      SELECT CASE WHEN bool_or(kn.member_limit IS NULL) THEN NULL ELSE max(kn.member_limit) END
      FROM known kn WHERE kn.id = k.id OR NOT kn.started
    ) END,
    (SELECT count(*)::int FROM app.customers cu WHERE cu.organization_id = p_organization_id AND cu.archived_at IS NULL),
    k.computed_state,
    k.is_trial,
    k.starts_at,
    k.ends_at,
    k.timezone,
    k.local_today,
    k.ends_on,
    k.days_remaining,
    k.computed_reminder_kind,
    (
      k.organization_status = 'active' AND (
        (k.expected_event_key IS NOT NULL AND EXISTS (
          SELECT 1 FROM app.staff_memberships om
          WHERE om.organization_id = p_organization_id
            AND om.role = 'owner'
            AND om.revoked_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM app.staff_notifications sn
              WHERE sn.organization_id = p_organization_id
                AND sn.staff_membership_id = om.id
                AND sn.event_key = k.expected_event_key
            )
        ))
        OR EXISTS (
          SELECT 1 FROM app.staff_notifications sn
          WHERE sn.organization_id = p_organization_id
            AND sn.event_key LIKE 'gym_subscription.reminder:%'
            AND (k.expected_event_key IS NULL OR sn.event_key <> k.expected_event_key)
        )
      )
    )
  FROM keyed k
$$;

CREATE FUNCTION private.sync_owner_subscription_reminder(p_organization_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  v_org_status text;
  v_sub_id uuid;
  v_plan_name text;
  v_ends_on date;
  v_days_remaining integer;
  v_reminder_kind text;
  v_expected_key text;
  v_message text;
  v_link text;
  v_deleted uuid[] := ARRAY[]::uuid[];
  v_added uuid[] := ARRAY[]::uuid[];
  v_changed uuid[];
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
          AND m.role = 'owner'
          AND m.revoked_at IS NULL
      )
    )
  THEN
    RAISE EXCEPTION 'Subscription reminder sync refused' USING ERRCODE = '42501';
  END IF;

  SELECT o.status INTO v_org_status
  FROM app.organizations o
  WHERE o.id = p_organization_id;

  IF v_org_status IS NULL THEN
    RETURN 0;
  END IF;

  WITH known AS (
    SELECT s.*, o.timezone,
      s.starts_at <= statement_timestamp() AS started,
      s.ends_at IS NOT NULL AND s.ends_at <= statement_timestamp() AS ended
    FROM app.gym_subscriptions s
    JOIN app.organizations o ON o.id = s.organization_id
    WHERE s.organization_id = p_organization_id
      AND s.cancelled_at IS NULL
  ), current AS (
    SELECT k.* FROM known k
    ORDER BY (k.started AND NOT k.ended) DESC, k.ended DESC,
      CASE WHEN k.ended THEN k.ends_at END DESC, k.starts_at
    LIMIT 1
  ), evaluated AS (
    SELECT c.*,
      CASE WHEN c.ends_at IS NULL THEN NULL ELSE (c.ends_at AT TIME ZONE c.timezone)::date END AS ends_on,
      CASE WHEN c.ends_at IS NULL THEN NULL
        ELSE (c.ends_at AT TIME ZONE c.timezone)::date - (statement_timestamp() AT TIME ZONE c.timezone)::date
      END AS days_remaining,
      c.ends_at IS NOT NULL AND EXISTS (SELECT 1 FROM known k WHERE k.starts_at = c.ends_at) AS has_next
    FROM current c
  )
  SELECT e.id, e.plan_name, e.ends_on, e.days_remaining,
    CASE
      WHEN e.ends_at IS NULL OR e.is_trial OR NOT e.started THEN NULL
      WHEN e.ended THEN 'expired'
      WHEN e.days_remaining <= 5 AND NOT e.has_next THEN 'ending_soon'
      ELSE NULL
    END
  INTO v_sub_id, v_plan_name, v_ends_on, v_days_remaining, v_reminder_kind
  FROM evaluated e;

  IF v_reminder_kind IS NOT NULL AND v_org_status = 'active' THEN
    v_expected_key := 'gym_subscription.reminder:' || v_sub_id::text || ':' || to_char(v_ends_on, 'YYYY-MM-DD') || ':' || v_reminder_kind;
  ELSE
    v_expected_key := NULL;
  END IF;

  WITH removed AS (
    DELETE FROM app.staff_notifications sn
    WHERE sn.organization_id = p_organization_id
      AND sn.event_key LIKE 'gym_subscription.reminder:%'
      AND (v_expected_key IS NULL OR sn.event_key <> v_expected_key)
    RETURNING sn.staff_membership_id
  )
  SELECT COALESCE(array_agg(DISTINCT r.staff_membership_id), ARRAY[]::uuid[]) INTO v_deleted FROM removed r;

  IF v_expected_key IS NOT NULL THEN
    IF v_reminder_kind = 'expired' THEN
      v_message := 'Votre abonnement ' || v_plan_name || ' est expiré. Contactez GymTrack pour le renouveler.';
    ELSIF v_days_remaining <= 0 THEN
      v_message := 'Votre abonnement ' || v_plan_name || ' expire aujourd''hui. Pensez à le renouveler.';
    ELSIF v_days_remaining = 1 THEN
      v_message := 'Votre abonnement ' || v_plan_name || ' expire demain. Pensez à le renouveler.';
    ELSE
      v_message := 'Votre abonnement ' || v_plan_name || ' expire dans ' || v_days_remaining::text || ' jours. Pensez à le renouveler.';
    END IF;
    v_link := '/dashboard/subscription?organization=' || p_organization_id::text;

    WITH inserted AS (
      INSERT INTO app.staff_notifications (
        organization_id, staff_membership_id, site_id, event_key, message, link
      )
      SELECT m.organization_id, m.id, NULL, v_expected_key, v_message, v_link
      FROM app.staff_memberships m
      WHERE m.organization_id = p_organization_id
        AND m.role = 'owner'
        AND m.revoked_at IS NULL
      ON CONFLICT ON CONSTRAINT staff_notifications_event_key DO NOTHING
      RETURNING staff_membership_id
    )
    SELECT COALESCE(array_agg(DISTINCT i.staff_membership_id), ARRAY[]::uuid[]) INTO v_added FROM inserted i;
  END IF;

  v_changed := ARRAY(SELECT DISTINCT unnest(v_deleted || v_added));
  IF cardinality(v_changed) > 0
    AND to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL
  THEN
    FOR v_topic IN
      SELECT DISTINCT c.topic
      FROM app.staff_memberships m
      JOIN realtime_auth.announcement_channels c
        ON c.organization_id = m.organization_id
       AND c.auth_user_id = m.auth_user_id
      WHERE m.organization_id = p_organization_id
        AND m.id = ANY (v_changed)
    LOOP
      PERFORM realtime.send('{}'::jsonb, 'announcements.changed', v_topic, true);
    END LOOP;
  END IF;

  RETURN cardinality(v_added);
END
$$;

REVOKE ALL ON FUNCTION private.owner_gym_subscription(uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.owner_gym_subscription(uuid) TO gymtrack_runtime;

REVOKE ALL ON FUNCTION private.sync_owner_subscription_reminder(uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.sync_owner_subscription_reminder(uuid) TO gymtrack_runtime;

COMMIT;
