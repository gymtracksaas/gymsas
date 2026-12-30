BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.coverage_batch_members(
  p_organization_id uuid,
  p_member_ids uuid[]
) RETURNS TABLE (
  customer_id uuid,
  member_code integer,
  full_name text,
  site_id uuid,
  local_date date,
  reason text,
  covered_until date
)
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  WITH requested AS (
    SELECT DISTINCT requested_id AS id
    FROM unnest(p_member_ids) AS requested_id
  )
  SELECT
    c.id AS customer_id,
    c.member_code,
    c.full_name::text AS full_name,
    c.site_id,
    clock.local_date,
    CASE
      WHEN c.archived_at IS NOT NULL THEN 'archived'
      WHEN c.status <> 'active' THEN 'inactive'
      WHEN covered.covered_until IS NOT NULL THEN 'covered'
    END AS reason,
    CASE
      WHEN c.archived_at IS NULL AND c.status = 'active' THEN covered.covered_until
    END AS covered_until
  FROM requested
  JOIN app.customers c
    ON c.organization_id = p_organization_id
   AND c.id = requested.id
  JOIN app.sites s
    ON s.organization_id = c.organization_id
   AND s.id = c.site_id
  CROSS JOIN LATERAL (
    SELECT (now() AT TIME ZONE s.timezone)::date AS local_date
  ) clock
  LEFT JOIN LATERAL (
    SELECT max(chain.until_date) AS covered_until
    FROM (
      SELECT m.end_date AS until_date
      FROM app.memberships m
      WHERE m.organization_id = p_organization_id
        AND m.customer_id = c.id
        AND m.status <> 'cancelled'
        AND m.end_date >= clock.local_date
      UNION ALL
      SELECT (p.ends_on_exclusive - 1) AS until_date
      FROM app.membership_periods p
      WHERE p.organization_id = p_organization_id
        AND p.customer_id = c.id
        AND p.status <> 'cancelled'
        AND p.ends_on_exclusive > clock.local_date
    ) chain
  ) covered ON true
  ORDER BY c.member_code, c.id
$$;

CREATE FUNCTION private.preview_coverage_batch(
  p_organization_id uuid,
  p_plan_id uuid,
  p_end_date date,
  p_member_ids uuid[]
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
  plan_record app.membership_plans%ROWTYPE;
  selected_count integer;
  found_count integer;
  end_date_passed boolean;
  protected_members jsonb;
  change_ids jsonb;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id
      AND m.auth_user_id = actor
      AND m.role = 'owner'
      AND m.revoked_at IS NULL
  ) INTO owner_live;
  IF NOT owner_live THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  SELECT o.status INTO organization_status FROM app.organizations o
    WHERE o.id = p_organization_id;
  IF organization_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;

  SELECT * INTO plan_record FROM app.membership_plans p
    WHERE p.organization_id = p_organization_id AND p.id = p_plan_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;
  IF NOT plan_record.is_active THEN
    RETURN jsonb_build_object('state', 'plan_inactive');
  END IF;

  IF p_end_date IS NULL THEN
    RETURN jsonb_build_object('state', 'invalid');
  END IF;

  SELECT count(*)::integer INTO selected_count
  FROM (
    SELECT DISTINCT requested_id AS id
    FROM unnest(p_member_ids) AS requested_id
  ) ids
  WHERE ids.id IS NOT NULL;
  IF selected_count = 0 OR selected_count > 500 THEN
    RETURN jsonb_build_object('state', 'invalid');
  END IF;

  WITH members AS MATERIALIZED (
    SELECT * FROM private.coverage_batch_members(p_organization_id, p_member_ids)
  ), stats AS (
    SELECT
      count(*)::integer AS found,
      COALESCE(bool_or(m.reason IS NULL AND p_end_date < m.local_date), false) AS past_date,
      COALESCE(jsonb_agg(jsonb_build_object(
        'id', m.customer_id,
        'memberCode', m.member_code::text,
        'fullName', m.full_name,
        'siteId', m.site_id,
        'reason', m.reason,
        'coveredUntil', m.covered_until
      ) ORDER BY m.member_code, m.customer_id) FILTER (WHERE m.reason IS NOT NULL), '[]'::jsonb) AS protected,
      COALESCE(jsonb_agg(m.customer_id ORDER BY m.member_code, m.customer_id)
        FILTER (WHERE m.reason IS NULL), '[]'::jsonb) AS changes
    FROM members m
  )
  SELECT stats.found, stats.past_date, stats.protected, stats.changes
  INTO found_count, end_date_passed, protected_members, change_ids
  FROM stats;

  IF end_date_passed THEN
    RETURN jsonb_build_object('state', 'past_date');
  END IF;

  RETURN jsonb_build_object(
    'state', 'ready',
    'selected', selected_count,
    'change', change_ids,
    'protected', protected_members,
    'missing', selected_count - found_count,
    'plan', jsonb_build_object('id', plan_record.id, 'name', plan_record.name),
    'endDate', p_end_date
  );
