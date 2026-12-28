BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.memberships, app.membership_periods, app.payments,
  app.organization_message_texts, app.staff_role_permissions IN ACCESS EXCLUSIVE MODE;

ALTER TABLE app.memberships
  ADD CONSTRAINT memberships_org_id_key UNIQUE (organization_id, id);

ALTER TABLE app.organization_message_texts
  DROP CONSTRAINT organization_message_texts_message_check;
ALTER TABLE app.organization_message_texts
  ADD CONSTRAINT organization_message_texts_message_check
  CHECK (message IN ('welcome', 'ending', 'comeback', 'unpaid', 'receipt', 'closure'));

ALTER TABLE app.staff_role_permissions
  DROP CONSTRAINT staff_role_permissions_key_check;
ALTER TABLE app.staff_role_permissions
  ADD CONSTRAINT staff_role_permissions_key_check CHECK (permission_key IN (
    'members.read', 'members.create', 'members.update', 'members.move', 'members.archive',
    'plans.read',
    'memberships.read', 'memberships.create', 'memberships.update',
    'periods.read', 'periods.generate',
    'payments.read', 'payments.collect', 'payments.summary.read',
    'closures.manage'
  ));

CREATE TABLE app.site_closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  starts_on date NOT NULL,
  ends_on date NOT NULL,
  reason text NOT NULL,
  created_by_auth_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT site_closures_org_id_key UNIQUE (organization_id, id),
  CONSTRAINT site_closures_dates_check CHECK (ends_on >= starts_on),
  CONSTRAINT site_closures_span_check CHECK (ends_on - starts_on <= 366),
  CONSTRAINT site_closures_reason_check CHECK (length(btrim(reason)) > 0 AND char_length(reason) <= 500),
  CONSTRAINT site_closures_site_fkey FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_closures_actor_fkey FOREIGN KEY (created_by_auth_user_id)
    REFERENCES auth.users (id) ON DELETE RESTRICT
);

CREATE INDEX site_closures_org_created_idx
  ON app.site_closures (organization_id, created_at DESC, id DESC);
CREATE INDEX site_closures_site_dates_idx
  ON app.site_closures (organization_id, site_id, starts_on, ends_on);

