BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.member_import_drafts ADD COLUMN prepared boolean NOT NULL DEFAULT false;

CREATE TABLE private.prepared_member_imports (
  draft_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES app.organizations (id) ON DELETE RESTRICT,
  site_id uuid NOT NULL,
  prepared_by_auth_user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  prepared_by_label text NOT NULL,
  total_rows integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  outcome text,
  answered_at timestamptz,
  source_deleted_at timestamptz,
  source_deleted_by_label text,
  CONSTRAINT prepared_member_imports_site_fkey FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT prepared_member_imports_outcome_check
    CHECK (outcome IN ('confirmed', 'refused', 'expired', 'withdrawn')),
  CONSTRAINT prepared_member_imports_answered_check CHECK ((outcome IS NULL) = (answered_at IS NULL)),
  CONSTRAINT prepared_member_imports_source_check CHECK (
    (source_deleted_at IS NULL) = (source_deleted_by_label IS NULL)
    AND (source_deleted_at IS NULL OR outcome IS NOT NULL)
  )
);

CREATE UNIQUE INDEX prepared_member_imports_waiting_key
  ON private.prepared_member_imports (organization_id) WHERE outcome IS NULL;
CREATE INDEX prepared_member_imports_organization_idx
  ON private.prepared_member_imports (organization_id, created_at DESC);
CREATE INDEX prepared_member_imports_expiry_idx
  ON private.prepared_member_imports (expires_at) WHERE outcome IS NULL;

ALTER TABLE private.prepared_member_imports OWNER TO postgres;
ALTER TABLE private.prepared_member_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.prepared_member_imports FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.prepared_member_imports
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.track_prepared_member_import()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  answer text := CASE
    WHEN TG_OP = 'UPDATE' THEN 'confirmed'
    WHEN OLD.expires_at <= now() THEN 'expired'
    ELSE 'refused'
  END;
BEGIN
  UPDATE private.prepared_member_imports
  SET outcome = answer, answered_at = now()
  WHERE draft_id = OLD.id AND outcome IS NULL;
  IF FOUND THEN
    INSERT INTO private.platform_notifications (auth_user_id, event_key, message, link)
    SELECT admin.auth_user_id, 'member_import.answered:' || OLD.id,
      CASE answer
        WHEN 'confirmed' THEN 'The owner confirmed the import for '
        WHEN 'refused' THEN 'The owner refused the import for '
        ELSE 'The owner did not answer the import for '
      END || btrim(left(organization.name, 80)) || '. Delete the source file within 24 hours.',
      '/admin/organizations/' || organization.id || '/import'
    FROM private.platform_admins admin
    CROSS JOIN app.organizations organization
    WHERE admin.revoked_at IS NULL AND organization.id = OLD.organization_id
    ON CONFLICT ON CONSTRAINT platform_notifications_event_key DO NOTHING;
  END IF;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION private.track_prepared_member_import()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER member_import_drafts_prepared_confirmed
AFTER UPDATE OF status ON app.member_import_drafts
FOR EACH ROW WHEN (OLD.prepared AND OLD.status = 'draft' AND NEW.status = 'importing')
EXECUTE FUNCTION private.track_prepared_member_import();

CREATE TRIGGER member_import_drafts_prepared_deleted
AFTER DELETE ON app.member_import_drafts
FOR EACH ROW WHEN (OLD.prepared AND OLD.status = 'draft')
EXECUTE FUNCTION private.track_prepared_member_import();

