BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE ROLE gymtrack_archive NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION NOINHERIT;

GRANT USAGE ON SCHEMA private TO gymtrack_archive;

REVOKE ALL ON TABLE private.member_auto_archive_work, private.member_auto_archive_lease
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime, gymtrack_archive;

ALTER TABLE private.member_auto_archive_work
  ADD COLUMN notice_anchor_on date,
  ADD COLUMN notice_reason text,
  ADD CONSTRAINT member_auto_archive_notice_anchor_pair CHECK (
    (notice_anchor_on IS NULL) = (notice_revision IS NULL)
  ),
  ADD CONSTRAINT member_auto_archive_notice_reason_pair CHECK (
    (notice_reason IS NULL) = (notice_revision IS NULL)
  ),
  ADD CONSTRAINT member_auto_archive_notice_reason_check CHECK (
    notice_reason IS NULL OR notice_reason IN ('coverage_ended', 'never_subscribed', 'returned', 'kept')
  );

CREATE INDEX member_auto_archive_owner_list_idx
  ON private.member_auto_archive_work (organization_id, next_action_at, customer_id)
  WHERE notice_revision IS NOT NULL;

ALTER TABLE private.member_auto_archive_lease
  ADD COLUMN scan_after bigint NOT NULL DEFAULT 0,
  ADD COLUMN epoch_started_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN last_batch_at timestamptz;

CREATE TABLE private.member_auto_archive_digests (
  organization_id uuid NOT NULL,
  business_date date NOT NULL,
  noticed integer NOT NULL DEFAULT 0,
  archived integer NOT NULL DEFAULT 0,
  CONSTRAINT member_auto_archive_digests_pkey PRIMARY KEY (organization_id, business_date),
  CONSTRAINT member_auto_archive_digests_organization_id_fkey
    FOREIGN KEY (organization_id) REFERENCES app.organizations (id) ON DELETE CASCADE,
  CONSTRAINT member_auto_archive_digests_noticed_check CHECK (noticed >= 0),
  CONSTRAINT member_auto_archive_digests_archived_check CHECK (archived >= 0)
);

ALTER TABLE private.member_auto_archive_digests OWNER TO postgres;
ALTER TABLE private.member_auto_archive_digests ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.member_auto_archive_digests FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE private.member_auto_archive_digests
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime, gymtrack_archive;

CREATE POLICY member_auto_archive_lease_archive ON private.member_auto_archive_lease
  FOR ALL TO gymtrack_archive USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE ON TABLE private.member_auto_archive_lease TO gymtrack_archive;

CREATE INDEX member_archive_events_automatic_org_idx
  ON app.member_archive_events (organization_id, occurred_at DESC, id DESC)
  WHERE origin = 'automatic';

CREATE FUNCTION private.reset_member_auto_archive_on_reactivation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  UPDATE private.member_auto_archive_work
  SET revision = gen_random_uuid(),
      notice_revision = NULL,
      notice_delivered_at = NULL,
      notice_anchor_on = NULL,
      notice_reason = NULL,
      next_action_at = now()
  WHERE organization_id = NEW.id
    AND (next_action_at IS NULL OR notice_revision IS NOT NULL);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.reset_member_auto_archive_on_reactivation()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime, gymtrack_archive;

CREATE TRIGGER organizations_member_auto_archive_reactivation_trigger
AFTER UPDATE OF status ON app.organizations
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'active')
EXECUTE FUNCTION private.reset_member_auto_archive_on_reactivation();