CREATE TABLE app.site_closure_extensions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  closure_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  before_end_date date NOT NULL,
  after_end_date date NOT NULL,
  lost_days integer NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_by_auth_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  undone_by_auth_user_id uuid,
  undone_at timestamptz,
  CONSTRAINT site_closure_extensions_org_id_key UNIQUE (organization_id, id),
  CONSTRAINT site_closure_extensions_closure_membership_key
    UNIQUE (organization_id, closure_id, membership_id),
  CONSTRAINT site_closure_extensions_lost_days_check CHECK (lost_days > 0),
  CONSTRAINT site_closure_extensions_dates_check CHECK (after_end_date = before_end_date + lost_days),
  CONSTRAINT site_closure_extensions_status_check CHECK (status IN ('active', 'undone')),
  CONSTRAINT site_closure_extensions_undo_check CHECK (
    (status = 'active' AND undone_by_auth_user_id IS NULL AND undone_at IS NULL)
    OR (status = 'undone' AND undone_by_auth_user_id IS NOT NULL AND undone_at IS NOT NULL)
  ),
  CONSTRAINT site_closure_extensions_closure_fkey
    FOREIGN KEY (organization_id, closure_id)
    REFERENCES app.site_closures (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_closure_extensions_membership_fkey
    FOREIGN KEY (organization_id, membership_id)
    REFERENCES app.memberships (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_closure_extensions_customer_fkey
    FOREIGN KEY (organization_id, customer_id)
    REFERENCES app.customers (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_closure_extensions_site_fkey
    FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_closure_extensions_creator_fkey
    FOREIGN KEY (created_by_auth_user_id) REFERENCES auth.users (id) ON DELETE RESTRICT,
  CONSTRAINT site_closure_extensions_undoer_fkey
    FOREIGN KEY (undone_by_auth_user_id) REFERENCES auth.users (id) ON DELETE RESTRICT
);

CREATE INDEX site_closure_extensions_closure_idx
  ON app.site_closure_extensions (organization_id, closure_id, created_at, id);
CREATE INDEX site_closure_extensions_membership_idx
  ON app.site_closure_extensions (organization_id, membership_id, created_at, id);
CREATE INDEX site_closure_extensions_site_idx
  ON app.site_closure_extensions (organization_id, site_id, closure_id);
CREATE INDEX site_closure_extensions_active_idx
  ON app.site_closure_extensions (organization_id, closure_id, id)
  WHERE status = 'active';
CREATE INDEX memberships_site_closure_active_idx
  ON app.memberships (organization_id, site_id, start_date, end_date)
  WHERE status = 'active';

CREATE TABLE app.site_closure_extension_periods (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  extension_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  period_id uuid NOT NULL,
  before_starts_on date NOT NULL,
  before_ends_on_exclusive date NOT NULL,
  before_due_date date NOT NULL,
  after_starts_on date NOT NULL,
  after_ends_on_exclusive date NOT NULL,
  after_due_date date NOT NULL,
  CONSTRAINT site_closure_extension_periods_extension_period_key
    UNIQUE (organization_id, extension_id, period_id),
  CONSTRAINT site_closure_extension_periods_extension_fkey
    FOREIGN KEY (organization_id, extension_id)
    REFERENCES app.site_closure_extensions (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_closure_extension_periods_membership_fkey
    FOREIGN KEY (organization_id, membership_id)
    REFERENCES app.memberships (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_closure_extension_periods_period_fkey
    FOREIGN KEY (organization_id, period_id)
    REFERENCES app.membership_periods (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_closure_extension_periods_site_fkey
    FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites (organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX site_closure_extension_periods_period_idx
  ON app.site_closure_extension_periods (organization_id, period_id, id);
CREATE INDEX site_closure_extension_periods_membership_idx
  ON app.site_closure_extension_periods (organization_id, membership_id, id);
CREATE INDEX site_closure_extension_periods_site_idx
  ON app.site_closure_extension_periods (organization_id, site_id, extension_id);

CREATE TABLE app.site_closure_extension_days (
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  extension_id uuid NOT NULL,
  membership_id uuid NOT NULL,
  day date NOT NULL,
  active boolean NOT NULL DEFAULT true,
  CONSTRAINT site_closure_extension_days_pkey
    PRIMARY KEY (organization_id, extension_id, day),
  CONSTRAINT site_closure_extension_days_extension_fkey
    FOREIGN KEY (organization_id, extension_id)
    REFERENCES app.site_closure_extensions (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_closure_extension_days_membership_fkey
    FOREIGN KEY (organization_id, membership_id)
    REFERENCES app.memberships (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT site_closure_extension_days_site_fkey
    FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites (organization_id, id) ON DELETE RESTRICT
);

CREATE UNIQUE INDEX site_closure_extension_days_active_key
  ON app.site_closure_extension_days (organization_id, membership_id, day)
  WHERE active;
CREATE INDEX site_closure_extension_days_membership_idx
  ON app.site_closure_extension_days (organization_id, membership_id, active, day);
CREATE INDEX site_closure_extension_days_site_idx
  ON app.site_closure_extension_days (organization_id, site_id, day);

ALTER TABLE app.site_closures OWNER TO postgres;
ALTER TABLE app.site_closure_extensions OWNER TO postgres;
ALTER TABLE app.site_closure_extension_periods OWNER TO postgres;
ALTER TABLE app.site_closure_extension_days OWNER TO postgres;

ALTER TABLE app.site_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.site_closures FORCE ROW LEVEL SECURITY;
ALTER TABLE app.site_closure_extensions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.site_closure_extensions FORCE ROW LEVEL SECURITY;
ALTER TABLE app.site_closure_extension_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.site_closure_extension_periods FORCE ROW LEVEL SECURITY;
ALTER TABLE app.site_closure_extension_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.site_closure_extension_days FORCE ROW LEVEL SECURITY;

CREATE TRIGGER site_closures_append_only_trigger
BEFORE UPDATE OR DELETE ON app.site_closures
FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();

REVOKE ALL ON app.site_closures,
  app.site_closure_extensions,
  app.site_closure_extension_periods,
  app.site_closure_extension_days
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT ON app.site_closures,
  app.site_closure_extensions,
  app.site_closure_extension_periods,
  app.site_closure_extension_days
  TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.site_closures
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY credential_gate_business_access ON app.site_closure_extensions
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY credential_gate_business_access ON app.site_closure_extension_periods
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY credential_gate_business_access ON app.site_closure_extension_days
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY site_closures_staff_select ON app.site_closures
  FOR SELECT TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR site_id = ANY ((SELECT private.actor_permission_site_ids('{closures.manage}'::text[]))::uuid[])
  );
CREATE POLICY site_closure_extensions_staff_select ON app.site_closure_extensions
  FOR SELECT TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR site_id = ANY ((SELECT private.actor_permission_site_ids('{closures.manage}'::text[]))::uuid[])
  );
CREATE POLICY site_closure_extension_periods_staff_select ON app.site_closure_extension_periods
  FOR SELECT TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR site_id = ANY ((SELECT private.actor_permission_site_ids('{closures.manage}'::text[]))::uuid[])
  );
CREATE POLICY site_closure_extension_days_staff_select ON app.site_closure_extension_days
  FOR SELECT TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR site_id = ANY ((SELECT private.actor_permission_site_ids('{closures.manage}'::text[]))::uuid[])
  );

CREATE FUNCTION private.closure_actor_allowed(p_organization_id uuid, p_site_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN false;
  END IF;
  SELECT * INTO staff FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id AND m.auth_user_id = actor
      AND m.revoked_at IS NULL;
  IF NOT FOUND THEN RETURN false; END IF;
  IF staff.role = 'owner' THEN RETURN true; END IF;
  IF staff.custom_role_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM app.staff_role_permissions p
    WHERE p.staff_role_id = staff.custom_role_id AND p.permission_key = 'closures.manage'
  ) THEN RETURN false; END IF;
  IF p_site_id IS NULL THEN RETURN true; END IF;
  RETURN EXISTS (
    SELECT 1 FROM app.site_assignments a
    WHERE a.organization_id = p_organization_id AND a.staff_membership_id = staff.id
      AND a.site_id = p_site_id AND a.revoked_at IS NULL
  );
END;
$$;
REVOKE ALL ON FUNCTION private.closure_actor_allowed(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.closure_shifted_date(p_organization_id uuid, p_membership_id uuid, p_base_date date)
RETURNS date
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  ext record;
  shifted date := p_base_date;
  moved integer;
BEGIN
  FOR ext IN
    SELECT e.id FROM app.site_closure_extensions e
    WHERE e.organization_id = p_organization_id AND e.membership_id = p_membership_id
      AND e.status = 'active'
    ORDER BY e.created_at, e.id
  LOOP
    SELECT count(*)::integer INTO moved
    FROM app.site_closure_extension_days d
    WHERE d.organization_id = p_organization_id AND d.extension_id = ext.id
      AND d.active AND d.day < shifted;
    shifted := shifted + moved;
  END LOOP;
  RETURN shifted;
END;
$$;
REVOKE ALL ON FUNCTION private.closure_shifted_date(uuid, uuid, date)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.membership_shifted_dates(
  p_organization_id uuid,
  p_membership_id uuid,
  p_starts_on date,
  p_ends_on_exclusive date
)
RETURNS TABLE (starts_on date, ends_on_exclusive date)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
  member_site uuid;
  permissions text[];
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access()
    OR p_starts_on IS NULL OR p_ends_on_exclusive IS NULL OR p_ends_on_exclusive <= p_starts_on
  THEN RETURN; END IF;
  SELECT * INTO staff FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id AND m.auth_user_id = actor
      AND m.revoked_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT m.site_id INTO member_site FROM app.memberships m
    WHERE m.organization_id = p_organization_id AND m.id = p_membership_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF staff.role IS DISTINCT FROM 'owner' THEN
    IF staff.custom_role_id IS NULL THEN
      IF staff.role IS DISTINCT FROM 'manager' THEN RETURN; END IF;
      IF NOT EXISTS (
        SELECT 1 FROM app.site_assignments a
        WHERE a.organization_id = p_organization_id AND a.staff_membership_id = staff.id
          AND a.site_id = member_site AND a.revoked_at IS NULL
      ) THEN RETURN; END IF;
    ELSE
      permissions := ARRAY(SELECT p.permission_key FROM app.staff_role_permissions p
        WHERE p.staff_role_id = staff.custom_role_id);
      IF NOT (permissions && ARRAY[
        'memberships.read', 'memberships.update', 'periods.read', 'periods.generate'
      ]) OR NOT EXISTS (
        SELECT 1 FROM app.site_assignments a
        WHERE a.organization_id = p_organization_id AND a.staff_membership_id = staff.id
          AND a.site_id = member_site AND a.revoked_at IS NULL
      ) THEN RETURN; END IF;
    END IF;
  END IF;
  RETURN QUERY
    SELECT private.closure_shifted_date(p_organization_id, p_membership_id, p_starts_on),
      private.closure_shifted_date(p_organization_id, p_membership_id, p_ends_on_exclusive);
END;
$$;
REVOKE ALL ON FUNCTION private.membership_shifted_dates(uuid, uuid, date, date)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.membership_shifted_dates(uuid, uuid, date, date)
  TO gymtrack_runtime;

CREATE FUNCTION private.site_closure_candidate_rows(
  p_organization_id uuid,
  p_site_id uuid,
  p_starts date,
  p_ends date,
  p_closure_id uuid
)
RETURNS TABLE (
  membership_id uuid,
  customer_id uuid,
  full_name text,
  first_name text,
  phone text,
  member_code integer,
  current_end_date date,
  lost_days integer,
  new_end_date date,
  already_extended boolean,
  extension_status text,
  extension_id uuid
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH base AS (
    SELECT m.id, c.id AS customer_id, c.full_name::text, COALESCE(c.first_name, c.full_name)::text AS first_name,
      c.phone::text, c.member_code, m.end_date,
      (LEAST(p_ends, m.end_date) - GREATEST(p_starts, m.start_date) + 1)::integer AS gross_days,
      COALESCE(compensated.count, 0)::integer AS compensated_days,
      ext.id AS extension_id, ext.lost_days AS extension_lost_days,
      ext.after_end_date, ext.status::text AS extension_status
    FROM app.memberships m
    JOIN app.customers c
      ON c.organization_id = m.organization_id AND c.id = m.customer_id
    LEFT JOIN LATERAL (
      SELECT count(*)::integer AS count
      FROM app.site_closure_extension_days d
      WHERE d.organization_id = m.organization_id AND d.membership_id = m.id AND d.active
        AND d.day BETWEEN GREATEST(p_starts, m.start_date) AND LEAST(p_ends, m.end_date)
    ) AS compensated ON true
    LEFT JOIN app.site_closure_extensions ext
      ON ext.organization_id = m.organization_id AND ext.membership_id = m.id
      AND ext.closure_id = p_closure_id
    WHERE m.organization_id = p_organization_id
      AND m.site_id = p_site_id
      AND m.status = 'active'
      AND c.archived_at IS NULL
      AND m.start_date <= p_ends
      AND m.end_date >= p_starts
  )
  SELECT b.id, b.customer_id, b.full_name, b.first_name, b.phone, b.member_code, b.end_date,
    COALESCE(b.extension_lost_days, b.gross_days - b.compensated_days),
    COALESCE(b.after_end_date, (b.end_date + b.gross_days - b.compensated_days)::date),
    b.extension_id IS NOT NULL,
    b.extension_status,
    b.extension_id
  FROM base b
  WHERE b.extension_id IS NOT NULL OR b.gross_days > b.compensated_days;
$$;
REVOKE ALL ON FUNCTION private.site_closure_candidate_rows(uuid, uuid, date, date, uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE OR REPLACE FUNCTION private.sync_membership_payment_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  has_period boolean;
  end_matches boolean := false;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT EXISTS (SELECT 1 FROM app.membership_periods p
      WHERE p.organization_id = OLD.organization_id AND p.membership_id = OLD.id)
      INTO has_period;
    IF has_period AND (
      NEW.membership_plan_id IS DISTINCT FROM OLD.membership_plan_id
      OR NEW.start_date IS DISTINCT FROM OLD.start_date
      OR NEW.end_date IS DISTINCT FROM OLD.end_date
      OR NEW.price_minor IS DISTINCT FROM OLD.price_minor
      OR NEW.interval_months IS DISTINCT FROM OLD.interval_months
      OR NEW.calendar_rule_id IS DISTINCT FROM OLD.calendar_rule_id
      OR NEW.currency IS DISTINCT FROM OLD.currency
    ) THEN
      IF NEW.end_date IS DISTINCT FROM OLD.end_date
        AND NEW.membership_plan_id IS NOT DISTINCT FROM OLD.membership_plan_id
        AND NEW.start_date IS NOT DISTINCT FROM OLD.start_date
        AND NEW.price_minor IS NOT DISTINCT FROM OLD.price_minor
        AND NEW.interval_months IS NOT DISTINCT FROM OLD.interval_months
        AND NEW.calendar_rule_id IS NOT DISTINCT FROM OLD.calendar_rule_id
        AND NEW.currency IS NOT DISTINCT FROM OLD.currency
      THEN
        SELECT EXISTS (
          SELECT 1 FROM app.site_closure_extensions e
          WHERE e.organization_id = OLD.organization_id AND e.membership_id = OLD.id
            AND (
              (e.status = 'active' AND e.before_end_date = OLD.end_date AND e.after_end_date = NEW.end_date)
              OR (e.status = 'undone' AND e.after_end_date = OLD.end_date AND e.before_end_date = NEW.end_date)
            )
        ) INTO end_matches;
      END IF;
      IF NOT end_matches THEN
        RAISE EXCEPTION 'agreement has immutable coverage' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  IF TG_OP = 'INSERT' OR NEW.membership_plan_id IS DISTINCT FROM OLD.membership_plan_id THEN
    SELECT round(p.price * 100)::bigint, p.duration_months, p.calendar_rule_id, p.currency
      INTO NEW.price_minor, NEW.interval_months, NEW.calendar_rule_id, NEW.currency
    FROM app.membership_plans p
    WHERE p.organization_id = NEW.organization_id AND p.id = NEW.membership_plan_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'plan unavailable' USING ERRCODE = '23503';
    END IF;
  ELSIF TG_OP = 'UPDATE' AND (
    NEW.price_minor IS DISTINCT FROM OLD.price_minor
    OR NEW.interval_months IS DISTINCT FROM OLD.interval_months
    OR NEW.calendar_rule_id IS DISTINCT FROM OLD.calendar_rule_id
    OR NEW.currency IS DISTINCT FROM OLD.currency
  ) THEN
    RAISE EXCEPTION 'agreement snapshot is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.sync_membership_payment_snapshot()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE OR REPLACE FUNCTION private.validate_membership_period()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  agreement app.memberships%ROWTYPE;
  month_offset integer;
  base_start date;
  base_end date;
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
  month_offset := (extract(year FROM NEW.starts_on)::integer - extract(year FROM agreement.start_date)::integer) * 12
    + extract(month FROM NEW.starts_on)::integer - extract(month FROM agreement.start_date)::integer;
  IF month_offset < 0 THEN
    RAISE EXCEPTION 'coverage conflicts with agreement' USING ERRCODE = '23514';
  END IF;
  month_offset := month_offset - (month_offset % agreement.interval_months);
  LOOP
    base_start := (agreement.start_date + make_interval(months => month_offset))::date;
    base_end := (agreement.start_date + make_interval(months => month_offset + agreement.interval_months))::date;
    expected_start := private.closure_shifted_date(NEW.organization_id, NEW.membership_id, base_start);
    expected_end := private.closure_shifted_date(NEW.organization_id, NEW.membership_id, base_end);
    IF expected_start <= NEW.starts_on THEN
      IF NEW.starts_on <> expected_start
        OR NEW.ends_on_exclusive <> expected_end
        OR NEW.ends_on_exclusive > agreement.end_date + 1
        OR NEW.due_date <> NEW.starts_on
        OR NEW.price_minor <> agreement.price_minor
        OR agreement.currency <> 'MAD'
      THEN RAISE EXCEPTION 'coverage conflicts with agreement' USING ERRCODE = '23514'; END IF;
      RETURN NEW;
    END IF;
    EXIT WHEN month_offset = 0;
    month_offset := month_offset - agreement.interval_months;
  END LOOP;
  RAISE EXCEPTION 'coverage conflicts with agreement' USING ERRCODE = '23514';
END $$;

REVOKE ALL ON FUNCTION private.validate_membership_period()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

DROP FUNCTION private.payment_receipt_details(uuid, uuid[]);

CREATE FUNCTION private.payment_receipt_details(p_organization_id uuid, p_payment_ids uuid[])
RETURNS TABLE (
  payment_id uuid,
  collected_site_id uuid,
  site_name text,
  timezone text,
  member_code integer,
  full_name text,
  first_name text,
  last_name text,
  period_start date,
  period_end date
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
  permissions text[] := ARRAY[]::text[];
  site_ids uuid[];
  reads_all boolean;
  reads_members boolean;
  reads_payments boolean;
  collects boolean;
BEGIN
  IF actor IS NULL OR cardinality(p_payment_ids) > 101
    OR NOT private.credential_gate_allows_business_access()
  THEN RETURN; END IF;

  SELECT * INTO staff FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id AND m.auth_user_id = actor
      AND m.revoked_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;

  IF staff.custom_role_id IS NOT NULL THEN
    permissions := ARRAY(SELECT p.permission_key FROM app.staff_role_permissions p
      WHERE p.staff_role_id = staff.custom_role_id);
  END IF;
  site_ids := ARRAY(SELECT a.site_id FROM app.site_assignments a
    WHERE a.organization_id = p_organization_id AND a.staff_membership_id = staff.id
      AND a.revoked_at IS NULL);
  reads_all := staff.role IS NOT DISTINCT FROM 'owner';
  reads_members := reads_all OR staff.role IS NOT DISTINCT FROM 'manager'
    OR 'members.read' = ANY (permissions);
  reads_payments := staff.role IS NOT DISTINCT FROM 'manager'
    OR permissions @> ARRAY['payments.read', 'periods.read'];
  collects := 'payments.collect' = ANY (permissions);

  RETURN QUERY
    SELECT payment.id, payment.collected_site_id, site.name::text, site.timezone::text,
      CASE WHEN reads_members THEN customer.member_code END,
      CASE WHEN reads_members THEN customer.full_name::text END,
      CASE WHEN reads_members THEN COALESCE(customer.first_name, customer.full_name)::text END,
      CASE WHEN reads_members THEN COALESCE(customer.last_name, '')::text END,
      COALESCE(original.before_starts_on, period.starts_on),
      COALESCE(original.before_ends_on_exclusive, period.ends_on_exclusive) - 1
    FROM app.payments payment
    JOIN app.membership_periods period
      ON period.organization_id = payment.organization_id
      AND period.id = payment.membership_period_id
    LEFT JOIN LATERAL (
      SELECT ep.before_starts_on, ep.before_ends_on_exclusive
      FROM app.site_closure_extension_periods ep
      JOIN app.site_closure_extensions e
        ON e.organization_id = ep.organization_id AND e.id = ep.extension_id
      WHERE ep.organization_id = period.organization_id AND ep.period_id = period.id
      ORDER BY e.created_at, e.id
      LIMIT 1
    ) AS original ON true
    JOIN app.customers customer
      ON customer.organization_id = period.organization_id
      AND customer.id = period.customer_id
    JOIN app.sites site
      ON site.organization_id = payment.organization_id
      AND site.id = payment.collected_site_id
    WHERE payment.organization_id = p_organization_id
      AND payment.id = ANY (p_payment_ids)
      AND (
        reads_all
        OR (
          (payment.collected_site_id = ANY (site_ids) OR period.site_id = ANY (site_ids))
          AND (reads_payments OR (collects AND payment.recorded_by_auth_user_id = actor))
        )
      );
END;
$$;
REVOKE EXECUTE ON FUNCTION private.payment_receipt_details(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.payment_receipt_details(uuid, uuid[])
  TO gymtrack_runtime;

CREATE FUNCTION private.site_closure_message_check(
  p_organization_id uuid, p_membership_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  member app.memberships%ROWTYPE;
  customer app.customers%ROWTYPE;
BEGIN
  IF NOT private.closure_actor_allowed(p_organization_id, NULL) THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;
  SELECT * INTO member FROM app.memberships m
    WHERE m.organization_id = p_organization_id AND m.id = p_membership_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;
  IF NOT private.closure_actor_allowed(p_organization_id, member.site_id) THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;
  SELECT * INTO customer FROM app.customers c
    WHERE c.organization_id = p_organization_id AND c.id = member.customer_id;
  IF NOT FOUND OR customer.archived_at IS NOT NULL THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;
  RETURN jsonb_build_object(
    'state', 'ok',
    'phone', customer.phone::text,
    'endDate', member.end_date
  );
END;
$$;
REVOKE ALL ON FUNCTION private.site_closure_message_check(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.site_closure_message_check(uuid, uuid)
  TO gymtrack_runtime;

CREATE FUNCTION private.site_closure_preview(
  p_organization_id uuid, p_site_id uuid, p_starts date, p_ends date,
  p_limit integer DEFAULT 25, p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  org_status text;
  site_name text;
  candidate_count integer;
  candidates jsonb;
BEGIN
  IF NOT private.closure_actor_allowed(p_organization_id, p_site_id) THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;
  SELECT o.status INTO org_status FROM app.organizations o WHERE o.id = p_organization_id;
  IF org_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;
  SELECT s.name INTO site_name FROM app.sites s
    WHERE s.organization_id = p_organization_id AND s.id = p_site_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;
  IF p_starts IS NULL OR p_ends IS NULL OR p_ends < p_starts OR p_ends - p_starts > 366
    OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100
    OR p_offset IS NULL OR p_offset < 0 OR p_offset > 100000
  THEN
    RETURN jsonb_build_object('state', 'invalid');
  END IF;
  SELECT COALESCE(max(row.total_count), 0)::integer,
    COALESCE(jsonb_agg(jsonb_build_object(
      'membershipId', row.membership_id,
      'name', row.full_name,
      'memberCode', row.member_code,
      'currentEndDate', row.current_end_date,
      'lostDays', row.lost_days,
      'newEndDate', row.new_end_date
    ) ORDER BY row.full_name, row.membership_id)
      FILTER (WHERE row.rank > p_offset AND row.rank <= p_offset + p_limit), '[]'::jsonb)
  INTO candidate_count, candidates
  FROM (
    SELECT c.*, count(*) OVER () AS total_count,
      row_number() OVER (ORDER BY c.full_name, c.membership_id) AS rank
    FROM private.site_closure_candidate_rows(
      p_organization_id, p_site_id, p_starts, p_ends, NULL
    ) c
  ) row;
  RETURN jsonb_build_object(
    'state', 'ok',
    'siteId', p_site_id,
    'siteName', site_name,
    'startsOn', p_starts,
    'endsOn', p_ends,
    'closureDays', (p_ends - p_starts + 1),
    'concernedCount', candidate_count,
    'limit', p_limit,
    'offset', p_offset,
    'hasMore', candidate_count > p_offset + jsonb_array_length(candidates),
    'candidates', candidates
  );
END;
$$;
REVOKE ALL ON FUNCTION private.site_closure_preview(uuid, uuid, date, date, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.site_closure_preview(uuid, uuid, date, date, integer, integer)
  TO gymtrack_runtime;

CREATE FUNCTION private.create_site_closure(
  p_organization_id uuid, p_site_id uuid, p_starts date, p_ends date, p_reason text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  org_status text;
  reason text := btrim(COALESCE(p_reason, ''));
  closure_id uuid;
BEGIN
  IF NOT private.closure_actor_allowed(p_organization_id, p_site_id) THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));
  SELECT o.status INTO org_status FROM app.organizations o WHERE o.id = p_organization_id FOR SHARE;
  IF org_status IS DISTINCT FROM 'active' THEN RETURN jsonb_build_object('state', 'inactive'); END IF;
  IF NOT EXISTS (SELECT 1 FROM app.sites s WHERE s.organization_id = p_organization_id AND s.id = p_site_id) THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;
  IF p_starts IS NULL OR p_ends IS NULL OR p_ends < p_starts OR p_ends - p_starts > 366
    OR length(reason) = 0 OR char_length(reason) > 500 THEN
    RETURN jsonb_build_object('state', 'invalid');
  END IF;
  INSERT INTO app.site_closures(
    organization_id, site_id, starts_on, ends_on, reason, created_by_auth_user_id
  ) VALUES (
    p_organization_id, p_site_id, p_starts, p_ends, reason, actor
  ) RETURNING id INTO closure_id;
  RETURN jsonb_build_object('state', 'created', 'closureId', closure_id);
END;
$$;
REVOKE ALL ON FUNCTION private.create_site_closure(uuid, uuid, date, date, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.create_site_closure(uuid, uuid, date, date, text)
  TO gymtrack_runtime;

CREATE FUNCTION private.extend_site_closure(
  p_organization_id uuid, p_closure_id uuid, p_membership_ids uuid[] DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  closure app.site_closures%ROWTYPE;
  org_status text;
  new_extension_ids uuid[] := ARRAY[]::uuid[];
  results jsonb := '[]'::jsonb;
  already_count integer := 0;
  max_rank integer := 0;
  rank_no integer;
  changed timestamptz := clock_timestamp();
BEGIN
  IF NOT private.closure_actor_allowed(p_organization_id, NULL) THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));
  SELECT * INTO closure FROM app.site_closures c
    WHERE c.organization_id = p_organization_id AND c.id = p_closure_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;
  IF NOT private.closure_actor_allowed(p_organization_id, closure.site_id) THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;
  SELECT o.status INTO org_status FROM app.organizations o WHERE o.id = p_organization_id FOR SHARE;
  IF org_status IS DISTINCT FROM 'active' THEN RETURN jsonb_build_object('state', 'inactive'); END IF;

  SELECT count(*)::integer INTO already_count
  FROM app.site_closure_extensions e
  WHERE e.organization_id = p_organization_id AND e.closure_id = p_closure_id
    AND (p_membership_ids IS NULL OR e.membership_id = ANY (p_membership_ids));

  WITH locked AS (
    SELECT m.id, m.customer_id, m.start_date, m.end_date
    FROM app.memberships m
    JOIN app.customers c
      ON c.organization_id = m.organization_id AND c.id = m.customer_id
    WHERE m.organization_id = p_organization_id
      AND m.site_id = closure.site_id
      AND m.status = 'active'
      AND c.archived_at IS NULL
      AND m.start_date <= closure.ends_on
      AND m.end_date >= closure.starts_on
      AND (p_membership_ids IS NULL OR m.id = ANY (p_membership_ids))
      AND NOT EXISTS (
        SELECT 1 FROM app.site_closure_extensions e
        WHERE e.organization_id = p_organization_id AND e.closure_id = closure.id
          AND e.membership_id = m.id
      )
    ORDER BY m.id
    FOR UPDATE OF m
  ),
  lost AS (
    SELECT l.id AS membership_id, l.customer_id, l.end_date, d.day::date AS day
    FROM locked l
    CROSS JOIN LATERAL generate_series(
      GREATEST(closure.starts_on, l.start_date),
      LEAST(closure.ends_on, l.end_date),
      interval '1 day'
    ) AS d(day)
    WHERE NOT EXISTS (
      SELECT 1 FROM app.site_closure_extension_days ed
      WHERE ed.organization_id = p_organization_id AND ed.membership_id = l.id
        AND ed.day = d.day::date AND ed.active
    )
  ),
  computed AS (
    SELECT l.membership_id AS id, l.customer_id, l.end_date,
      count(*)::integer AS lost_days,
      array_agg(l.day ORDER BY l.day) AS lost_dates
    FROM lost l
    GROUP BY l.membership_id, l.customer_id, l.end_date
  ),
  inserted AS (
    INSERT INTO app.site_closure_extensions(
      organization_id, site_id, closure_id, customer_id, membership_id,
      before_end_date, after_end_date, lost_days, status, created_by_auth_user_id, created_at
    )
    SELECT p_organization_id, closure.site_id, closure.id, c.customer_id, c.id,
      c.end_date, c.end_date + c.lost_days, c.lost_days, 'active', actor, changed
    FROM computed c
    RETURNING id, membership_id
  ),
  inserted_days AS (
    INSERT INTO app.site_closure_extension_days(
      organization_id, site_id, extension_id, membership_id, day, active
    )
    SELECT p_organization_id, closure.site_id, i.id, i.membership_id, d.day, true
    FROM inserted i
    JOIN computed c ON c.id = i.membership_id
    CROSS JOIN LATERAL unnest(c.lost_dates) AS d(day)
  ),
  period_ledger AS (
    INSERT INTO app.site_closure_extension_periods(
      organization_id, site_id, extension_id, membership_id, period_id,
      before_starts_on, before_ends_on_exclusive, before_due_date,
      after_starts_on, after_ends_on_exclusive, after_due_date
    )
    SELECT p_organization_id, closure.site_id, i.id, i.membership_id, p.id,
      p.starts_on, p.ends_on_exclusive, p.due_date,
      p.starts_on + (count(d.day) FILTER (WHERE d.day < p.starts_on))::integer,
      p.ends_on_exclusive + (count(d.day) FILTER (WHERE d.day < p.ends_on_exclusive))::integer,
      p.due_date + (count(d.day) FILTER (WHERE d.day < p.due_date))::integer
    FROM inserted i
    JOIN computed c ON c.id = i.membership_id
    JOIN app.membership_periods p
      ON p.organization_id = p_organization_id AND p.membership_id = i.membership_id
      AND p.status <> 'cancelled'
    CROSS JOIN LATERAL unnest(c.lost_dates) AS d(day)
    GROUP BY i.id, i.membership_id, p.id, p.starts_on, p.ends_on_exclusive, p.due_date
  )
  SELECT COALESCE(array_agg(id ORDER BY id), ARRAY[]::uuid[])
  INTO new_extension_ids
  FROM inserted;

  IF cardinality(new_extension_ids) > 0 THEN
    SELECT COALESCE(max(rn), 0) INTO max_rank
    FROM (
      SELECT row_number() OVER (
        PARTITION BY ep.membership_id
        ORDER BY ep.before_starts_on DESC, ep.period_id DESC
      ) AS rn
      FROM app.site_closure_extension_periods ep
      WHERE ep.organization_id = p_organization_id
        AND ep.extension_id = ANY (new_extension_ids)
    ) ranked;

    FOR rank_no IN 1..max_rank LOOP
      UPDATE app.membership_periods p
      SET starts_on = ep.after_starts_on,
          ends_on_exclusive = ep.after_ends_on_exclusive,
          due_date = ep.after_due_date
      FROM (
        SELECT ep.*, row_number() OVER (
          PARTITION BY ep.membership_id
          ORDER BY ep.before_starts_on DESC, ep.period_id DESC
        ) AS rn
        FROM app.site_closure_extension_periods ep
        WHERE ep.organization_id = p_organization_id
          AND ep.extension_id = ANY (new_extension_ids)
      ) ep
      WHERE p.organization_id = p_organization_id
        AND p.id = ep.period_id
        AND ep.rn = rank_no
        AND (p.starts_on, p.ends_on_exclusive, p.due_date)
          IS DISTINCT FROM (ep.after_starts_on, ep.after_ends_on_exclusive, ep.after_due_date);
    END LOOP;

    UPDATE app.memberships m
    SET end_date = e.after_end_date, updated_at = changed
    FROM app.site_closure_extensions e
    WHERE e.organization_id = p_organization_id
      AND e.id = ANY (new_extension_ids)
      AND m.organization_id = e.organization_id
      AND m.id = e.membership_id;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'membershipId', e.membership_id,
      'extensionId', e.id,
      'memberId', e.customer_id,
      'name', c.full_name,
      'beforeEndDate', e.before_end_date,
      'afterEndDate', e.after_end_date,
      'lostDays', e.lost_days,
      'periods', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'periodId', ep.period_id,
          'before', jsonb_build_object(
            'startsOn', ep.before_starts_on,
            'endsOnExclusive', ep.before_ends_on_exclusive,
            'dueDate', ep.before_due_date
          ),
          'after', jsonb_build_object(
            'startsOn', ep.after_starts_on,
            'endsOnExclusive', ep.after_ends_on_exclusive,
            'dueDate', ep.after_due_date
          )
        ) ORDER BY ep.before_starts_on, ep.period_id)
        FROM app.site_closure_extension_periods ep
        WHERE ep.organization_id = e.organization_id AND ep.extension_id = e.id
      ), '[]'::jsonb)
    ) ORDER BY c.full_name, e.id), '[]'::jsonb)
    INTO results
    FROM app.site_closure_extensions e
    JOIN app.customers c
      ON c.organization_id = e.organization_id AND c.id = e.customer_id
    WHERE e.organization_id = p_organization_id
      AND e.id = ANY (new_extension_ids);
  END IF;

  RETURN jsonb_build_object(
    'state', 'ok',
    'closureId', p_closure_id,
    'extendedCount', jsonb_array_length(results),
    'alreadyExtended', already_count,
    'extended', results
  );
END;
$$;
REVOKE ALL ON FUNCTION private.extend_site_closure(uuid, uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.extend_site_closure(uuid, uuid, uuid[])
  TO gymtrack_runtime;

CREATE FUNCTION private.undo_site_closure(
  p_organization_id uuid, p_closure_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  closure app.site_closures%ROWTYPE;
  org_status text;
  eligible_ids uuid[] := ARRAY[]::uuid[];
  restored jsonb := '[]'::jsonb;
  skipped jsonb := '[]'::jsonb;
  max_rank integer := 0;
  rank_no integer;
  changed timestamptz := clock_timestamp();
BEGIN
  IF NOT private.closure_actor_allowed(p_organization_id, NULL) THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));
  SELECT * INTO closure FROM app.site_closures c
    WHERE c.organization_id = p_organization_id AND c.id = p_closure_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;
  IF NOT private.closure_actor_allowed(p_organization_id, closure.site_id) THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;
  SELECT o.status INTO org_status FROM app.organizations o WHERE o.id = p_organization_id FOR SHARE;
  IF org_status IS DISTINCT FROM 'active' THEN RETURN jsonb_build_object('state', 'inactive'); END IF;

  PERFORM 1 FROM app.site_closure_extensions e
    WHERE e.organization_id = p_organization_id AND e.closure_id = p_closure_id
      AND e.status = 'active'
    ORDER BY e.created_at, e.id
    FOR UPDATE;
  PERFORM 1 FROM app.memberships m
    WHERE m.organization_id = p_organization_id
      AND m.id IN (
        SELECT e.membership_id FROM app.site_closure_extensions e
        WHERE e.organization_id = p_organization_id AND e.closure_id = p_closure_id
          AND e.status = 'active'
      )
    ORDER BY m.id
    FOR UPDATE;

  WITH active_ext AS (
    SELECT e.*, m.status AS membership_status, m.end_date AS current_end_date
    FROM app.site_closure_extensions e
    JOIN app.memberships m
      ON m.organization_id = e.organization_id AND m.id = e.membership_id
    WHERE e.organization_id = p_organization_id AND e.closure_id = p_closure_id
      AND e.status = 'active'
  ),
  classified AS (
    SELECT ae.*,
      ae.membership_status = 'active'
      AND ae.current_end_date = ae.after_end_date
      AND NOT EXISTS (
        SELECT 1 FROM app.membership_periods p
        WHERE p.organization_id = ae.organization_id AND p.membership_id = ae.membership_id
          AND p.status <> 'cancelled'
          AND NOT EXISTS (
            SELECT 1 FROM app.site_closure_extension_periods ep
            WHERE ep.organization_id = ae.organization_id
              AND ep.extension_id = ae.id AND ep.period_id = p.id
          )
      )
      AND NOT EXISTS (
        SELECT 1 FROM app.site_closure_extension_periods ep
        WHERE ep.organization_id = ae.organization_id AND ep.extension_id = ae.id
          AND NOT EXISTS (
            SELECT 1 FROM app.membership_periods p
            WHERE p.organization_id = ep.organization_id AND p.id = ep.period_id
              AND p.membership_id = ae.membership_id AND p.status <> 'cancelled'
              AND p.starts_on = ep.after_starts_on
              AND p.ends_on_exclusive = ep.after_ends_on_exclusive
              AND p.due_date = ep.after_due_date
          )
      )
      AND NOT EXISTS (
        SELECT 1 FROM app.memberships successor
        WHERE successor.organization_id = ae.organization_id
          AND successor.customer_id = ae.customer_id
          AND successor.id <> ae.membership_id
          AND successor.start_date > ae.after_end_date
          AND successor.created_at > ae.created_at
      ) AS eligible
    FROM active_ext ae
  )
  SELECT
    COALESCE(array_agg(id ORDER BY created_at, id) FILTER (WHERE eligible), ARRAY[]::uuid[]),
    COALESCE(jsonb_agg(jsonb_build_object(
      'membershipId', membership_id,
      'memberId', customer_id,
      'extensionId', id,
      'reason', 'changed'
    ) ORDER BY created_at, id) FILTER (WHERE NOT eligible), '[]'::jsonb)
  INTO eligible_ids, skipped
  FROM classified;

  IF cardinality(eligible_ids) > 0 THEN
    UPDATE app.site_closure_extensions e
    SET status = 'undone', undone_by_auth_user_id = actor, undone_at = changed
    WHERE e.organization_id = p_organization_id
      AND e.id = ANY (eligible_ids) AND e.status = 'active';

    UPDATE app.site_closure_extension_days d
    SET active = false
    WHERE d.organization_id = p_organization_id
      AND d.extension_id = ANY (eligible_ids);

    SELECT COALESCE(max(rn), 0) INTO max_rank
    FROM (
      SELECT row_number() OVER (
        PARTITION BY ep.membership_id
        ORDER BY ep.before_starts_on, ep.period_id
      ) AS rn
      FROM app.site_closure_extension_periods ep
      WHERE ep.organization_id = p_organization_id
        AND ep.extension_id = ANY (eligible_ids)
    ) ranked;

    FOR rank_no IN 1..max_rank LOOP
      UPDATE app.membership_periods p
      SET starts_on = ep.before_starts_on,
          ends_on_exclusive = ep.before_ends_on_exclusive,
          due_date = ep.before_due_date
      FROM (
        SELECT ep.*, row_number() OVER (
          PARTITION BY ep.membership_id
          ORDER BY ep.before_starts_on, ep.period_id
        ) AS rn
        FROM app.site_closure_extension_periods ep
        WHERE ep.organization_id = p_organization_id
          AND ep.extension_id = ANY (eligible_ids)
      ) ep
      WHERE p.organization_id = p_organization_id
        AND p.id = ep.period_id
        AND ep.rn = rank_no
        AND (p.starts_on, p.ends_on_exclusive, p.due_date)
          IS DISTINCT FROM (ep.before_starts_on, ep.before_ends_on_exclusive, ep.before_due_date);
    END LOOP;

    UPDATE app.memberships m
    SET end_date = e.before_end_date, updated_at = changed
    FROM app.site_closure_extensions e
    WHERE e.organization_id = p_organization_id
      AND e.id = ANY (eligible_ids)
      AND m.organization_id = e.organization_id
      AND m.id = e.membership_id;

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'membershipId', e.membership_id,
      'extensionId', e.id,
      'memberId', e.customer_id,
      'beforeEndDate', e.before_end_date,
      'afterEndDate', e.after_end_date,
      'lostDays', e.lost_days,
      'periods', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'periodId', ep.period_id,
          'before', jsonb_build_object(
            'startsOn', ep.before_starts_on,
            'endsOnExclusive', ep.before_ends_on_exclusive,
            'dueDate', ep.before_due_date
          ),
          'after', jsonb_build_object(
            'startsOn', ep.after_starts_on,
            'endsOnExclusive', ep.after_ends_on_exclusive,
            'dueDate', ep.after_due_date
          )
        ) ORDER BY ep.before_starts_on, ep.period_id)
        FROM app.site_closure_extension_periods ep
        WHERE ep.organization_id = e.organization_id AND ep.extension_id = e.id
      ), '[]'::jsonb)
    ) ORDER BY e.created_at, e.id), '[]'::jsonb)
    INTO restored
    FROM app.site_closure_extensions e
    WHERE e.organization_id = p_organization_id
      AND e.id = ANY (eligible_ids);
  END IF;

  RETURN jsonb_build_object(
    'state', 'ok',
    'closureId', p_closure_id,
    'restoredCount', jsonb_array_length(restored),
    'skippedCount', jsonb_array_length(skipped),
    'restored', restored,
    'skipped', skipped
  );