CREATE FUNCTION private.insert_member_import_rows(p_organization_id uuid, p_draft_id uuid, p_rows jsonb)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog
AS $$
  WITH plan_counts AS (
    SELECT lower(btrim(plan.name)) AS plan_key, count(*)::int AS n
    FROM app.membership_plans plan
    WHERE plan.organization_id = p_organization_id AND plan.is_active
    GROUP BY lower(btrim(plan.name))
  )
  INSERT INTO app.member_import_rows (
    organization_id, draft_id, row_number, full_name, phone, unreadable_phone, email,
    unreadable_email, plan_name, end_date, unreadable_end_date, state, error_codes,
    duplicate_matches, selected, was_corrected
  )
  SELECT p_organization_id, p_draft_id, input.row_number, input.full_name,
    input.phone, input.unreadable_phone, input.email, input.unreadable_email,
    input.plan_name, input.end_date, input.unreadable_end_date,
    CASE WHEN input.end_date IS NOT NULL AND COALESCE(plan_counts.n, 0) <> 1 THEN 'error' ELSE input.state END,
    input.error_codes || CASE WHEN input.end_date IS NOT NULL AND COALESCE(plan_counts.n, 0) <> 1
      THEN '[{"field":"planName","code":"PLAN_REQUIRED"}]'::jsonb ELSE '[]'::jsonb END, '[]'::jsonb, false, false
  FROM jsonb_to_recordset(p_rows) AS input(
    row_number integer, full_name varchar(201), phone varchar(30),
    unreadable_phone varchar(1000), email varchar(255), unreadable_email varchar(1000),
    plan_name varchar(151), end_date date, unreadable_end_date varchar(1000),
    state text, error_codes jsonb
  )
  LEFT JOIN plan_counts ON plan_counts.plan_key = lower(btrim(input.plan_name))
$$;