CREATE FUNCTION private.claim_member_auto_archive_batch(p_limit integer)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_now timestamptz := now();
  v_previous_batch_at timestamptz;
  v_epoch_started_at timestamptz;
  v_scan_after bigint;
  v_due_orgs uuid[] := ARRAY[]::uuid[];
  v_due_customers uuid[] := ARRAY[]::uuid[];
  v_due_count integer := 0;
  v_scan_orgs uuid[] := ARRAY[]::uuid[];
  v_scan_customers uuid[] := ARRAY[]::uuid[];
  v_scan_count integer := 0;
  v_rest integer;
  v_last_member_number bigint;
  v_org_ids uuid[] := ARRAY[]::uuid[];
  v_customer_ids uuid[] := ARRAY[]::uuid[];
  v_org uuid;
  v_locked_orgs uuid[] := ARRAY[]::uuid[];
  v_locked_customer_orgs uuid[] := ARRAY[]::uuid[];
  v_locked_customers uuid[] := ARRAY[]::uuid[];
  v_deferred_orgs uuid[] := ARRAY[]::uuid[];
  v_deferred_customers uuid[] := ARRAY[]::uuid[];
  v_deferred_count integer := 0;
  v_claimed integer := 0;
  v_result jsonb;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 25 THEN
    RAISE EXCEPTION 'Invalid archive batch limit' USING ERRCODE = '22023';
  END IF;

  SELECT last_batch_at INTO v_previous_batch_at
  FROM private.member_auto_archive_lease
  WHERE singleton
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO private.member_auto_archive_lease (
      singleton, owner_id, expires_at, epoch_started_at, scan_after, last_batch_at
    ) VALUES (
      true, gen_random_uuid(), v_now + interval '90 seconds', v_now, 0, NULL
    )
    ON CONFLICT (singleton) DO NOTHING;
    v_previous_batch_at := NULL;
  END IF;

  UPDATE private.member_auto_archive_lease
  SET epoch_started_at = CASE
        WHEN last_batch_at IS NULL OR last_batch_at < v_now - interval '5 days' THEN v_now
        ELSE epoch_started_at
      END,
      scan_after = CASE
        WHEN last_batch_at IS NULL OR last_batch_at < v_now - interval '5 days' THEN 0
        ELSE scan_after
      END,
      last_batch_at = v_now
  WHERE singleton
  RETURNING epoch_started_at, scan_after INTO v_epoch_started_at, v_scan_after;

  SELECT COALESCE(array_agg(organization_id ORDER BY next_action_at, organization_id, customer_id), ARRAY[]::uuid[]),
         COALESCE(array_agg(customer_id ORDER BY next_action_at, organization_id, customer_id), ARRAY[]::uuid[])
  INTO v_due_orgs, v_due_customers
  FROM (
    SELECT w.organization_id, w.customer_id, w.next_action_at
    FROM private.member_auto_archive_work w
    WHERE w.next_action_at <= v_now
    ORDER BY w.next_action_at, w.organization_id, w.customer_id
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  ) due;
  v_due_count := cardinality(v_due_orgs);

  v_rest := p_limit - v_due_count;
  IF v_rest > 0 THEN
    WITH bounded AS (
      SELECT c.id, c.organization_id, c.member_number, c.created_at
      FROM app.customers c
      WHERE c.member_number > v_scan_after
      ORDER BY c.member_number
      LIMIT v_rest
    ), windowed AS (
      SELECT b.id, b.organization_id, b.member_number,
        bool_and(b.created_at <= v_now - interval '1 hour') OVER (
          ORDER BY b.member_number ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
        ) AS old_ok
      FROM bounded b
    )
    SELECT COALESCE(array_agg(id ORDER BY member_number), ARRAY[]::uuid[]),
           COALESCE(array_agg(organization_id ORDER BY member_number), ARRAY[]::uuid[]),
           max(member_number)
    INTO v_scan_customers, v_scan_orgs, v_last_member_number
    FROM windowed
    WHERE old_ok;
    v_scan_count := cardinality(v_scan_customers);
    IF v_scan_count > 0 THEN
      UPDATE private.member_auto_archive_lease
      SET scan_after = v_last_member_number
      WHERE singleton;
    END IF;
  END IF;

  SELECT COALESCE(array_agg(organization_id ORDER BY ord), ARRAY[]::uuid[]),
         COALESCE(array_agg(customer_id ORDER BY ord), ARRAY[]::uuid[])
  INTO v_org_ids, v_customer_ids
  FROM (
    SELECT t.organization_id, t.customer_id, min(t.ord) AS ord
    FROM unnest(v_due_orgs || v_scan_orgs, v_due_customers || v_scan_customers)
      WITH ORDINALITY AS t(organization_id, customer_id, ord)
    GROUP BY t.organization_id, t.customer_id
  ) combined;
  v_claimed := cardinality(v_org_ids);

  FOR v_org IN
    SELECT DISTINCT t.organization_id
    FROM unnest(v_org_ids) AS t(organization_id)
  LOOP
    IF pg_try_advisory_xact_lock(hashtextextended(v_org::text, 230026)) THEN
      PERFORM 1 FROM app.organizations o
      WHERE o.id = v_org
      FOR SHARE SKIP LOCKED;
      IF FOUND THEN
        v_locked_orgs := array_append(v_locked_orgs, v_org);
      END IF;
    END IF;
  END LOOP;

  WITH wanted AS (
    SELECT t.organization_id, t.customer_id, t.ord
    FROM unnest(v_org_ids, v_customer_ids) WITH ORDINALITY AS t(organization_id, customer_id, ord)
    WHERE t.organization_id = ANY (v_locked_orgs)
  ), locked AS (
    SELECT w.organization_id, w.customer_id, w.ord
    FROM wanted w
    JOIN app.customers c
      ON c.organization_id = w.organization_id
     AND c.id = w.customer_id
    FOR UPDATE OF c SKIP LOCKED
  )
  SELECT COALESCE(array_agg(organization_id ORDER BY ord), ARRAY[]::uuid[]),
         COALESCE(array_agg(customer_id ORDER BY ord), ARRAY[]::uuid[])
  INTO v_locked_customer_orgs, v_locked_customers
  FROM locked;

  WITH locked AS (
    SELECT t.organization_id, t.customer_id
    FROM unnest(v_locked_customer_orgs, v_locked_customers) AS t(organization_id, customer_id)
  )
  SELECT COALESCE(array_agg(w.organization_id ORDER BY w.ord), ARRAY[]::uuid[]),
         COALESCE(array_agg(w.customer_id ORDER BY w.ord), ARRAY[]::uuid[])
  INTO v_deferred_orgs, v_deferred_customers
  FROM unnest(v_org_ids, v_customer_ids) WITH ORDINALITY AS w(organization_id, customer_id, ord)
  WHERE NOT EXISTS (
    SELECT 1 FROM locked l
    WHERE l.organization_id = w.organization_id
      AND l.customer_id = w.customer_id
  );
  v_deferred_count := cardinality(v_deferred_orgs);

  IF v_deferred_count > 0 THEN
    INSERT INTO private.member_auto_archive_work AS w (organization_id, customer_id, next_action_at)
    SELECT d.organization_id, d.customer_id, v_now + interval '10 minutes'
    FROM unnest(v_deferred_orgs, v_deferred_customers) AS d(organization_id, customer_id)
    ON CONFLICT (organization_id, customer_id) DO UPDATE
      SET next_action_at = GREATEST(
        EXCLUDED.next_action_at,
        CASE WHEN w.notice_delivered_at IS NULL THEN EXCLUDED.next_action_at
          ELSE w.notice_delivered_at + interval '168 hours' END
      );
  END IF;

  WITH candidate AS (
    SELECT t.organization_id, t.customer_id, t.ord
    FROM unnest(v_locked_customer_orgs, v_locked_customers)
      WITH ORDINALITY AS t(organization_id, customer_id, ord)
  ), work AS (
    SELECT w.organization_id, w.customer_id, w.revision, w.kept_on,
      w.notice_revision, w.notice_delivered_at, w.notice_anchor_on,
      (w.organization_id IS NOT NULL
        AND w.notice_revision IS NOT NULL
        AND w.notice_revision = w.revision
        AND w.notice_delivered_at >= v_epoch_started_at) AS notice_valid
    FROM private.member_auto_archive_work w
    JOIN candidate c
      ON c.organization_id = w.organization_id
     AND c.customer_id = w.customer_id
  ), coverage AS (
    SELECT m.organization_id, m.customer_id, max(m.end_date) AS coverage_ends_on
    FROM app.memberships m
    JOIN candidate c
      ON c.organization_id = m.organization_id
     AND c.customer_id = m.customer_id
    WHERE m.status <> 'cancelled'
    GROUP BY m.organization_id, m.customer_id
  ), returned AS (
    SELECT e.organization_id, e.customer_id,
      max((e.occurred_at AT TIME ZONE 'Africa/Casablanca')::date) AS returned_on
    FROM app.member_archive_events e
    JOIN candidate c
      ON c.organization_id = e.organization_id
     AND c.customer_id = e.customer_id
    WHERE e.action = 'returned'
    GROUP BY e.organization_id, e.customer_id
  ), paid AS (
    SELECT mp.organization_id, mp.customer_id,
      max((p.recorded_at AT TIME ZONE 'Africa/Casablanca')::date) AS paid_on
    FROM candidate c
    JOIN work w
      ON w.organization_id = c.organization_id
     AND w.customer_id = c.customer_id
     AND w.notice_valid
    JOIN app.membership_periods mp
      ON mp.organization_id = c.organization_id
     AND mp.customer_id = c.customer_id
     AND mp.status <> 'cancelled'
    JOIN app.payments p
      ON p.organization_id = mp.organization_id
     AND p.membership_period_id = mp.id
     AND p.recorded_at > w.notice_delivered_at
    GROUP BY mp.organization_id, mp.customer_id
  )
  SELECT jsonb_build_object(
    'now', to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'previousBatchAt', CASE WHEN v_previous_batch_at IS NULL THEN NULL
      ELSE to_char(v_previous_batch_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') END,
    'claimed', v_claimed,
    'deferred', v_deferred_count,
    'members', COALESCE(jsonb_agg(jsonb_build_object(
      'organizationId', ca.organization_id,
      'memberId', ca.customer_id,
      'revision', COALESCE(w.revision, gen_random_uuid()),
      'registeredOn', to_char((cust.created_at AT TIME ZONE 'Africa/Casablanca')::date, 'YYYY-MM-DD'),
      'coverageEndsOn', CASE WHEN cov.coverage_ends_on IS NULL THEN NULL
        ELSE to_char(cov.coverage_ends_on, 'YYYY-MM-DD') END,
      'returnedOn', CASE WHEN ret.returned_on IS NULL THEN NULL
        ELSE to_char(ret.returned_on, 'YYYY-MM-DD') END,
      'keptOn', CASE WHEN w.kept_on IS NULL THEN NULL
        ELSE to_char(w.kept_on, 'YYYY-MM-DD') END,
      'paidOn', CASE WHEN pd.paid_on IS NULL THEN NULL
        ELSE to_char(pd.paid_on, 'YYYY-MM-DD') END,
      'archived', cust.archived_at IS NOT NULL,
      'organizationStatus', org.status,
      'notice', CASE WHEN w.notice_valid THEN jsonb_build_object(
        'revision', w.notice_revision,
        'deliveredAt', to_char(w.notice_delivered_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
      ) ELSE NULL END
    ) ORDER BY ca.ord), '[]'::jsonb)
  )
  INTO v_result
  FROM candidate ca
  JOIN app.customers cust
    ON cust.organization_id = ca.organization_id
   AND cust.id = ca.customer_id
  JOIN app.organizations org
    ON org.id = ca.organization_id
  LEFT JOIN work w
    ON w.organization_id = ca.organization_id
   AND w.customer_id = ca.customer_id
  LEFT JOIN coverage cov
    ON cov.organization_id = ca.organization_id
   AND cov.customer_id = ca.customer_id
  LEFT JOIN returned ret
    ON ret.organization_id = ca.organization_id
   AND ret.customer_id = ca.customer_id
  LEFT JOIN paid pd
    ON pd.organization_id = ca.organization_id
   AND pd.customer_id = ca.customer_id;

  RETURN v_result;
END;
$$;

CREATE FUNCTION private.write_member_auto_archive_notifications(
  p_organization_id uuid,
  p_business_date date
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_noticed integer;
  v_archived integer;
  v_count integer;
  v_event_key text;
  v_message text;
  v_link text;
  v_added uuid[];
  v_topic text;
  v_index integer;
  v_total integer := 0;
BEGIN
  SELECT d.noticed, d.archived INTO v_noticed, v_archived
  FROM private.member_auto_archive_digests d
  WHERE d.organization_id = p_organization_id
    AND d.business_date = p_business_date;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  FOR v_index IN 1..2 LOOP
    v_count := CASE v_index WHEN 1 THEN v_noticed ELSE v_archived END;
    CONTINUE WHEN COALESCE(v_count, 0) <= 0;

    IF v_index = 1 THEN
      v_event_key := 'member_auto_archive.notice:' || to_char(p_business_date, 'YYYY-MM-DD');
      v_message := CASE WHEN v_count = 1
        THEN '1 membre sera bientôt archivé automatiquement. Vous pouvez le garder.'
        ELSE v_count::text || ' membres seront bientôt archivés automatiquement. Vous pouvez les garder.' END;
      v_link := '/dashboard/members/auto-archive?organization=' || p_organization_id::text;
    ELSE
      v_event_key := 'member_auto_archive.summary:' || to_char(p_business_date, 'YYYY-MM-DD');
      v_message := CASE WHEN v_count = 1
        THEN '1 membre a été archivé automatiquement.'
        ELSE v_count::text || ' membres ont été archivés automatiquement.' END;
      v_link := '/dashboard/members/auto-archive?organization=' || p_organization_id::text
        || '&view=archived&date=' || to_char(p_business_date, 'YYYY-MM-DD');
    END IF;

    WITH existing AS (
      SELECT n.staff_membership_id
      FROM app.staff_notifications n
      JOIN app.staff_memberships m
        ON m.organization_id = n.organization_id
       AND m.id = n.staff_membership_id
      WHERE m.organization_id = p_organization_id
        AND m.role = 'owner'
        AND m.revoked_at IS NULL
        AND n.event_key = v_event_key
    ), upserted AS (
      INSERT INTO app.staff_notifications (
        organization_id, staff_membership_id, site_id, event_key, message, link
      )
      SELECT m.organization_id, m.id, NULL, v_event_key, v_message, v_link
      FROM app.staff_memberships m
      WHERE m.organization_id = p_organization_id
        AND m.role = 'owner'
        AND m.revoked_at IS NULL
      ON CONFLICT ON CONSTRAINT staff_notifications_event_key DO UPDATE
        SET message = EXCLUDED.message, read_at = NULL
      RETURNING staff_membership_id
    )
    SELECT COALESCE(array_agg(DISTINCT u.staff_membership_id), ARRAY[]::uuid[]) INTO v_added
    FROM upserted u
    WHERE NOT EXISTS (
      SELECT 1 FROM existing e
      WHERE e.staff_membership_id = u.staff_membership_id
    );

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

    v_total := v_total + cardinality(v_added);
  END LOOP;

  RETURN v_total;
END;
$$;

REVOKE ALL ON FUNCTION private.write_member_auto_archive_notifications(uuid, date)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime, gymtrack_archive;

CREATE FUNCTION private.apply_member_auto_archive_batch(p_decisions jsonb)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_batch_at timestamptz := clock_timestamp();
  v_business_date date := (now() AT TIME ZONE 'Africa/Casablanca')::date;
  v_remove_count integer := 0;
  v_park_count integer := 0;
  v_wait_count integer := 0;
  v_noticed integer := 0;
  v_notify_waiting integer := 0;
  v_archived integer := 0;
  v_requeued integer := 0;
  v_waiting integer;
  v_digest_orgs uuid[] := ARRAY[]::uuid[];
  v_org uuid;
BEGIN
  IF p_decisions IS NULL OR jsonb_typeof(p_decisions) <> 'array' THEN
    RAISE EXCEPTION 'Invalid archive decisions' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_decisions) > 25 THEN
    RAISE EXCEPTION 'Archive batch exceeds limit' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_decisions) AS e(d)
    WHERE jsonb_typeof(d) <> 'object'
      OR COALESCE(d->>'action', '') NOT IN ('remove', 'park', 'wait', 'notify', 'archive')
  ) THEN
    RAISE EXCEPTION 'Unknown archive action' USING ERRCODE = '22023';
  END IF;

  WITH removed AS (
    DELETE FROM private.member_auto_archive_work w
    USING jsonb_array_elements(p_decisions) AS e(d)
    WHERE d->>'action' = 'remove'
      AND w.organization_id = (d->>'organizationId')::uuid
      AND w.customer_id = (d->>'memberId')::uuid
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_remove_count FROM removed;

  WITH changed AS (
    INSERT INTO private.member_auto_archive_work AS w (
      organization_id, customer_id, revision, next_action_at, kept_on,
      notice_revision, notice_delivered_at, notice_anchor_on, notice_reason
    )
    SELECT (d->>'organizationId')::uuid, (d->>'memberId')::uuid, (d->>'revision')::uuid,
      NULL, (d->>'keptOn')::date, NULL, NULL, NULL, NULL
    FROM jsonb_array_elements(p_decisions) AS e(d)
    WHERE d->>'action' = 'park'
    ON CONFLICT (organization_id, customer_id) DO UPDATE
      SET revision = EXCLUDED.revision,
          next_action_at = NULL,
          kept_on = COALESCE(EXCLUDED.kept_on, w.kept_on),
          notice_revision = NULL,
          notice_delivered_at = NULL,
          notice_anchor_on = NULL,
          notice_reason = NULL
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_park_count FROM changed;

  WITH decisions AS (
    SELECT (d->>'organizationId')::uuid AS organization_id,
      (d->>'memberId')::uuid AS customer_id,
      (d->>'revision')::uuid AS revision,
      NULLIF(d->>'nextActionAt', '')::timestamptz AS next_action_at,
      (d->>'keptOn')::date AS kept_on,
      COALESCE((d->>'keepsNotice')::boolean, false) AS keeps_notice
    FROM jsonb_array_elements(p_decisions) AS e(d)
    WHERE d->>'action' = 'wait'
  ), updated AS (
    UPDATE private.member_auto_archive_work w
    SET revision = d.revision,
        next_action_at = d.next_action_at,
        kept_on = COALESCE(d.kept_on, w.kept_on),
        notice_revision = CASE WHEN d.keeps_notice THEN w.notice_revision ELSE NULL END,
        notice_delivered_at = CASE WHEN d.keeps_notice THEN w.notice_delivered_at ELSE NULL END,
        notice_anchor_on = CASE WHEN d.keeps_notice THEN w.notice_anchor_on ELSE NULL END,
        notice_reason = CASE WHEN d.keeps_notice THEN w.notice_reason ELSE NULL END
    FROM decisions d
    WHERE w.organization_id = d.organization_id
      AND w.customer_id = d.customer_id
    RETURNING 1
  ), inserted AS (
    INSERT INTO private.member_auto_archive_work (
      organization_id, customer_id, revision, next_action_at, kept_on,
      notice_revision, notice_delivered_at, notice_anchor_on, notice_reason
    )
    SELECT d.organization_id, d.customer_id, d.revision, d.next_action_at, d.kept_on,
      NULL, NULL, NULL, NULL
    FROM decisions d
    WHERE NOT EXISTS (
      SELECT 1 FROM private.member_auto_archive_work w
      WHERE w.organization_id = d.organization_id
        AND w.customer_id = d.customer_id
    )
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM updated) + (SELECT count(*) FROM inserted)
  INTO v_wait_count;

  WITH decisions AS (
    SELECT (d->>'organizationId')::uuid AS organization_id,
      (d->>'memberId')::uuid AS customer_id,
      gen_random_uuid() AS new_revision,
      COALESCE(NULLIF(d->>'nextActionAt', '')::timestamptz, now() + interval '168 hours') AS next_action_at,
      (d->>'keptOn')::date AS kept_on,
      (d->>'anchorOn')::date AS anchor_on,
      d->>'reason' AS reason,
      EXISTS (
        SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = (d->>'organizationId')::uuid
          AND m.role = 'owner'
          AND m.revoked_at IS NULL
      ) AS has_owner
    FROM jsonb_array_elements(p_decisions) AS e(d)
    WHERE d->>'action' = 'notify'
  ), notified_updated AS (
    UPDATE private.member_auto_archive_work w
    SET revision = d.new_revision,
        next_action_at = GREATEST(d.next_action_at, now() + interval '168 hours'),
        kept_on = COALESCE(d.kept_on, w.kept_on),
        notice_revision = d.new_revision,
        notice_delivered_at = now(),
        notice_anchor_on = d.anchor_on,
        notice_reason = d.reason
    FROM decisions d
    WHERE d.has_owner
      AND w.organization_id = d.organization_id
      AND w.customer_id = d.customer_id
    RETURNING 1
  ), notified_inserted AS (
    INSERT INTO private.member_auto_archive_work (
      organization_id, customer_id, revision, next_action_at, kept_on,
      notice_revision, notice_delivered_at, notice_anchor_on, notice_reason
    )
    SELECT d.organization_id, d.customer_id, d.new_revision,
      GREATEST(d.next_action_at, now() + interval '168 hours'), d.kept_on,
      d.new_revision, now(), d.anchor_on, d.reason
    FROM decisions d
    WHERE d.has_owner
      AND NOT EXISTS (
        SELECT 1 FROM private.member_auto_archive_work w
        WHERE w.organization_id = d.organization_id
          AND w.customer_id = d.customer_id
      )
    RETURNING 1
  ), waiting_updated AS (
    UPDATE private.member_auto_archive_work w
    SET revision = d.new_revision,
        next_action_at = now() + interval '1 day',
        kept_on = COALESCE(d.kept_on, w.kept_on),
        notice_revision = NULL,
        notice_delivered_at = NULL,
        notice_anchor_on = NULL,
        notice_reason = NULL
    FROM decisions d
    WHERE NOT d.has_owner
      AND w.organization_id = d.organization_id
      AND w.customer_id = d.customer_id
    RETURNING 1
  ), waiting_inserted AS (
    INSERT INTO private.member_auto_archive_work (
      organization_id, customer_id, revision, next_action_at, kept_on,
      notice_revision, notice_delivered_at, notice_anchor_on, notice_reason
    )
    SELECT d.organization_id, d.customer_id, d.new_revision,
      now() + interval '1 day', d.kept_on, NULL, NULL, NULL, NULL
    FROM decisions d
    WHERE NOT d.has_owner
      AND NOT EXISTS (
        SELECT 1 FROM private.member_auto_archive_work w
        WHERE w.organization_id = d.organization_id
          AND w.customer_id = d.customer_id
      )
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM notified_updated) + (SELECT count(*) FROM notified_inserted),
         (SELECT count(*) FROM waiting_updated) + (SELECT count(*) FROM waiting_inserted)
  INTO v_notified, v_notify_waiting;

  WITH decisions AS (
    SELECT (d->>'organizationId')::uuid AS organization_id,
      (d->>'memberId')::uuid AS customer_id,
      (d->>'revision')::uuid AS revision
    FROM jsonb_array_elements(p_decisions) AS e(d)
    WHERE d->>'action' = 'archive'
  ), eligible AS (
    SELECT d.organization_id, d.customer_id, c.site_id
    FROM decisions d
    JOIN app.organizations o
      ON o.id = d.organization_id
     AND o.status = 'active'
    JOIN app.customers c
      ON c.organization_id = d.organization_id
     AND c.id = d.customer_id
     AND c.archived_at IS NULL
    JOIN private.member_auto_archive_work w
      ON w.organization_id = d.organization_id
     AND w.customer_id = d.customer_id
     AND w.revision = d.revision
     AND w.notice_revision = d.revision
    JOIN private.member_auto_archive_lease l
      ON l.singleton
     AND w.notice_delivered_at >= l.epoch_started_at
    WHERE w.notice_delivered_at IS NOT NULL
      AND w.notice_delivered_at <= now() - interval '168 hours'
      AND w.next_action_at IS NOT NULL
      AND w.next_action_at <= now()
      AND w.notice_anchor_on IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM app.memberships m
        WHERE m.organization_id = w.organization_id
          AND m.customer_id = w.customer_id
          AND m.status <> 'cancelled'
          AND m.end_date > w.notice_anchor_on
      )
      AND NOT EXISTS (
        SELECT 1
        FROM app.membership_periods mp
        JOIN app.payments p
          ON p.organization_id = mp.organization_id
         AND p.membership_period_id = mp.id
        WHERE mp.organization_id = w.organization_id
          AND mp.customer_id = w.customer_id
          AND mp.status <> 'cancelled'
          AND p.recorded_at > w.notice_delivered_at
      )
  ), changed AS (
    UPDATE app.customers c
    SET archived_at = v_batch_at,
        updated_at = v_batch_at
    FROM eligible e
    WHERE c.organization_id = e.organization_id
      AND c.id = e.customer_id
      AND c.archived_at IS NULL
    RETURNING c.organization_id, c.id
  ), evented AS (
    INSERT INTO app.member_archive_events (
      organization_id, customer_id, action, origin, occurred_at, actor_auth_user_id
    )
    SELECT e.organization_id, e.customer_id, 'archived', 'automatic', v_batch_at, NULL
    FROM changed e
    RETURNING 1
  ), audited AS (
    INSERT INTO private.audit_events (
      actor_auth_user_id, event_type, organization_id, resource_type, resource_id,
      metadata, history_category, site_id, member_id
    )
    SELECT NULL, 'member.auto_archived', e.organization_id, 'member', e.customer_id,
      '{}'::jsonb, 'member', e.site_id, e.customer_id
    FROM eligible e
    RETURNING 1
  )
  DELETE FROM private.member_auto_archive_work w
  USING eligible e
  WHERE w.organization_id = e.organization_id
    AND w.customer_id = e.customer_id;
  GET DIAGNOSTICS v_archived = ROW_COUNT;

  WITH decisions AS (
    SELECT (d->>'organizationId')::uuid AS organization_id,
      (d->>'memberId')::uuid AS customer_id
    FROM jsonb_array_elements(p_decisions) AS e(d)
    WHERE d->>'action' = 'archive'
  ), requeued AS (
    UPDATE private.member_auto_archive_work w
    SET next_action_at = now() + interval '10 minutes',
        notice_revision = NULL,
        notice_delivered_at = NULL,
        notice_anchor_on = NULL,
        notice_reason = NULL
    FROM decisions d
    WHERE w.organization_id = d.organization_id
      AND w.customer_id = d.customer_id
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_requeued FROM requeued;

  WITH decisions AS (
    SELECT (d->>'organizationId')::uuid AS organization_id,
      d->>'action' AS action,
      EXISTS (
        SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = (d->>'organizationId')::uuid
          AND m.role = 'owner'
          AND m.revoked_at IS NULL
      ) AS has_owner
    FROM jsonb_array_elements(p_decisions) AS e(d)
  ), gyms AS (
    SELECT DISTINCT organization_id FROM decisions
  ), noticed AS (
    SELECT d.organization_id, count(*)::integer AS count
    FROM decisions d
    WHERE d.action = 'notify' AND d.has_owner
    GROUP BY d.organization_id
  ), archived AS (
    SELECT e.organization_id, count(*)::integer AS count
    FROM app.member_archive_events e
    WHERE e.origin = 'automatic'
      AND e.occurred_at = v_batch_at
    GROUP BY e.organization_id
  ), upserted AS (
    INSERT INTO private.member_auto_archive_digests AS dg (
      organization_id, business_date, noticed, archived
    )
    SELECT g.organization_id, v_business_date,
      COALESCE(n.count, 0), COALESCE(a.count, 0)
    FROM gyms g
    LEFT JOIN noticed n ON n.organization_id = g.organization_id
    LEFT JOIN archived a ON a.organization_id = g.organization_id
    WHERE COALESCE(n.count, 0) > 0 OR COALESCE(a.count, 0) > 0
    ON CONFLICT (organization_id, business_date) DO UPDATE
      SET noticed = dg.noticed + EXCLUDED.noticed,
          archived = dg.archived + EXCLUDED.archived
    RETURNING dg.organization_id
  )
  SELECT COALESCE(array_agg(DISTINCT organization_id), ARRAY[]::uuid[])
  INTO v_digest_orgs
  FROM upserted;

  FOREACH v_org IN ARRAY v_digest_orgs LOOP
    PERFORM private.write_member_auto_archive_notifications(v_org, v_business_date);
  END LOOP;

  v_waiting := v_wait_count + v_park_count + v_notify_waiting;

  RETURN jsonb_build_object(
    'noticed', v_noticed,
    'archived', v_archived,
    'waiting', v_waiting,
    'requeued', v_requeued
  );
END;
$$;

CREATE FUNCTION private.report_member_auto_archive_alert(p_kind text)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_event_key text;
  v_message text;
  v_link text := '/admin/organizations';
  v_added integer;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('failed', 'backlog', 'missed') THEN
    RAISE EXCEPTION 'Invalid archive alert kind' USING ERRCODE = '22023';
  END IF;

  v_event_key := 'member_auto_archive.' || p_kind || ':' ||
    to_char((now() AT TIME ZONE 'Africa/Casablanca')::date, 'YYYY-MM-DD');
  v_message := CASE p_kind
    WHEN 'failed' THEN 'Le traitement automatique des archives a échoué. Une intervention est nécessaire.'
    WHEN 'backlog' THEN 'Le traitement automatique des archives a encore des membres en attente.'
    ELSE 'Le traitement automatique des archives n''a pas été exécuté depuis plus de 30 heures.'
  END;

  INSERT INTO private.platform_notifications (auth_user_id, event_key, message, link)
  SELECT admin.auth_user_id, v_event_key, v_message, v_link
  FROM private.platform_admins admin
  WHERE admin.revoked_at IS NULL
  ON CONFLICT ON CONSTRAINT platform_notifications_event_key DO NOTHING;
  GET DIAGNOSTICS v_added = ROW_COUNT;
  RETURN v_added;
END;
$$;

CREATE FUNCTION private.requeue_member_auto_archive(
  p_organization_id uuid,
  p_customer_ids uuid[]
) RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  v_ids uuid[];
  v_changed integer;
BEGIN
  IF actor IS NULL
    OR p_organization_id IS NULL
    OR p_customer_ids IS NULL
    OR NOT private.credential_gate_allows_business_access()
  THEN
    RETURN 0;
  END IF;

  PERFORM 1 FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.auth_user_id = actor
    AND m.revoked_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  SELECT array_agg(DISTINCT id) INTO v_ids
  FROM unnest(p_customer_ids) AS id
  WHERE id IS NOT NULL;
  IF v_ids IS NULL OR cardinality(v_ids) = 0 OR cardinality(v_ids) > 10000 THEN
    RETURN 0;
  END IF;

  WITH changed AS (
    INSERT INTO private.member_auto_archive_work (
      organization_id, customer_id, revision, next_action_at, kept_on,
      notice_revision, notice_delivered_at, notice_anchor_on, notice_reason
    )
    SELECT c.organization_id, c.id, gen_random_uuid(), now(), NULL,
      NULL, NULL, NULL, NULL
    FROM app.customers c
    WHERE c.organization_id = p_organization_id
      AND c.id = ANY (v_ids)
    ON CONFLICT (organization_id, customer_id) DO UPDATE
      SET revision = EXCLUDED.revision,
          next_action_at = EXCLUDED.next_action_at,
          notice_revision = NULL,
          notice_delivered_at = NULL,
          notice_anchor_on = NULL,
          notice_reason = NULL
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_changed FROM changed;

  RETURN v_changed;
END;
$$;

CREATE FUNCTION private.keep_member_from_auto_archive(
  p_organization_id uuid,
  p_customer_id uuid,
  p_kept_until date
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  v_today date := (now() AT TIME ZONE 'Africa/Casablanca')::date;
  v_org_status text;
  v_site_id uuid;
  v_archived_at timestamptz;
  v_work private.member_auto_archive_work%ROWTYPE;
  v_epoch timestamptz;
  v_valid boolean := false;
  v_changed integer;
BEGIN
  IF actor IS NULL
    OR p_organization_id IS NULL
    OR p_customer_id IS NULL
    OR p_kept_until IS NULL
    OR NOT private.credential_gate_allows_business_access()
  THEN
    RETURN jsonb_build_object('state', 'denied', 'keptOn', NULL);
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  PERFORM 1 FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.auth_user_id = actor
    AND m.role = 'owner'
    AND m.revoked_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'denied', 'keptOn', NULL);
  END IF;

  SELECT o.status INTO v_org_status
  FROM app.organizations o
  WHERE o.id = p_organization_id
  FOR SHARE;
  IF NOT FOUND OR v_org_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('state', 'inactive', 'keptOn', NULL);
  END IF;

  SELECT c.site_id, c.archived_at INTO v_site_id, v_archived_at
  FROM app.customers c
  WHERE c.organization_id = p_organization_id
    AND c.id = p_customer_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'not_found', 'keptOn', NULL);
  END IF;

  SELECT * INTO v_work
  FROM private.member_auto_archive_work w
  WHERE w.organization_id = p_organization_id
    AND w.customer_id = p_customer_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'stale', 'keptOn', NULL);
  END IF;

  IF v_work.kept_on = v_today THEN
    RETURN jsonb_build_object('state', 'unchanged', 'keptOn', to_char(v_work.kept_on, 'YYYY-MM-DD'));
  END IF;

  IF v_work.notice_revision IS NOT NULL
    AND v_work.notice_revision = v_work.revision
    AND v_work.notice_delivered_at IS NOT NULL
    AND v_work.notice_anchor_on IS NOT NULL
    AND v_archived_at IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM app.memberships m
      WHERE m.organization_id = p_organization_id
        AND m.customer_id = p_customer_id
        AND m.status <> 'cancelled'
        AND m.end_date > v_work.notice_anchor_on
    )
    AND NOT EXISTS (
      SELECT 1
      FROM app.membership_periods mp
      JOIN app.payments p
        ON p.organization_id = mp.organization_id
       AND p.membership_period_id = mp.id
      WHERE mp.organization_id = p_organization_id
        AND mp.customer_id = p_customer_id
        AND mp.status <> 'cancelled'
        AND p.recorded_at > v_work.notice_delivered_at
    )
  THEN
    SELECT l.epoch_started_at INTO v_epoch
    FROM private.member_auto_archive_lease l
    WHERE l.singleton;
    IF v_epoch IS NOT NULL AND v_work.notice_delivered_at >= v_epoch THEN
      v_valid := true;
    END IF;
  END IF;

  IF NOT v_valid THEN
    RETURN jsonb_build_object('state', 'stale', 'keptOn', NULL);
  END IF;

  WITH updated AS (
    UPDATE private.member_auto_archive_work w
    SET revision = gen_random_uuid(),
        kept_on = v_today,
        next_action_at = now(),
        notice_revision = NULL,
        notice_delivered_at = NULL,
        notice_anchor_on = NULL,
        notice_reason = NULL
    WHERE w.organization_id = p_organization_id
      AND w.customer_id = p_customer_id
    RETURNING w.customer_id
  ), audited AS (
    INSERT INTO private.audit_events (
      actor_auth_user_id, event_type, organization_id, resource_type, resource_id,
      metadata, history_category, site_id, member_id
    )
    SELECT actor, 'member.auto_archive_kept', p_organization_id, 'member', p_customer_id,
      jsonb_build_object('keptUntil', to_char(p_kept_until, 'YYYY-MM-DD')),
      'member', v_site_id, p_customer_id
    FROM updated
    RETURNING 1
  )
  SELECT count(*)::integer INTO v_changed FROM updated;

  RETURN jsonb_build_object('state', 'kept', 'keptOn', to_char(v_today, 'YYYY-MM-DD'));
