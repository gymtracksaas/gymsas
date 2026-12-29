BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.memberships ADD COLUMN imported_from_file boolean NOT NULL DEFAULT false;

CREATE FUNCTION private.record_imported_coverage(
  p_organization_id uuid,
  p_draft_id uuid,
  p_row_ids uuid[]
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
  inserted_count integer;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RAISE EXCEPTION 'Imported coverage is forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO staff FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id AND m.auth_user_id = actor
      AND m.revoked_at IS NULL
    FOR SHARE;
  IF NOT FOUND OR staff.role IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Imported coverage is forbidden' USING ERRCODE = '42501';
  END IF;

  WITH requested AS (
    SELECT DISTINCT lower(btrim(r.plan_name)) AS plan_key
    FROM app.member_import_rows r
    JOIN app.member_import_drafts d
      ON d.organization_id = r.organization_id AND d.id = r.draft_id
    WHERE r.organization_id = p_organization_id
      AND r.draft_id = p_draft_id
      AND r.id = ANY (p_row_ids)
      AND r.outcome = 'imported'
      AND r.end_date IS NOT NULL
      AND d.organization_id = p_organization_id
      AND d.id = p_draft_id
      AND d.status = 'importing'
  ), plans AS (
    SELECT lower(btrim(p.name)) AS plan_key, (array_agg(p.id))[1] AS plan_id
    FROM app.membership_plans p
    JOIN requested ON requested.plan_key = lower(btrim(p.name))
    WHERE p.organization_id = p_organization_id AND p.is_active
    GROUP BY lower(btrim(p.name))
    HAVING count(*) = 1
  )
  INSERT INTO app.memberships (
    organization_id, site_id, customer_id, membership_plan_id,
    start_date, end_date, status, imported_from_file
  )
  SELECT r.organization_id, c.site_id, c.id, plans.plan_id,
    least((now() AT TIME ZONE s.timezone)::date, r.end_date), r.end_date, 'active', true
  FROM app.member_import_rows r
  JOIN app.member_import_drafts d
    ON d.organization_id = r.organization_id AND d.id = r.draft_id
  JOIN app.customers c
    ON c.organization_id = r.organization_id AND c.id = r.customer_id
   AND c.site_id = d.site_id
   AND c.created_at = transaction_timestamp()
  JOIN app.sites s
    ON s.organization_id = d.organization_id AND s.id = d.site_id
  JOIN plans ON plans.plan_key = lower(btrim(r.plan_name))
  WHERE r.organization_id = p_organization_id
    AND r.draft_id = p_draft_id
    AND r.id = ANY (p_row_ids)
    AND r.outcome = 'imported'
    AND r.end_date IS NOT NULL
    AND d.organization_id = p_organization_id
    AND d.id = p_draft_id
    AND d.status = 'importing'
    AND NOT EXISTS (
      SELECT 1 FROM app.memberships m
      WHERE m.organization_id = r.organization_id AND m.customer_id = c.id
    );
  GET DIAGNOSTICS inserted_count = ROW_COUNT;
  RETURN inserted_count;
END;
$$;

REVOKE ALL ON FUNCTION private.record_imported_coverage(uuid, uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.record_imported_coverage(uuid, uuid, uuid[])
  TO gymtrack_runtime;

CREATE FUNCTION private.correct_imported_coverage(
  p_organization_id uuid,
  p_membership_id uuid,
  p_expected_end_date date,
  p_end_date date
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
  organization_status text;
  agreement app.memberships%ROWTYPE;
  customer_archived_at timestamptz;
  site_timezone text;
  new_start date;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  SELECT * INTO staff FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id AND m.auth_user_id = actor
      AND m.revoked_at IS NULL
    FOR SHARE;
  IF NOT FOUND OR staff.role IS DISTINCT FROM 'owner' THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  SELECT o.status INTO organization_status FROM app.organizations o
    WHERE o.id = p_organization_id FOR SHARE;
  IF organization_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;

  SELECT * INTO agreement FROM app.memberships m
    WHERE m.organization_id = p_organization_id AND m.id = p_membership_id
    FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;

  SELECT c.archived_at INTO customer_archived_at FROM app.customers c
    WHERE c.organization_id = p_organization_id AND c.id = agreement.customer_id;
  IF customer_archived_at IS NOT NULL THEN
    RETURN jsonb_build_object('state', 'archived');
  END IF;

  IF NOT agreement.imported_from_file
    OR agreement.status <> 'active'
    OR p_expected_end_date IS NULL
    OR p_end_date IS NULL
    OR agreement.end_date <> p_expected_end_date
    OR p_end_date = agreement.end_date
  THEN
    RETURN jsonb_build_object('state', 'conflict');
  END IF;

  SELECT s.timezone INTO site_timezone FROM app.sites s
    WHERE s.organization_id = p_organization_id AND s.id = agreement.site_id;
  new_start := least((agreement.created_at AT TIME ZONE site_timezone)::date, p_end_date);

  IF EXISTS (
    SELECT 1 FROM app.memberships m
    WHERE m.organization_id = p_organization_id
      AND m.customer_id = agreement.customer_id
      AND m.id <> p_membership_id
      AND m.status <> 'cancelled'
      AND m.start_date <= p_end_date
      AND m.end_date >= new_start
  ) THEN
    RETURN jsonb_build_object('state', 'overlap');
  END IF;

  UPDATE app.memberships m
  SET start_date = new_start, end_date = p_end_date, updated_at = clock_timestamp()
  WHERE m.organization_id = p_organization_id AND m.id = p_membership_id;

  RETURN jsonb_build_object(
    'state', 'corrected',
    'previousEndDate', agreement.end_date,
    'endDate', p_end_date
  );
END;
$$;

REVOKE ALL ON FUNCTION private.correct_imported_coverage(uuid, uuid, date, date)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.correct_imported_coverage(uuid, uuid, date, date)
  TO gymtrack_runtime;

CREATE FUNCTION private.guard_imported_membership() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF current_user = 'gymtrack_runtime'
    AND (NEW.start_date, NEW.end_date, NEW.membership_plan_id)
      IS DISTINCT FROM (OLD.start_date, OLD.end_date, OLD.membership_plan_id)
  THEN
    RAISE EXCEPTION 'Imported membership requires an owner correction' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.guard_imported_membership()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER guard_imported_membership
BEFORE UPDATE OF start_date, end_date, membership_plan_id ON app.memberships
FOR EACH ROW WHEN (OLD.imported_from_file)
EXECUTE FUNCTION private.guard_imported_membership();

CREATE OR REPLACE FUNCTION private.validate_membership_period()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  agreement app.memberships%ROWTYPE;
  month_offset integer;
  expected_start date;
  expected_end date;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.origin := CASE
      WHEN NEW.status = 'exempt' OR NEW.exempt_reason IS NOT NULL OR NEW.price_minor = 0 THEN 'free'
      ELSE 'unpaid'
    END;
    NEW.cancelled_at := NULL;
    NEW.cancelled_by_auth_user_id := NULL;
    NEW.cancel_reason := NULL;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.site_id IS DISTINCT FROM OLD.site_id
      AND to_jsonb(NEW) - 'site_id' = to_jsonb(OLD) - 'site_id'
    THEN RETURN NEW; END IF;

    IF NEW.origin IS DISTINCT FROM OLD.origin
      AND OLD.origin = 'unpaid' AND NEW.origin = 'collected'
      AND to_jsonb(NEW) - 'origin' = to_jsonb(OLD) - 'origin'
      AND EXISTS (
        SELECT 1 FROM app.payments p
        WHERE p.organization_id = OLD.organization_id AND p.membership_period_id = OLD.id
          AND p.recorded_at = OLD.created_at
          AND NOT EXISTS (
            SELECT 1 FROM app.payments e
            WHERE e.organization_id = OLD.organization_id
              AND e.membership_period_id = OLD.id
              AND (e.recorded_at, e.id) < (p.recorded_at, p.id)
          )
      )
    THEN RETURN NEW; END IF;

    IF OLD.status = 'expected' AND NEW.status = 'cancelled'
      AND NEW.cancelled_at IS NOT NULL
      AND NEW.cancelled_by_auth_user_id IS NOT NULL
      AND NEW.cancel_reason IS NOT NULL AND length(btrim(NEW.cancel_reason)) > 0
      AND to_jsonb(NEW) - ARRAY['status', 'cancelled_at', 'cancelled_by_auth_user_id', 'cancel_reason']
        = to_jsonb(OLD) - ARRAY['status', 'cancelled_at', 'cancelled_by_auth_user_id', 'cancel_reason']
      AND NOT EXISTS (
        SELECT 1 FROM app.period_settlements s
        WHERE s.organization_id = OLD.organization_id AND s.membership_period_id = OLD.id
      )
    THEN RETURN NEW; END IF;

    IF NEW.starts_on IS DISTINCT FROM OLD.starts_on
      OR NEW.ends_on_exclusive IS DISTINCT FROM OLD.ends_on_exclusive
      OR NEW.due_date IS DISTINCT FROM OLD.due_date
    THEN
      IF to_jsonb(NEW) - ARRAY['starts_on', 'ends_on_exclusive', 'due_date']
          = to_jsonb(OLD) - ARRAY['starts_on', 'ends_on_exclusive', 'due_date']
        AND EXISTS (
          SELECT 1 FROM app.site_closure_extension_periods ep
          JOIN app.site_closure_extensions e
            ON e.organization_id = ep.organization_id AND e.id = ep.extension_id
          WHERE ep.organization_id = OLD.organization_id AND ep.period_id = OLD.id
            AND ep.before_starts_on = OLD.starts_on
            AND ep.before_ends_on_exclusive = OLD.ends_on_exclusive
            AND ep.before_due_date = OLD.due_date
            AND ep.after_starts_on = NEW.starts_on
            AND ep.after_ends_on_exclusive = NEW.ends_on_exclusive
            AND ep.after_due_date = NEW.due_date
            AND e.status = 'active'
        )
      THEN RETURN NEW; END IF;
      IF to_jsonb(NEW) - ARRAY['starts_on', 'ends_on_exclusive', 'due_date']
          = to_jsonb(OLD) - ARRAY['starts_on', 'ends_on_exclusive', 'due_date']
        AND EXISTS (
          SELECT 1 FROM app.site_closure_extension_periods ep
          JOIN app.site_closure_extensions e
            ON e.organization_id = ep.organization_id AND e.id = ep.extension_id
          WHERE ep.organization_id = OLD.organization_id AND ep.period_id = OLD.id
            AND ep.after_starts_on = OLD.starts_on
            AND ep.after_ends_on_exclusive = OLD.ends_on_exclusive
            AND ep.after_due_date = OLD.due_date
            AND ep.before_starts_on = NEW.starts_on
            AND ep.before_ends_on_exclusive = NEW.ends_on_exclusive
            AND ep.before_due_date = NEW.due_date
            AND e.status = 'undone'
        )
      THEN RETURN NEW; END IF;
    END IF;

    RAISE EXCEPTION 'receipt coverage is immutable' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM app.payments p
      WHERE p.organization_id = OLD.organization_id AND p.membership_period_id = OLD.id) THEN
      RAISE EXCEPTION 'receipt coverage is immutable' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  SELECT * INTO agreement FROM app.memberships m
  WHERE m.organization_id = NEW.organization_id AND m.site_id = NEW.site_id
    AND m.customer_id = NEW.customer_id AND m.id = NEW.membership_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'agreement unavailable' USING ERRCODE = '23503'; END IF;
  IF agreement.imported_from_file THEN
    RAISE EXCEPTION 'Imported agreement cannot be billed' USING ERRCODE = '23514';
  END IF;
  month_offset := (extract(year FROM NEW.starts_on)::integer - extract(year FROM agreement.start_date)::integer) * 12
    + extract(month FROM NEW.starts_on)::integer - extract(month FROM agreement.start_date)::integer;
  IF month_offset < 0 THEN
    RAISE EXCEPTION 'coverage conflicts with agreement' USING ERRCODE = '23514';
  END IF;
  SELECT d.starts_on, d.ends_on_exclusive INTO expected_start, expected_end
  FROM private.membership_shifted_dates(
    NEW.organization_id, NEW.membership_id, 0, agreement.interval_months
  ) d;
  IF NOT FOUND THEN
    IF month_offset % agreement.interval_months <> 0 THEN
      RAISE EXCEPTION 'coverage conflicts with agreement' USING ERRCODE = '23514';
    END IF;
    expected_start := (agreement.start_date + make_interval(months => month_offset))::date;
    expected_end := (agreement.start_date
      + make_interval(months => month_offset + agreement.interval_months))::date;
  ELSE
    month_offset := month_offset - (month_offset % agreement.interval_months)
      + agreement.interval_months;
    LOOP
      SELECT d.starts_on, d.ends_on_exclusive INTO expected_start, expected_end
      FROM private.membership_shifted_dates(
        NEW.organization_id, NEW.membership_id,
        month_offset, month_offset + agreement.interval_months
      ) d;
      EXIT WHEN month_offset = 0 OR expected_start <= NEW.starts_on;
      month_offset := month_offset - agreement.interval_months;
    END LOOP;
  END IF;
  IF NEW.starts_on <> expected_start
    OR NEW.ends_on_exclusive <> expected_end
    OR NEW.ends_on_exclusive > agreement.end_date + 1
    OR NEW.due_date <> NEW.starts_on
    OR NEW.price_minor <> agreement.price_minor
    OR agreement.currency <> 'MAD'
  THEN RAISE EXCEPTION 'coverage conflicts with agreement' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION private.validate_membership_period()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

COMMIT;