CREATE FUNCTION private.refresh_member_import_rows(p_organization_id uuid, p_draft_id uuid, p_row_ids uuid[])
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = pg_catalog
SET plan_cache_mode = force_custom_plan
AS $$
#variable_conflict use_column
BEGIN
  IF p_row_ids IS NULL OR cardinality(p_row_ids) > 50 THEN
    PERFORM set_config('enable_nestloop', 'off', true), set_config('jit', 'off', true);
  END IF;

  WITH targets AS (
    SELECT id, phone, name_key, state, error_codes
    FROM app.member_import_rows
    WHERE organization_id = p_organization_id
      AND draft_id = p_draft_id
      AND (p_row_ids IS NULL OR id = ANY (p_row_ids))
  ), eligible AS (
    SELECT * FROM targets
    WHERE state <> 'skipped' AND error_codes = '[]'::jsonb
  ), draft_eligible AS (
    SELECT id, row_number, full_name, phone, name_key
    FROM app.member_import_rows
    WHERE organization_id = p_organization_id
      AND draft_id = p_draft_id
      AND state <> 'skipped'
      AND error_codes = '[]'::jsonb
  ), draft_phone_candidates AS MATERIALIZED (
    SELECT ranked.id, ranked.row_number, ranked.full_name, ranked.phone
    FROM (
      SELECT candidate.id, candidate.row_number, candidate.full_name, candidate.phone,
        row_number() OVER (
          PARTITION BY candidate.phone
          ORDER BY candidate.row_number ASC
        ) AS place
      FROM draft_eligible candidate
      WHERE candidate.phone IS NOT NULL
    ) ranked
    WHERE ranked.place <= 6
  ), draft_name_candidates AS MATERIALIZED (
    SELECT ranked.id, ranked.row_number, ranked.full_name, ranked.phone, ranked.name_key
    FROM (
      SELECT candidate.id, candidate.row_number, candidate.full_name, candidate.phone,
        candidate.name_key,
        row_number() OVER (
          PARTITION BY candidate.name_key
          ORDER BY candidate.row_number ASC
        ) AS place
      FROM draft_eligible candidate
      WHERE candidate.name_key IS NOT NULL
    ) ranked
    WHERE ranked.place <= 6
  ), gym_customers AS MATERIALIZED (
    SELECT customer.id, customer.member_code, customer.full_name, customer.first_name,
      customer.last_name, customer.site_id, site.name AS site_name, customer.archived_at,
      customer.phone, customer.created_at, customer.search_key
    FROM app.customers customer
    JOIN app.sites site
      ON site.organization_id = customer.organization_id AND site.id = customer.site_id
    WHERE customer.organization_id = p_organization_id
  ), target_phones AS MATERIALIZED (
    SELECT DISTINCT phone
    FROM eligible
    WHERE phone IS NOT NULL
  ), target_name_keys AS MATERIALIZED (
    SELECT DISTINCT name_key FROM eligible WHERE name_key IS NOT NULL
  ), customer_phone_candidates AS MATERIALIZED (
    SELECT ranked.id, ranked.phone
    FROM (
      SELECT customer.id, customer.phone,
        row_number() OVER (
          PARTITION BY customer.phone
          ORDER BY customer.created_at DESC, customer.id DESC
        ) AS place
      FROM gym_customers customer
      WHERE customer.phone IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM target_phones
          WHERE target_phones.phone = customer.phone
        )
    ) ranked
    WHERE ranked.place <= 6
  ), customer_forms AS MATERIALIZED (
    SELECT DISTINCT split.customer_id, E'\n' || split.form || E'\n' AS form_key
    FROM (
      SELECT customer.id AS customer_id,
        pg_catalog.unnest(pg_catalog.string_to_array(customer.search_key, E'\n')) AS form
      FROM gym_customers customer
    ) split
    WHERE split.form <> ''
  ), matched_customer_forms AS MATERIALIZED (
    SELECT ranked.name_key, ranked.customer_id
    FROM (
      SELECT keys.name_key, forms.customer_id,
        row_number() OVER (
          PARTITION BY keys.name_key
          ORDER BY customer.created_at DESC, customer.id DESC
        ) AS place
      FROM target_name_keys keys
      JOIN customer_forms forms ON forms.form_key = keys.name_key
      JOIN gym_customers customer ON customer.id = forms.customer_id
    ) ranked
    WHERE ranked.place <= 6
  ), phone_pairs AS (
    SELECT target.id AS target_id, customer.id AS customer_id
    FROM eligible target
    JOIN customer_phone_candidates customer
      ON target.phone IS NOT NULL AND customer.phone = target.phone
  ), name_pairs AS (
    SELECT target.id AS target_id, matched.customer_id
    FROM eligible target
    JOIN matched_customer_forms matched ON matched.name_key = target.name_key
  ), member_pair_flags AS (
    SELECT target_id, customer_id,
      bool_or(by_phone) AS same_phone, bool_or(by_name) AS same_name
    FROM (
      SELECT target_id, customer_id, true AS by_phone, false AS by_name FROM phone_pairs
      UNION ALL
      SELECT target_id, customer_id, false, true FROM name_pairs
    ) AS pairs
    GROUP BY target_id, customer_id
  ), ranked_members AS (
    SELECT flags.target_id, customer.*, flags.same_phone, flags.same_name,
      row_number() OVER (
        PARTITION BY flags.target_id
        ORDER BY flags.same_phone DESC, customer.created_at DESC, customer.id DESC
      ) AS place
    FROM member_pair_flags flags
    JOIN gym_customers customer ON customer.id = flags.customer_id
  ), limited_members AS MATERIALIZED (
    SELECT * FROM ranked_members WHERE place <= 5
  ), member_matches AS MATERIALIZED (
    SELECT target.id AS row_id,
      COALESCE(jsonb_agg(jsonb_build_object(
        'kind', 'member', 'id', found.id, 'memberCode', found.member_code::text,
        'fullName', found.full_name, 'firstName', COALESCE(found.first_name, found.full_name),
        'lastName', COALESCE(found.last_name, ''), 'siteId', found.site_id,
        'siteName', found.site_name, 'samePhone', found.same_phone, 'sameName', found.same_name,
        'archived', found.archived_at IS NOT NULL, 'membershipEndDate', (
          SELECT max(membership.end_date)::text FROM app.memberships membership
          WHERE membership.organization_id = p_organization_id
            AND membership.site_id = found.site_id
            AND membership.customer_id = found.id
            AND membership.status <> 'cancelled'
        )
      ) ORDER BY found.place) FILTER (WHERE found.id IS NOT NULL), '[]'::jsonb) AS matches
    FROM eligible target
    LEFT JOIN limited_members found ON found.target_id = target.id
    GROUP BY target.id
  ), phone_row_pairs AS (
    SELECT target.id AS target_id, other.id AS other_id
    FROM eligible target
    JOIN draft_phone_candidates other
      ON other.id <> target.id
        AND target.phone IS NOT NULL
        AND other.phone = target.phone
  ), name_row_pairs AS (
    SELECT target.id AS target_id, other.id AS other_id
    FROM eligible target
    JOIN draft_name_candidates other
      ON other.id <> target.id
        AND target.name_key IS NOT NULL
        AND other.name_key = target.name_key
  ), row_pair_flags AS (
    SELECT target_id, other_id,
      bool_or(by_phone) AS same_phone, bool_or(by_name) AS same_name
    FROM (
      SELECT target_id, other_id, true AS by_phone, false AS by_name FROM phone_row_pairs
      UNION ALL
      SELECT target_id, other_id, false, true FROM name_row_pairs
    ) AS pairs
    GROUP BY target_id, other_id
  ), ranked_rows AS (
    SELECT flags.target_id, other.id, other.row_number, other.full_name, other.phone,
      flags.same_phone, flags.same_name,
      row_number() OVER (
        PARTITION BY flags.target_id
        ORDER BY flags.same_phone DESC, other.row_number
      ) AS place
    FROM row_pair_flags flags
    JOIN draft_eligible other ON other.id = flags.other_id
  ), limited_rows AS MATERIALIZED (
    SELECT * FROM ranked_rows WHERE place <= 5
  ), row_matches AS MATERIALIZED (
    SELECT target.id AS row_id,
      COALESCE(jsonb_agg(jsonb_build_object(
        'kind', 'row', 'rowNumber', found.row_number, 'fullName', found.full_name,
        'phone', found.phone, 'samePhone', found.same_phone, 'sameName', found.same_name
      ) ORDER BY found.same_phone DESC, found.row_number)
      FILTER (WHERE found.id IS NOT NULL), '[]'::jsonb) AS matches
    FROM eligible target
    LEFT JOIN limited_rows found ON found.target_id = target.id
    GROUP BY target.id
  ), combined AS (
    SELECT target.id AS row_id,
      COALESCE(member.matches, '[]'::jsonb) || COALESCE(row_match.matches, '[]'::jsonb) AS matches
    FROM targets target
    LEFT JOIN member_matches member ON member.row_id = target.id
    LEFT JOIN row_matches row_match ON row_match.row_id = target.id
  )
  UPDATE app.member_import_rows target_row
  SET duplicate_matches = CASE
        WHEN target_row.state = 'skipped' OR target_row.error_codes <> '[]'::jsonb THEN '[]'::jsonb
        ELSE combined.matches
      END,
      state = CASE
        WHEN target_row.state = 'skipped' THEN 'skipped'
        WHEN target_row.error_codes <> '[]'::jsonb THEN 'error'
        WHEN jsonb_array_length(combined.matches) > 0 THEN 'duplicate'
        ELSE 'ready'
      END,
      selected = CASE
        WHEN target_row.state = 'skipped' OR target_row.error_codes <> '[]'::jsonb
          OR jsonb_array_length(combined.matches) > 0 THEN false
        ELSE target_row.selected
      END,
      updated_at = now()
  FROM combined
  WHERE target_row.id = combined.row_id
    AND target_row.organization_id = p_organization_id
    AND target_row.draft_id = p_draft_id;