END;
$$;

CREATE FUNCTION private.assign_coverage_batch(
  p_organization_id uuid,
  p_plan_id uuid,
  p_end_date date,
  p_member_ids uuid[]
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
  organization_status text;
  plan_record app.membership_plans%ROWTYPE;
  selected_count integer;
  found_count integer;
  end_date_passed boolean;
  protected_members jsonb;
  change_ids jsonb;
  inserted_count integer;
  shared_site_id uuid;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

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

  SELECT * INTO plan_record FROM app.membership_plans p
    WHERE p.organization_id = p_organization_id AND p.id = p_plan_id
    FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;
  IF NOT plan_record.is_active THEN
    RETURN jsonb_build_object('state', 'plan_inactive');
  END IF;

  IF p_end_date IS NULL THEN
    RETURN jsonb_build_object('state', 'invalid');
  END IF;

  SELECT count(*)::integer INTO selected_count
  FROM (
    SELECT DISTINCT requested_id AS id
    FROM unnest(p_member_ids) AS requested_id
  ) ids
  WHERE ids.id IS NOT NULL;
  IF selected_count = 0 OR selected_count > 500 THEN
    RETURN jsonb_build_object('state', 'invalid');
  END IF;

  WITH members AS MATERIALIZED (
    SELECT * FROM private.coverage_batch_members(p_organization_id, p_member_ids)
  ), stats AS (
    SELECT
      count(*)::integer AS found,
      COALESCE(bool_or(m.reason IS NULL AND p_end_date < m.local_date), false) AS past_date,
      COALESCE(jsonb_agg(jsonb_build_object(
        'id', m.customer_id,
        'memberCode', m.member_code::text,
        'fullName', m.full_name,
        'siteId', m.site_id,
        'reason', m.reason,
        'coveredUntil', m.covered_until
      ) ORDER BY m.member_code, m.customer_id) FILTER (WHERE m.reason IS NOT NULL), '[]'::jsonb) AS protected,
      COALESCE(jsonb_agg(m.customer_id ORDER BY m.member_code, m.customer_id)
        FILTER (WHERE m.reason IS NULL), '[]'::jsonb) AS changes
    FROM members m
  )
  SELECT stats.found, stats.past_date, stats.protected, stats.changes
  INTO found_count, end_date_passed, protected_members, change_ids
  FROM stats;

  IF end_date_passed THEN
    RETURN jsonb_build_object('state', 'past_date');
  END IF;

  IF found_count <> selected_count OR jsonb_array_length(protected_members) > 0 THEN
    RETURN jsonb_build_object(
      'state', 'changed',
      'change', change_ids,
      'protected', protected_members,
      'missing', selected_count - found_count
    );
  END IF;

  WITH inserted AS (
    INSERT INTO app.memberships (
      organization_id,
      site_id,
      customer_id,
      membership_plan_id,
      start_date,
      end_date,
      status,
      imported_from_file
    )
    SELECT
      p_organization_id,
      m.site_id,
      m.customer_id,
      p_plan_id,
      m.local_date,
      p_end_date,
      'active',
      true
    FROM private.coverage_batch_members(p_organization_id, p_member_ids) m
    WHERE m.reason IS NULL
    RETURNING site_id
  )
  SELECT
    count(*)::integer,
    CASE WHEN count(DISTINCT site_id) = 1 THEN (array_agg(site_id))[1] END
  INTO inserted_count, shared_site_id
  FROM inserted;

  RETURN jsonb_build_object(
    'state', 'assigned',
    'count', inserted_count,
    'planName', plan_record.name,
    'siteId', shared_site_id
  );
END;
$$;

REVOKE ALL ON FUNCTION private.coverage_batch_members(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
REVOKE ALL ON FUNCTION private.preview_coverage_batch(uuid, uuid, date, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
REVOKE ALL ON FUNCTION private.assign_coverage_batch(uuid, uuid, date, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.preview_coverage_batch(uuid, uuid, date, uuid[])
  TO gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.assign_coverage_batch(uuid, uuid, date, uuid[])
  TO gymtrack_runtime;

COMMIT;
