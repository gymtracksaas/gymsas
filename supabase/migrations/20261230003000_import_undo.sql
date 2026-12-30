BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.customers
  ADD COLUMN import_draft_id uuid,
  ADD CONSTRAINT customers_import_draft_fkey
    FOREIGN KEY (organization_id, import_draft_id)
    REFERENCES app.member_import_drafts (organization_id, id) ON DELETE RESTRICT;

CREATE INDEX customers_import_draft_idx
  ON app.customers (organization_id, import_draft_id, member_code)
  WHERE import_draft_id IS NOT NULL;

GRANT INSERT (import_draft_id) ON app.customers TO gymtrack_runtime;

ALTER TABLE app.member_import_drafts
  ADD COLUMN last_saved_at timestamptz,
  ADD COLUMN undo_started_at timestamptz,
  ADD COLUMN undone_at timestamptz,
  ADD COLUMN undo_removed_count integer NOT NULL DEFAULT 0,
  ADD COLUMN undo_kept_count integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT member_import_drafts_undo_removed_count_check CHECK (undo_removed_count >= 0),
  ADD CONSTRAINT member_import_drafts_undo_kept_count_check CHECK (undo_kept_count >= 0),
  ADD CONSTRAINT member_import_drafts_undo_started_check CHECK (undone_at IS NULL OR undo_started_at IS NOT NULL);

CREATE INDEX member_reminders_membership_idx
  ON app.member_reminders (membership_id)
  WHERE membership_id IS NOT NULL;

CREATE FUNCTION private.import_undo_members(
  p_organization_id uuid,
  p_draft_id uuid,
  p_customer_ids uuid[]
) RETURNS TABLE (
  customer_id uuid,
  member_code integer,
  full_name text,
  saved_at timestamptz,
  reason text
)
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT c.id, c.member_code, c.full_name::text, c.created_at,
    CASE
      WHEN EXISTS (
        SELECT 1 FROM app.membership_periods p
        WHERE p.organization_id = p_organization_id
          AND p.customer_id = c.id
      ) OR EXISTS (
        SELECT 1 FROM app.membership_periods p
        JOIN app.payments pay
          ON pay.organization_id = p.organization_id AND pay.membership_period_id = p.id
        WHERE p.organization_id = p_organization_id
          AND p.customer_id = c.id
      ) THEN 'payment'
      WHEN c.archived_at IS NOT NULL OR EXISTS (
        SELECT 1 FROM app.member_archive_events a
        WHERE a.organization_id = p_organization_id
          AND a.customer_id = c.id
      ) THEN 'archive'
      WHEN EXISTS (
        SELECT 1 FROM app.member_site_moves m
        WHERE m.organization_id = p_organization_id
          AND m.customer_id = c.id
      ) THEN 'move'
      WHEN EXISTS (
        SELECT 1 FROM app.member_reminders r
        WHERE r.organization_id = p_organization_id
          AND r.customer_id = c.id
      ) THEN 'message'
      WHEN EXISTS (
        SELECT 1 FROM app.site_closure_extensions e
        WHERE e.organization_id = p_organization_id
          AND e.customer_id = c.id
      ) THEN 'group'
      WHEN c.updated_at <> c.created_at
        OR c.photo_version IS NOT NULL
        OR EXISTS (
          SELECT 1 FROM private.audit_events a
          WHERE a.organization_id = p_organization_id
            AND a.member_id = c.id
            AND a.history_category IS NOT NULL
        )
        OR EXISTS (
          SELECT 1 FROM app.memberships m
          WHERE m.organization_id = p_organization_id
            AND m.customer_id = c.id
            AND NOT (
              m.imported_from_file
              AND m.status = 'active'
              AND m.updated_at = m.created_at
            )
        )
        OR EXISTS (
          SELECT 1 FROM app.memberships m
          WHERE m.organization_id = p_organization_id
            AND m.customer_id = c.id
            AND m.imported_from_file
            AND m.status = 'active'
            AND m.updated_at = m.created_at
          OFFSET 1
        )
      THEN 'edit'
    END
  FROM app.customers c
  WHERE c.organization_id = p_organization_id
    AND c.import_draft_id = p_draft_id
    AND (p_customer_ids IS NULL OR c.id = ANY (p_customer_ids))
  ORDER BY c.member_code
$$;