END
$$;

CREATE FUNCTION private.prepare_member_import(
  p_organization_id uuid, p_site_id uuid, p_rows jsonb, p_prepared_by_label text
) RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  owner_id uuid;
  new_draft uuid;
  deadline timestamptz := now() + interval '7 days';
  free_places integer;
  counts jsonb;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() OR NOT private.actor_is_platform_admin() THEN
    RAISE EXCEPTION 'Prepared import refused' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  IF NOT EXISTS (
    SELECT 1 FROM app.sites WHERE organization_id = p_organization_id AND id = p_site_id
  ) THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;
  SELECT staff.auth_user_id INTO owner_id
  FROM app.staff_memberships staff
  JOIN app.organizations organization ON organization.id = staff.organization_id AND organization.status = 'active'
  WHERE staff.organization_id = p_organization_id AND staff.role = 'owner' AND staff.revoked_at IS NULL;
  IF owner_id IS NULL THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;

  DELETE FROM app.member_import_drafts
  WHERE organization_id = p_organization_id AND prepared AND status = 'draft' AND expires_at <= now();
  IF EXISTS (
    SELECT 1 FROM private.prepared_member_imports
    WHERE organization_id = p_organization_id AND outcome IS NULL
  ) THEN
    RETURN jsonb_build_object('state', 'waiting');
  END IF;

  INSERT INTO app.member_import_drafts (
    organization_id, site_id, created_by_auth_user_id, total_rows, saved_on_purpose, expires_at, prepared
  ) VALUES (
    p_organization_id, p_site_id, owner_id, jsonb_array_length(p_rows), true, deadline, true
  ) RETURNING id INTO new_draft;
  INSERT INTO private.prepared_member_imports (
    draft_id, organization_id, site_id, prepared_by_auth_user_id, prepared_by_label, total_rows, expires_at
  ) VALUES (
    new_draft, p_organization_id, p_site_id, actor, p_prepared_by_label, jsonb_array_length(p_rows), deadline
  );
  PERFORM private.insert_member_import_rows(p_organization_id, new_draft, p_rows);
  PERFORM private.refresh_member_import_rows(p_organization_id, new_draft, NULL);

  SELECT private.organization_member_limit(p_organization_id) - count(*) INTO free_places
  FROM app.customers WHERE organization_id = p_organization_id AND archived_at IS NULL;
  SELECT jsonb_build_object(
    'total', count(*),
    'ready', count(*) FILTER (WHERE state = 'ready'),
    'duplicate', count(*) FILTER (WHERE state = 'duplicate'),
    'error', count(*) FILTER (WHERE state = 'error')
  ) INTO counts
  FROM app.member_import_rows WHERE draft_id = new_draft;
  IF free_places IS NULL OR (counts ->> 'ready')::int <= free_places THEN
    UPDATE app.member_import_rows SET selected = true, updated_at = now()
    WHERE draft_id = new_draft AND state = 'ready';
  END IF;
  INSERT INTO private.audit_events (
    id, actor_auth_user_id, event_type, organization_id, resource_type, resource_id,
    metadata, history_category, site_id
  ) VALUES (
    gen_random_uuid(), actor, 'member_import.prepared', p_organization_id, 'member_import', new_draft,
    jsonb_build_object(
      'totalRows', counts -> 'total', 'readyRows', counts -> 'ready', 'duplicateRows', counts -> 'duplicate',
      'errorRows', counts -> 'error', 'skippedRows', 0, 'correctedRows', 0
    ), 'member', p_site_id
  );

  RETURN jsonb_build_object(
    'state', 'prepared',
    'id', new_draft,
    'expiresAt', to_char(deadline AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'lastDay', (SELECT to_char(deadline AT TIME ZONE timezone, 'DD/MM/YYYY') FROM app.organizations WHERE id = p_organization_id),
    'counts', counts,
    'freePlaces', CASE WHEN free_places IS NOT NULL THEN greatest(free_places, 0) END,
    'errors', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('rowNumber', wrong.row_number, 'codes', wrong.error_codes) ORDER BY wrong.row_number)
      FROM (
        SELECT row_number, error_codes FROM app.member_import_rows
        WHERE draft_id = new_draft AND state = 'error'
        ORDER BY row_number LIMIT 100
      ) AS wrong
    ), '[]'::jsonb)
  );