END;
$$;
REVOKE ALL ON FUNCTION private.undo_site_closure(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.undo_site_closure(uuid, uuid)
  TO gymtrack_runtime;

CREATE FUNCTION private.site_closure_detail(
  p_organization_id uuid, p_closure_id uuid,
  p_limit integer DEFAULT 25, p_offset integer DEFAULT 0
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  closure app.site_closures%ROWTYPE;
  site_name text;
  candidate_count integer;
  active_count integer;
  undone_count integer;
  candidates jsonb;
BEGIN
  SELECT * INTO closure FROM app.site_closures c
    WHERE c.organization_id = p_organization_id AND c.id = p_closure_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;
  IF NOT private.closure_actor_allowed(p_organization_id, closure.site_id) THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100
    OR p_offset IS NULL OR p_offset < 0 OR p_offset > 100000
  THEN
    RETURN jsonb_build_object('state', 'invalid');
  END IF;
  SELECT s.name INTO site_name FROM app.sites s
    WHERE s.organization_id = p_organization_id AND s.id = closure.site_id;
  SELECT count(*) FILTER (WHERE e.status = 'active')::integer,
    count(*) FILTER (WHERE e.status = 'undone')::integer
  INTO active_count, undone_count
  FROM app.site_closure_extensions e
  WHERE e.organization_id = p_organization_id AND e.closure_id = closure.id;
  SELECT COALESCE(max(row.total_count), 0)::integer,
    COALESCE(jsonb_agg(jsonb_build_object(
      'membershipId', row.membership_id,
      'memberId', row.customer_id,
      'name', row.full_name,
      'firstName', row.first_name,
      'phone', row.phone,
      'memberCode', row.member_code,
      'currentEndDate', row.current_end_date,
      'lostDays', row.lost_days,
      'newEndDate', row.new_end_date,
      'alreadyExtended', row.already_extended,
      'extensionStatus', row.extension_status,
      'extensionId', row.extension_id
    ) ORDER BY row.full_name, row.membership_id)
      FILTER (WHERE row.rank > p_offset AND row.rank <= p_offset + p_limit), '[]'::jsonb)
  INTO candidate_count, candidates
  FROM (
    SELECT c.*, count(*) OVER () AS total_count,
      row_number() OVER (ORDER BY c.full_name, c.membership_id) AS rank
    FROM private.site_closure_candidate_rows(
      p_organization_id, closure.site_id, closure.starts_on, closure.ends_on, closure.id
    ) c
  ) row;
  RETURN jsonb_build_object(
    'state', 'ok',
    'closure', jsonb_build_object(
      'id', closure.id,
      'organizationId', closure.organization_id,
      'siteId', closure.site_id,
      'siteName', site_name,
      'startsOn', closure.starts_on,
      'endsOn', closure.ends_on,
      'reason', closure.reason,
      'createdAt', to_char(closure.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'createdByAuthUserId', closure.created_by_auth_user_id
    ),
    'closureDays', (closure.ends_on - closure.starts_on + 1),
    'concernedCount', candidate_count,
    'limit', p_limit,
    'offset', p_offset,
    'hasMore', candidate_count > p_offset + jsonb_array_length(candidates),
    'activeExtensionCount', active_count,
    'undoneExtensionCount', undone_count,
    'candidates', candidates
  );
END;
$$;
REVOKE ALL ON FUNCTION private.site_closure_detail(uuid, uuid, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.site_closure_detail(uuid, uuid, integer, integer)
  TO gymtrack_runtime;

COMMIT;