REVOKE ALL ON FUNCTION private.import_undo_members(uuid, uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.import_undo_preview(
  p_organization_id uuid,
  p_draft_id uuid,
  p_group text,
  p_after integer
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  owner_live boolean;
  organization_status text;
  draft app.member_import_drafts%ROWTYPE;
  preview_state text;
  kept_count integer;
  removable_count integer;
  kept_by_reason jsonb;
  members_json jsonb;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id
      AND m.auth_user_id = actor
      AND m.role = 'owner'
      AND m.revoked_at IS NULL
  ) INTO owner_live;
  IF NOT owner_live THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  SELECT * INTO draft FROM app.member_import_drafts d
    WHERE d.organization_id = p_organization_id
      AND d.id = p_draft_id
      AND d.created_by_auth_user_id = actor
      AND d.status IN ('importing', 'imported')
      AND d.confirmed_at IS NOT NULL;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  SELECT o.status INTO organization_status FROM app.organizations o
    WHERE o.id = p_organization_id;
  IF organization_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;

  IF draft.undone_at IS NOT NULL THEN
    preview_state := 'done';
  ELSIF draft.last_saved_at IS NULL
    OR least(draft.last_saved_at + interval '24 hours', draft.confirmed_at + interval '192 hours') <= statement_timestamp()
  THEN
    RETURN jsonb_build_object('state', 'expired');
  ELSIF draft.undo_started_at IS NOT NULL THEN
    preview_state := 'started';
  ELSE
    preview_state := 'available';
  END IF;

  WITH evaluated AS MATERIALIZED (
    SELECT * FROM private.import_undo_members(p_organization_id, p_draft_id, NULL)
  ), counted AS (
    SELECT
      (count(*) FILTER (WHERE reason IS NOT NULL))::integer AS kept,
      (count(*) FILTER (WHERE reason IS NULL))::integer AS removable,
      jsonb_build_object(
        'payment', (count(*) FILTER (WHERE reason = 'payment'))::integer,
        'archive', (count(*) FILTER (WHERE reason = 'archive'))::integer,
        'move', (count(*) FILTER (WHERE reason = 'move'))::integer,
        'message', (count(*) FILTER (WHERE reason = 'message'))::integer,
        'group', (count(*) FILTER (WHERE reason = 'group'))::integer,
        'edit', (count(*) FILTER (WHERE reason = 'edit'))::integer
      ) AS kept_by_reason
    FROM evaluated
  ), page AS (
    SELECT member_code, full_name, saved_at, reason
    FROM evaluated
    WHERE member_code > p_after
      AND (
        (p_group = 'kept' AND reason IS NOT NULL)
        OR (p_group = 'removable' AND reason IS NULL)
      )
    ORDER BY member_code
    LIMIT 51
  )
  SELECT counted.kept, counted.removable, counted.kept_by_reason,
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'memberCode', page.member_code,
        'fullName', page.full_name,
        'savedAt', to_char(page.saved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'reason', page.reason
      ) ORDER BY page.member_code)
      FROM page
    ), '[]'::jsonb)
  INTO kept_count, removable_count, kept_by_reason, members_json
  FROM counted;

  RETURN jsonb_build_object(
    'state', preview_state,
    'removable', removable_count,
    'kept', kept_count,
    'keptByReason', kept_by_reason,
    'members', members_json
  );
END;
$$;

REVOKE ALL ON FUNCTION private.import_undo_preview(uuid, uuid, text, integer)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.import_undo_preview(uuid, uuid, text, integer)
  TO gymtrack_runtime;