END
$$;

CREATE FUNCTION private.prepared_member_import_page(p_organization_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF NOT private.credential_gate_allows_business_access() OR NOT private.actor_is_platform_admin() THEN
    RAISE EXCEPTION 'Prepared import refused' USING ERRCODE = '42501';
  END IF;
  DELETE FROM app.member_import_drafts
  WHERE status = 'draft' AND id IN (
    SELECT late.draft_id FROM private.prepared_member_imports late
    WHERE late.outcome IS NULL AND late.expires_at <= now()
    ORDER BY late.expires_at LIMIT 50
  );
  RETURN (
    SELECT jsonb_build_object(
      'organization', jsonb_build_object('id', organization.id, 'name', organization.name, 'status', organization.status),
      'owner', (
        SELECT jsonb_build_object('name', staff.display_name, 'email', staff.contact_email, 'phone', organization.phone)
        FROM app.staff_memberships staff
        WHERE staff.organization_id = organization.id AND staff.role = 'owner' AND staff.revoked_at IS NULL
      ),
      'sites', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', site.id, 'name', site.name) ORDER BY site.name, site.id)
        FROM app.sites site WHERE site.organization_id = organization.id
      ), '[]'::jsonb),
      'items', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', recent.draft_id, 'siteName', recent.site_name, 'preparedBy', recent.prepared_by_label,
          'totalRows', recent.total_rows, 'state', COALESCE(recent.outcome, 'waiting'),
          'createdAt', to_char(recent.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'expiresAt', to_char(recent.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'answeredAt', to_char(recent.answered_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'sourceDeletedAt', to_char(recent.source_deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
          'sourceDeletedBy', recent.source_deleted_by_label
        ) ORDER BY recent.created_at DESC, recent.draft_id DESC)
        FROM (
          SELECT prepared.*, site.name AS site_name
          FROM private.prepared_member_imports prepared
          JOIN app.sites site ON site.organization_id = prepared.organization_id AND site.id = prepared.site_id
          WHERE prepared.organization_id = organization.id
          ORDER BY (prepared.source_deleted_at IS NULL) DESC, prepared.created_at DESC, prepared.draft_id DESC
          LIMIT 20
        ) AS recent
      ), '[]'::jsonb)
    )
    FROM app.organizations organization WHERE organization.id = p_organization_id
  );