END;
$$;

CREATE FUNCTION private.member_auto_archive_upcoming(
  p_organization_id uuid,
  p_limit integer,
  p_after_at timestamptz,
  p_after_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  v_after_date date;
  v_total integer;
  v_items jsonb;
  v_has_more boolean;
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'Invalid archive page limit' USING ERRCODE = '22023';
  END IF;

  IF actor IS NULL
    OR p_organization_id IS NULL
    OR NOT private.credential_gate_allows_business_access()
  THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  PERFORM 1 FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.auth_user_id = actor
    AND m.role = 'owner'
    AND m.revoked_at IS NULL;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  IF p_after_at IS NOT NULL THEN
    v_after_date := (p_after_at AT TIME ZONE 'Africa/Casablanca')::date;
  END IF;

  WITH valid AS (
    SELECT w.customer_id, c.full_name, c.member_code::text AS member_code, c.site_id,
      GREATEST(
        (w.notice_anchor_on + interval '6 months')::date,
        (w.notice_delivered_at AT TIME ZONE 'Africa/Casablanca')::date + 8
      ) AS archive_on,
      w.notice_anchor_on AS since_on,
      w.notice_reason AS reason
    FROM private.member_auto_archive_work w
    JOIN private.member_auto_archive_lease l ON l.singleton
    JOIN app.customers c
      ON c.organization_id = w.organization_id
     AND c.id = w.customer_id
    WHERE w.organization_id = p_organization_id
      AND w.notice_revision IS NOT NULL
      AND w.notice_revision = w.revision
      AND w.notice_delivered_at >= l.epoch_started_at
      AND w.notice_anchor_on IS NOT NULL
      AND w.notice_reason IS NOT NULL
      AND c.archived_at IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM app.memberships m
        WHERE m.organization_id = w.organization_id
          AND m.customer_id = w.customer_id
          AND m.status <> 'cancelled'
          AND m.end_date > w.notice_anchor_on
      )
      AND NOT EXISTS (
        SELECT 1
        FROM app.membership_periods mp
        JOIN app.payments p
          ON p.organization_id = mp.organization_id
         AND p.membership_period_id = mp.id
        WHERE mp.organization_id = w.organization_id
          AND mp.customer_id = w.customer_id
          AND mp.status <> 'cancelled'
          AND p.recorded_at > w.notice_delivered_at
      )
  ), counted AS (
    SELECT count(*)::integer AS total FROM valid
  ), page AS (
    SELECT v.*
    FROM valid v
    WHERE p_after_at IS NULL
      OR p_after_id IS NULL
      OR v.archive_on > v_after_date
      OR (v.archive_on = v_after_date AND v.customer_id > p_after_id)
    ORDER BY v.archive_on, v.customer_id
    LIMIT p_limit + 1
  ), page_items AS (
    SELECT * FROM page ORDER BY archive_on, customer_id LIMIT p_limit
  )
  SELECT (SELECT total FROM counted),
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
             'memberId', p.customer_id,
             'fullName', p.full_name,
             'memberCode', p.member_code,
             'siteId', p.site_id,
             'archiveOn', to_char(p.archive_on, 'YYYY-MM-DD'),
             'since', to_char(p.since_on, 'YYYY-MM-DD'),
             'reason', p.reason
           ) ORDER BY p.archive_on, p.customer_id)
           FROM page_items p
         ), '[]'::jsonb),
         (SELECT count(*) > p_limit FROM page)
  INTO v_total, v_items, v_has_more;

  RETURN jsonb_build_object(
    'state', 'ok',
    'total', v_total,
    'items', v_items,
    'hasMore', v_has_more
  );