CREATE FUNCTION private.undo_member_import_group(
  p_organization_id uuid,
  p_draft_id uuid,
  p_after integer
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
  organization_status text;
  draft app.member_import_drafts%ROWTYPE;
  deadline_at timestamptz;
  locked_count integer;
  last_code integer;
  customer_ids uuid[];
  removable_ids uuid[];
  removed integer := 0;
  removed_total integer;
  kept_count integer;
  result_snapshot jsonb;
  free_places_json jsonb;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230031));

  SELECT * INTO staff FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id
      AND m.auth_user_id = actor
      AND m.revoked_at IS NULL
    FOR SHARE;
  IF NOT FOUND OR staff.role IS DISTINCT FROM 'owner' THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  SELECT o.status INTO organization_status FROM app.organizations o
    WHERE o.id = p_organization_id
    FOR SHARE;
  IF organization_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;

  SELECT * INTO draft FROM app.member_import_drafts d
    WHERE d.organization_id = p_organization_id
      AND d.id = p_draft_id
    FOR UPDATE;
  IF NOT FOUND
    OR draft.created_by_auth_user_id IS DISTINCT FROM actor
    OR draft.status NOT IN ('importing', 'imported')
    OR draft.confirmed_at IS NULL
  THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  IF draft.undone_at IS NOT NULL THEN
    SELECT jsonb_build_object(
      'id', d.id,
      'siteId', d.site_id,
      'siteName', s.name,
      'status', d.status,
      'confirmedAt', to_char(d.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'expiresAt', to_char((d.confirmed_at + interval '7 days') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'expired', (d.confirmed_at IS NOT NULL AND d.confirmed_at <= now() - interval '7 days'),
      'running', false,
      'undoState', 'done',
      'undoDeadline', NULL::text,
      'undoRemoved', d.undo_removed_count,
      'undoKept', d.undo_kept_count,
      'previewCounts', d.preview_counts,
      'importedCount', d.imported_count,
      'refusedCount', d.refused_count,
      'skippedCount', d.skipped_count,
      'waitingCount', d.waiting_count,
      'refusedCsvAvailable', false
    )
    INTO result_snapshot
    FROM app.member_import_drafts d
    JOIN app.sites s ON s.organization_id = d.organization_id AND s.id = d.site_id
    WHERE d.organization_id = p_organization_id AND d.id = p_draft_id;

    SELECT jsonb_build_object(
      'memberLimit', subscription.member_limit,
      'membersUsed', COALESCE(
        subscription.members_used,
        (SELECT count(*)::int FROM app.customers customer
          WHERE customer.organization_id = p_organization_id AND customer.archived_at IS NULL)
      )
    )
    INTO free_places_json
    FROM (SELECT 1) single
    LEFT JOIN LATERAL (
      SELECT member_limit, members_used
      FROM private.owner_gym_subscription(p_organization_id)
      LIMIT 1
    ) subscription ON true;

    RETURN jsonb_build_object(
      'state', 'done',
      'removed', draft.undo_removed_count,
      'kept', draft.undo_kept_count,
      'finished', false,
      'snapshot', result_snapshot,
      'freePlaces', free_places_json
    );
  END IF;

  IF draft.run_lease_until > now() THEN
    RETURN jsonb_build_object('state', 'running');
  END IF;

  IF draft.last_saved_at IS NULL THEN
    RETURN jsonb_build_object('state', 'expired');
  END IF;
  deadline_at := least(draft.last_saved_at + interval '24 hours', draft.confirmed_at + interval '192 hours');
  IF deadline_at <= statement_timestamp() THEN
    RETURN jsonb_build_object('state', 'expired');
  END IF;

  IF draft.undo_started_at IS NULL THEN
    DELETE FROM app.member_import_rows r
      WHERE r.organization_id = p_organization_id AND r.draft_id = p_draft_id;
    UPDATE app.member_import_drafts d
      SET status = 'imported', waiting_count = 0,
        run_token = NULL, run_lease_until = NULL,
        undo_started_at = now(), updated_at = now()
      WHERE d.organization_id = p_organization_id AND d.id = p_draft_id;
  END IF;

  WITH locked AS (
    SELECT c.id, c.member_code
    FROM app.customers c
    WHERE c.organization_id = p_organization_id
      AND c.import_draft_id = p_draft_id
      AND c.member_code > p_after
    ORDER BY c.member_code
    LIMIT 200
    FOR UPDATE
  )
  SELECT (count(*))::integer, max(member_code),
    COALESCE(array_agg(id ORDER BY member_code), ARRAY[]::uuid[])
  INTO locked_count, last_code, customer_ids
  FROM locked;

  SELECT COALESCE(array_agg(customer_id), ARRAY[]::uuid[]) INTO removable_ids
  FROM private.import_undo_members(p_organization_id, p_draft_id, customer_ids)
  WHERE reason IS NULL;

  IF cardinality(removable_ids) > 0 THEN
    DELETE FROM app.memberships m
      WHERE m.organization_id = p_organization_id AND m.customer_id = ANY (removable_ids);
    DELETE FROM app.customers c
      WHERE c.organization_id = p_organization_id AND c.id = ANY (removable_ids);
    GET DIAGNOSTICS removed = ROW_COUNT;
  END IF;

  IF removed > 0 THEN
    WITH removed_text AS (
      SELECT ARRAY(SELECT unnest(removable_ids)::text) AS ids
    ), targets AS (
      SELECT r.id, r.duplicate_matches
      FROM app.member_import_rows r
      JOIN app.member_import_drafts d
        ON d.organization_id = r.organization_id AND d.id = r.draft_id
      CROSS JOIN removed_text x
      WHERE r.organization_id = p_organization_id
        AND d.status = 'draft'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(r.duplicate_matches) item
          WHERE item->>'kind' = 'member' AND item->>'id' = ANY (x.ids)
        )
    ), cleaned AS (
      SELECT t.id,
        COALESCE(jsonb_agg(item.value ORDER BY item.ordinality) FILTER (
          WHERE NOT (item.value->>'kind' = 'member' AND item.value->>'id' = ANY (x.ids))
        ), '[]'::jsonb) AS matches
      FROM targets t
      CROSS JOIN removed_text x
      CROSS JOIN LATERAL jsonb_array_elements(t.duplicate_matches)
        WITH ORDINALITY AS item(value, ordinality)
      GROUP BY t.id
    )
    UPDATE app.member_import_rows target
      SET duplicate_matches = cleaned.matches,
        state = CASE
          WHEN target.state = 'duplicate' AND jsonb_array_length(cleaned.matches) = 0 THEN 'ready'
          ELSE target.state
        END,
        updated_at = now()
      FROM cleaned
      WHERE target.organization_id = p_organization_id AND target.id = cleaned.id;
  END IF;

  removed_total := draft.undo_removed_count + removed;

  IF locked_count < 200 THEN
    SELECT (count(*))::integer INTO kept_count FROM app.customers c
      WHERE c.organization_id = p_organization_id AND c.import_draft_id = p_draft_id;
    UPDATE app.member_import_drafts d
      SET undo_removed_count = removed_total,
        undo_kept_count = kept_count,
        undone_at = now(),
        updated_at = now()
      WHERE d.organization_id = p_organization_id AND d.id = p_draft_id;

    SELECT jsonb_build_object(
      'id', d.id,
      'siteId', d.site_id,
      'siteName', s.name,
      'status', d.status,
      'confirmedAt', to_char(d.confirmed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'expiresAt', to_char((d.confirmed_at + interval '7 days') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'expired', (d.confirmed_at IS NOT NULL AND d.confirmed_at <= now() - interval '7 days'),
      'running', false,
      'undoState', 'done',
      'undoDeadline', NULL::text,
      'undoRemoved', d.undo_removed_count,
      'undoKept', d.undo_kept_count,
      'previewCounts', d.preview_counts,
      'importedCount', d.imported_count,
      'refusedCount', d.refused_count,
      'skippedCount', d.skipped_count,
      'waitingCount', d.waiting_count,
      'refusedCsvAvailable', false
    )
    INTO result_snapshot
    FROM app.member_import_drafts d
    JOIN app.sites s ON s.organization_id = d.organization_id AND s.id = d.site_id
    WHERE d.organization_id = p_organization_id AND d.id = p_draft_id;

    SELECT jsonb_build_object(
      'memberLimit', subscription.member_limit,
      'membersUsed', COALESCE(
        subscription.members_used,
        (SELECT count(*)::int FROM app.customers customer
          WHERE customer.organization_id = p_organization_id AND customer.archived_at IS NULL)
      )
    )
    INTO free_places_json
    FROM (SELECT 1) single
    LEFT JOIN LATERAL (
      SELECT member_limit, members_used
      FROM private.owner_gym_subscription(p_organization_id)
      LIMIT 1
    ) subscription ON true;

    RETURN jsonb_build_object(
      'state', 'done',
      'removed', removed_total,
      'kept', kept_count,
      'finished', true,
      'snapshot', result_snapshot,
      'freePlaces', free_places_json
    );
  END IF;

  UPDATE app.member_import_drafts d
    SET undo_removed_count = removed_total, updated_at = now()
    WHERE d.organization_id = p_organization_id AND d.id = p_draft_id;
  RETURN jsonb_build_object('state', 'continue', 'lastCode', last_code);
END;
$$;

REVOKE ALL ON FUNCTION private.undo_member_import_group(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.undo_member_import_group(uuid, uuid, integer)
  TO gymtrack_runtime;

COMMIT;