END
$$;

CREATE FUNCTION private.close_prepared_member_import(
  p_organization_id uuid, p_draft_id uuid, p_action text, p_actor_label text
) RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  prepared private.prepared_member_imports;
BEGIN
  IF NOT private.credential_gate_allows_business_access() OR NOT private.actor_is_platform_admin() THEN
    RAISE EXCEPTION 'Prepared import refused' USING ERRCODE = '42501';
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('withdraw', 'source_deleted') THEN
    RAISE EXCEPTION 'Unknown action' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM app.member_import_drafts
  WHERE organization_id = p_organization_id AND id = p_draft_id FOR UPDATE;
  SELECT * INTO prepared FROM private.prepared_member_imports
  WHERE organization_id = p_organization_id AND draft_id = p_draft_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF p_action = 'withdraw' THEN
    IF prepared.outcome = 'withdrawn' THEN
      RETURN 'unchanged';
    ELSIF prepared.outcome IS NOT NULL THEN
      RETURN 'conflict';
    END IF;
    UPDATE private.prepared_member_imports SET outcome = 'withdrawn', answered_at = now() WHERE draft_id = p_draft_id;
    DELETE FROM app.member_import_drafts
    WHERE organization_id = p_organization_id AND id = p_draft_id AND status = 'draft';
    DELETE FROM app.staff_notifications
    WHERE organization_id = p_organization_id AND event_key = 'member_import.prepared:' || p_draft_id;
    RETURN 'changed';
  END IF;

  IF prepared.outcome IS NULL THEN
    RETURN 'conflict';
  ELSIF prepared.source_deleted_at IS NOT NULL THEN
    RETURN 'unchanged';
  END IF;
  UPDATE private.prepared_member_imports
  SET source_deleted_at = now(), source_deleted_by_label = p_actor_label
  WHERE draft_id = p_draft_id;
  RETURN 'changed';
END
$$;

REVOKE ALL ON FUNCTION
  private.insert_member_import_rows(uuid, uuid, jsonb),
  private.refresh_member_import_rows(uuid, uuid, uuid[]),
  private.prepare_member_import(uuid, uuid, jsonb, text),
  private.prepared_member_import_page(uuid),
  private.close_prepared_member_import(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION
  private.insert_member_import_rows(uuid, uuid, jsonb),
  private.refresh_member_import_rows(uuid, uuid, uuid[]),
  private.prepare_member_import(uuid, uuid, jsonb, text),
  private.prepared_member_import_page(uuid),
  private.close_prepared_member_import(uuid, uuid, text, text)
  TO gymtrack_runtime;

COMMIT;