END;
$$;

REVOKE ALL ON FUNCTION private.claim_member_auto_archive_batch(integer)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime, gymtrack_archive;
GRANT EXECUTE ON FUNCTION private.claim_member_auto_archive_batch(integer)
  TO gymtrack_archive;

REVOKE ALL ON FUNCTION private.apply_member_auto_archive_batch(jsonb)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime, gymtrack_archive;
GRANT EXECUTE ON FUNCTION private.apply_member_auto_archive_batch(jsonb)
  TO gymtrack_archive;

REVOKE ALL ON FUNCTION private.report_member_auto_archive_alert(text)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime, gymtrack_archive;
GRANT EXECUTE ON FUNCTION private.report_member_auto_archive_alert(text)
  TO gymtrack_archive;

REVOKE ALL ON FUNCTION private.requeue_member_auto_archive(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime, gymtrack_archive;
GRANT EXECUTE ON FUNCTION private.requeue_member_auto_archive(uuid, uuid[])
  TO gymtrack_runtime;

REVOKE ALL ON FUNCTION private.keep_member_from_auto_archive(uuid, uuid, date)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime, gymtrack_archive;
GRANT EXECUTE ON FUNCTION private.keep_member_from_auto_archive(uuid, uuid, date)
  TO gymtrack_runtime;

REVOKE ALL ON FUNCTION private.member_auto_archive_upcoming(uuid, integer, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime, gymtrack_archive;
GRANT EXECUTE ON FUNCTION private.member_auto_archive_upcoming(uuid, integer, timestamptz, uuid)
  TO gymtrack_runtime;

COMMIT;
