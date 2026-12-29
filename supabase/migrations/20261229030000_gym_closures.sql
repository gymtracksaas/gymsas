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
  before_start_date date NOT NULL,
  after_start_date date NOT NULL,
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
  CONSTRAINT site_closure_extensions_lost_days_check CHECK (lost_days >= 0),
  CONSTRAINT site_closure_extensions_dates_check CHECK (
    after_start_date >= before_start_date
    AND after_end_date >= after_start_date
    AND after_end_date = before_end_date + (after_start_date - before_start_date) + lost_days
    AND (lost_days > 0 OR after_start_date > before_start_date)
  ),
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
CREATE INDEX memberships_customer_chain_idx
  ON app.memberships (organization_id, customer_id, start_date, id)
  WHERE status <> 'cancelled';
CREATE INDEX membership_periods_customer_dates_idx
  ON app.membership_periods (organization_id, customer_id, starts_on, ends_on_exclusive)
  WHERE status <> 'cancelled';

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
    SELECT e.id, (e.after_start_date - e.before_start_date)::integer AS move_days
    FROM app.site_closure_extensions e
    WHERE e.organization_id = p_organization_id AND e.membership_id = p_membership_id
      AND e.status = 'active'
    ORDER BY e.created_at, e.id
  LOOP
    SELECT count(*)::integer INTO moved
    FROM app.site_closure_extension_days d
    WHERE d.organization_id = p_organization_id AND d.extension_id = ext.id
      AND d.active AND d.day < shifted;
    shifted := shifted + ext.move_days + moved;
  END LOOP;
  RETURN shifted;
END;
$$;
REVOKE ALL ON FUNCTION private.closure_shifted_date(uuid, uuid, date)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.membership_shifted_dates(
  p_organization_id uuid,
  p_membership_id uuid,
  p_start_months integer,
  p_end_months integer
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
  member_start date;
  permissions text[];
  move_days integer;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access()
    OR p_start_months IS NULL OR p_end_months IS NULL
    OR p_start_months < 0 OR p_end_months <= p_start_months
  THEN RETURN; END IF;
  SELECT * INTO staff FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id AND m.auth_user_id = actor
      AND m.revoked_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT m.site_id, m.start_date INTO member_site, member_start FROM app.memberships m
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
  SELECT sum((e.after_start_date - e.before_start_date)::integer)::integer
    INTO move_days
  FROM app.site_closure_extensions e
  WHERE e.organization_id = p_organization_id AND e.membership_id = p_membership_id
    AND e.status = 'active';
  IF move_days IS NULL THEN RETURN; END IF;
  RETURN QUERY
    SELECT private.closure_shifted_date(
        p_organization_id, p_membership_id,
        (member_start - move_days + make_interval(months => p_start_months))::date
      ),
      private.closure_shifted_date(
        p_organization_id, p_membership_id,
        (member_start - move_days + make_interval(months => p_end_months))::date
      );
END;
$$;
REVOKE ALL ON FUNCTION private.membership_shifted_dates(uuid, uuid, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.membership_shifted_dates(uuid, uuid, integer, integer)
  TO gymtrack_runtime;

CREATE FUNCTION private.site_closure_chain_plan(
  p_organization_id uuid,
  p_closure_id uuid,
  p_site_id uuid,
  p_starts date,
  p_ends date,
  p_root_ids uuid[]
)
RETURNS TABLE (
  root_membership_id uuid,
  membership_id uuid,
  customer_id uuid,
  site_id uuid,
  member_name text,
  chain_position integer,
  before_start_date date,
  after_start_date date,
  before_end_date date,
  after_end_date date,
  move_days integer,
  lost_days integer,
  changed boolean,
  existing_extension_id uuid,
  existing_extension_status text,
  blocked_reason text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
SET enable_nestloop = on
SET jit = off
AS $$
  WITH requested_roots AS (
    SELECT m.id, m.customer_id, m.start_date
    FROM app.memberships m
    WHERE m.organization_id = p_organization_id
      AND m.status <> 'cancelled'
      AND m.id = ANY (COALESCE(p_root_ids, ARRAY[]::uuid[]))
  ),
  roots AS (
    SELECT DISTINCT ON (r.customer_id) r.id AS root_id, r.customer_id, r.start_date
    FROM requested_roots r
    ORDER BY r.customer_id, r.start_date, r.id
  ),
  chain AS (
    SELECT
      r.root_id,
      m.id AS membership_id,
      m.customer_id,
      m.site_id,
      c.full_name::text AS member_name,
      m.start_date,
      m.end_date,
      ROW_NUMBER() OVER (
        PARTITION BY r.root_id
        ORDER BY m.start_date, m.id
      )::integer AS chain_position,
      CASE
        WHEN m.site_id = p_site_id AND m.status = 'active' AND c.archived_at IS NULL
          AND p_starts IS NOT NULL AND p_ends IS NOT NULL
        THEN (
          SELECT count(*)::integer
          FROM generate_series(
            GREATEST(p_starts, m.start_date),
            LEAST(p_ends, m.end_date),
            interval '1 day'
          ) AS d(day)
          WHERE NOT EXISTS (
            SELECT 1 FROM app.site_closure_extension_days ed
            WHERE ed.organization_id = p_organization_id
              AND ed.membership_id = m.id
              AND ed.day = d.day::date
              AND ed.active
          )
        )
        ELSE 0
      END AS lost_days,
      ext.id AS existing_extension_id,
      ext.status::text AS existing_extension_status,
      m.status AS membership_status
    FROM roots r
    JOIN app.memberships m
      ON m.organization_id = p_organization_id
     AND m.customer_id = r.customer_id
     AND m.status <> 'cancelled'
     AND (m.start_date, m.id) >= (r.start_date, r.root_id)
    JOIN app.customers c
      ON c.organization_id = m.organization_id AND c.id = m.customer_id
    LEFT JOIN app.site_closure_extensions ext
      ON ext.organization_id = m.organization_id
     AND ext.membership_id = m.id
     AND ext.closure_id = p_closure_id
  ),
  ordered AS (
    SELECT
      chain.*,
      (chain.end_date + chain.lost_days + 1)::date AS b_exclusive,
      CASE
        WHEN chain.chain_position = 1 THEN 0
        ELSE (chain.end_date - chain.start_date) + chain.lost_days + 1
      END AS c_days
    FROM chain
  ),
  prefixed AS (
    SELECT
      ordered.*,
      COALESCE(SUM(ordered.c_days) OVER (
        PARTITION BY ordered.root_id
        ORDER BY ordered.chain_position
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      ), 0)::integer AS q
    FROM ordered
  ),
  peaked AS (
    SELECT
      prefixed.*,
      MAX(prefixed.b_exclusive - prefixed.q) OVER (
        PARTITION BY prefixed.root_id
        ORDER BY prefixed.chain_position
        ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
      ) AS peak
    FROM prefixed
  ),
  placed AS (
    SELECT
      peaked.*,
      (peaked.peak + peaked.q)::date AS f_exclusive,
      LAG((peaked.peak + peaked.q)::date) OVER (
        PARTITION BY peaked.root_id
        ORDER BY peaked.chain_position
      ) AS prev_f_exclusive
    FROM peaked
  ),
  positioned AS (
    SELECT
      placed.*,
      CASE
        WHEN placed.chain_position = 1 THEN placed.start_date
        ELSE GREATEST(placed.start_date, placed.prev_f_exclusive)
      END AS computed_start,
      (placed.f_exclusive - 1)::date AS computed_end
    FROM placed
  ),
  changed_nodes AS (
    SELECT
      positioned.*,
      (positioned.computed_start - positioned.start_date)::integer AS move_days,
      (positioned.computed_start <> positioned.start_date
        OR positioned.computed_end <> positioned.end_date) AS is_changed
    FROM positioned
  ),
  site_permissions AS (
    SELECT DISTINCT
      changed_nodes.site_id,
      private.closure_actor_allowed(p_organization_id, changed_nodes.site_id) AS allowed
    FROM changed_nodes
    WHERE changed_nodes.is_changed
  ),
  changed_members AS (
    SELECT
      changed_nodes.root_id,
      changed_nodes.customer_id,
      array_agg(changed_nodes.membership_id ORDER BY changed_nodes.membership_id) AS membership_ids
    FROM changed_nodes
    WHERE changed_nodes.is_changed
    GROUP BY changed_nodes.root_id, changed_nodes.customer_id
  ),
  external_overlap AS (
    SELECT DISTINCT changed_nodes.root_id
    FROM changed_nodes
    JOIN changed_members
      ON changed_members.root_id = changed_nodes.root_id
     AND changed_members.customer_id = changed_nodes.customer_id
    JOIN app.memberships other_membership
      ON other_membership.organization_id = p_organization_id
     AND other_membership.customer_id = changed_nodes.customer_id
     AND other_membership.id <> ALL (changed_members.membership_ids)
    JOIN app.membership_periods other_period
      ON other_period.organization_id = other_membership.organization_id
     AND other_period.membership_id = other_membership.id
     AND other_period.status <> 'cancelled'
     AND other_period.starts_on <= changed_nodes.computed_end
     AND other_period.ends_on_exclusive > changed_nodes.computed_start
    WHERE changed_nodes.is_changed
  ),
  node_issues AS (
    SELECT
      changed_nodes.root_id,
      bool_or(changed_nodes.is_changed AND NOT COALESCE(site_permissions.allowed, false)) AS site_denied,
      bool_or(changed_nodes.is_changed
        AND changed_nodes.existing_extension_id IS NOT NULL
        AND changed_nodes.chain_position > 1) AS successor_extended,
      bool_or(changed_nodes.is_changed
        AND changed_nodes.existing_extension_id IS NOT NULL
        AND changed_nodes.chain_position = 1) AS root_extended
    FROM changed_nodes
    LEFT JOIN site_permissions ON site_permissions.site_id = changed_nodes.site_id
    GROUP BY changed_nodes.root_id
  ),
  reasons AS (
    SELECT
      roots.root_id,
      CASE
        WHEN COALESCE(node_issues.site_denied, false) THEN 'successor_site'
        WHEN COALESCE(node_issues.successor_extended, false) THEN 'successor_changed'
        WHEN COALESCE(node_issues.root_extended, false) THEN 'already_extended'
        WHEN EXISTS (
          SELECT 1 FROM external_overlap WHERE external_overlap.root_id = roots.root_id
        ) THEN 'overlap'
        ELSE NULL::text
      END AS blocked_reason
    FROM roots
    LEFT JOIN node_issues ON node_issues.root_id = roots.root_id
  )
  SELECT
    changed_nodes.root_id,
    changed_nodes.membership_id,
    changed_nodes.customer_id,
    changed_nodes.site_id,
    changed_nodes.member_name,
    changed_nodes.chain_position,
    changed_nodes.start_date,
    changed_nodes.computed_start,
    changed_nodes.end_date,
    changed_nodes.computed_end,
    changed_nodes.move_days,
    changed_nodes.lost_days,
    changed_nodes.is_changed,
    changed_nodes.existing_extension_id,
    changed_nodes.existing_extension_status,
    reasons.blocked_reason
  FROM changed_nodes
  JOIN reasons ON reasons.root_id = changed_nodes.root_id
  ORDER BY changed_nodes.root_id, changed_nodes.chain_position;
$$;
REVOKE ALL ON FUNCTION private.site_closure_chain_plan(uuid, uuid, uuid, date, date, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.site_closure_candidate_rows(
  p_organization_id uuid,
  p_site_id uuid,
  p_starts date,
  p_ends date,
  p_closure_id uuid,
  p_limit integer,
  p_offset integer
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
  extension_id uuid,
  moved_count integer,
  moved_start_date date,
  moved_end_date date,
  skip_reason text,
  total_count integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
SET enable_nestloop = off
SET jit = off
AS $$
  WITH compensated AS (
    SELECT d.membership_id, count(*)::integer AS count
    FROM app.site_closure_extension_days d
    JOIN app.memberships m
      ON m.organization_id = d.organization_id AND m.id = d.membership_id
    WHERE d.organization_id = p_organization_id AND d.active
      AND d.day BETWEEN p_starts AND p_ends
      AND d.day BETWEEN m.start_date AND m.end_date
    GROUP BY d.membership_id
  ),
  base AS (
    SELECT m.id, c.id AS customer_id, c.full_name::text, COALESCE(c.first_name, c.full_name)::text AS first_name,
      c.phone::text, c.member_code, m.end_date,
      (LEAST(p_ends, m.end_date) - GREATEST(p_starts, m.start_date) + 1)::integer AS gross_days,
      COALESCE(compensated.count, 0)::integer AS compensated_days,
      ext.id AS extension_id, ext.lost_days AS extension_lost_days,
      ext.after_end_date, ext.status::text AS extension_status
    FROM app.memberships m
    JOIN app.customers c
      ON c.organization_id = m.organization_id AND c.id = m.customer_id
    LEFT JOIN compensated ON compensated.membership_id = m.id
    LEFT JOIN app.site_closure_extensions ext
      ON ext.organization_id = m.organization_id AND ext.membership_id = m.id
      AND ext.closure_id = p_closure_id
    WHERE m.organization_id = p_organization_id
      AND m.site_id = p_site_id
      AND m.status = 'active'
      AND c.archived_at IS NULL
      AND m.start_date <= p_ends
      AND m.end_date >= p_starts
  ),
  candidates AS (
    SELECT b.*
    FROM base b
    WHERE b.extension_id IS NOT NULL OR b.gross_days > b.compensated_days
  ),
  totals AS (
    SELECT count(*)::integer AS total_count FROM candidates
  ),
  page AS (
    SELECT c.*
    FROM candidates c
    ORDER BY c.full_name, c.id
    LIMIT p_limit OFFSET p_offset
  ),
  plan_roots AS (
    SELECT array_agg(c.id ORDER BY c.id) AS ids
    FROM candidates c
    WHERE c.extension_id IS NULL
      AND c.customer_id IN (SELECT page.customer_id FROM page)
  ),
  plans AS (
    SELECT p.*
    FROM private.site_closure_chain_plan(
      p_organization_id, p_closure_id, p_site_id, p_starts, p_ends,
      COALESCE((SELECT ids FROM plan_roots), ARRAY[]::uuid[])
    ) p
  ),
  node_plan AS (
    SELECT
      p.membership_id,
      p.chain_position,
      p.blocked_reason,
      p.changed,
      p.lost_days AS planned_lost_days,
      p.after_end_date
    FROM plans p
  ),
  node_summary AS (
    SELECT
      p.membership_id,
      p.blocked_reason AS skip_reason,
      CASE
        WHEN p.blocked_reason IS NULL
        THEN count(q.membership_id) FILTER (WHERE q.changed)::integer
        ELSE 0
      END AS moved_count,
      CASE
        WHEN p.blocked_reason IS NULL
        THEN min(q.after_start_date) FILTER (WHERE q.changed)
        ELSE NULL::date
      END AS moved_start_date,
      CASE
        WHEN p.blocked_reason IS NULL
        THEN max(q.after_end_date) FILTER (WHERE q.changed)
        ELSE NULL::date
      END AS moved_end_date
    FROM plans p
    LEFT JOIN plans q
      ON q.root_membership_id = p.root_membership_id
     AND q.chain_position > p.chain_position
     AND q.changed
    GROUP BY p.membership_id, p.chain_position, p.blocked_reason
  )
  SELECT
    b.id,
    b.customer_id,
    b.full_name,
    b.first_name,
    b.phone,
    b.member_code,
    b.end_date,
    COALESCE(b.extension_lost_days, np.planned_lost_days, b.gross_days - b.compensated_days)::integer,
    CASE
      WHEN b.extension_id IS NOT NULL
        THEN COALESCE(b.after_end_date, (b.end_date + b.gross_days - b.compensated_days)::date)
      WHEN np.changed AND np.blocked_reason IS NULL
        THEN np.after_end_date
      ELSE (b.end_date + b.gross_days - b.compensated_days)::date
    END,
    b.extension_id IS NOT NULL,
    b.extension_status,
    b.extension_id,
    COALESCE(ns.moved_count, 0)::integer,
    ns.moved_start_date,
    ns.moved_end_date,
    ns.skip_reason,
    totals.total_count
  FROM totals
  LEFT JOIN page b ON true
  LEFT JOIN node_plan np ON np.membership_id = b.id
  LEFT JOIN node_summary ns ON ns.membership_id = b.id;
$$;
REVOKE ALL ON FUNCTION private.site_closure_candidate_rows(uuid, uuid, date, date, uuid, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE OR REPLACE FUNCTION private.sync_membership_payment_snapshot()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  has_period boolean;
  dates_match boolean := false;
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
      IF (NEW.start_date IS DISTINCT FROM OLD.start_date
          OR NEW.end_date IS DISTINCT FROM OLD.end_date)
        AND NEW.membership_plan_id IS NOT DISTINCT FROM OLD.membership_plan_id
        AND NEW.price_minor IS NOT DISTINCT FROM OLD.price_minor
        AND NEW.interval_months IS NOT DISTINCT FROM OLD.interval_months
        AND NEW.calendar_rule_id IS NOT DISTINCT FROM OLD.calendar_rule_id
        AND NEW.currency IS NOT DISTINCT FROM OLD.currency
      THEN
        SELECT EXISTS (
          SELECT 1 FROM app.site_closure_extensions e
          WHERE e.organization_id = OLD.organization_id AND e.membership_id = OLD.id
            AND (
              (e.status = 'active'
                AND e.before_start_date = OLD.start_date AND e.after_start_date = NEW.start_date
                AND e.before_end_date = OLD.end_date AND e.after_end_date = NEW.end_date)
              OR (e.status = 'undone'
                AND e.after_start_date = OLD.start_date AND e.before_start_date = NEW.start_date
                AND e.after_end_date = OLD.end_date AND e.before_end_date = NEW.end_date)
            )
        ) INTO dates_match;
      END IF;
      IF NOT dates_match THEN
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
      'newEndDate', row.new_end_date,
      'movedCount', row.moved_count,
      'movedStartDate', row.moved_start_date,
      'movedEndDate', row.moved_end_date,
      'skipReason', row.skip_reason
    ) ORDER BY row.full_name, row.membership_id)
      FILTER (WHERE row.membership_id IS NOT NULL), '[]'::jsonb)
  INTO candidate_count, candidates
  FROM private.site_closure_candidate_rows(
    p_organization_id, p_site_id, p_starts, p_ends, NULL,
    p_limit, p_offset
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
  skipped jsonb := '[]'::jsonb;
  already_count integer := 0;
  max_rank integer := 0;
  rank_no integer;
  changed_at timestamptz := clock_timestamp();
  root_ids uuid[] := ARRAY[]::uuid[];
  chain_ids uuid[] := ARRAY[]::uuid[];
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

  WITH targets AS (
    SELECT m.id, m.customer_id, m.start_date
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
  ),
  roots AS (
    SELECT DISTINCT ON (customer_id) id, customer_id, start_date
    FROM targets
    ORDER BY customer_id, start_date, id
  )
  SELECT COALESCE(array_agg(id ORDER BY id), ARRAY[]::uuid[])
  INTO root_ids
  FROM roots;

  IF cardinality(root_ids) > 0 THEN
    WITH roots AS (
      SELECT m.id, m.customer_id, m.start_date
      FROM app.memberships m
      WHERE m.organization_id = p_organization_id AND m.id = ANY (root_ids)
    )
    SELECT COALESCE(array_agg(DISTINCT m.id ORDER BY m.id), ARRAY[]::uuid[])
    INTO chain_ids
    FROM app.memberships m
    JOIN roots r
      ON r.customer_id = m.customer_id
     AND (m.start_date, m.id) >= (r.start_date, r.id)
    WHERE m.organization_id = p_organization_id
      AND m.status <> 'cancelled';
    PERFORM 1 FROM app.memberships m
      WHERE m.organization_id = p_organization_id AND m.id = ANY (chain_ids)
      ORDER BY m.id
      FOR UPDATE;
  END IF;

  WITH plan_all AS (
    SELECT p.*
    FROM private.site_closure_chain_plan(
      p_organization_id, p_closure_id, closure.site_id,
      closure.starts_on, closure.ends_on, root_ids
    ) p
  ),
  plan AS (
    SELECT p.*
    FROM plan_all p
    WHERE p.blocked_reason IS NULL AND p.changed
  ),
  inserted AS (
    INSERT INTO app.site_closure_extensions(
      organization_id, site_id, closure_id, customer_id, membership_id,
      before_start_date, after_start_date, before_end_date, after_end_date,
      lost_days, status, created_by_auth_user_id, created_at
    )
    SELECT p_organization_id, p.site_id, closure.id, p.customer_id, p.membership_id,
      p.before_start_date, p.after_start_date, p.before_end_date, p.after_end_date,
      p.lost_days, 'active', actor, changed_at
    FROM plan p
    RETURNING id, membership_id, site_id, customer_id,
      before_start_date, after_start_date, before_end_date, after_end_date, lost_days
  ),
  inserted_days AS (
    INSERT INTO app.site_closure_extension_days(
      organization_id, site_id, extension_id, membership_id, day, active
    )
    SELECT p_organization_id, i.site_id, i.id, i.membership_id, d.day::date, true
    FROM inserted i
    CROSS JOIN LATERAL generate_series(
      GREATEST(closure.starts_on, i.before_start_date),
      LEAST(closure.ends_on, i.before_end_date),
      interval '1 day'
    ) AS d(day)
    WHERE i.lost_days > 0
      AND NOT EXISTS (
        SELECT 1 FROM app.site_closure_extension_days ed
        WHERE ed.organization_id = p_organization_id
          AND ed.membership_id = i.membership_id
          AND ed.day = d.day::date
          AND ed.active
      )
    RETURNING extension_id, membership_id, day
  ),
  period_ledger AS (
    INSERT INTO app.site_closure_extension_periods(
      organization_id, site_id, extension_id, membership_id, period_id,
      before_starts_on, before_ends_on_exclusive, before_due_date,
      after_starts_on, after_ends_on_exclusive, after_due_date
    )
    SELECT
      p_organization_id, i.site_id, i.id, i.membership_id, per.id,
      per.starts_on, per.ends_on_exclusive, per.due_date,
      (per.starts_on + p.move_days
        + COALESCE(count(d.day) FILTER (WHERE d.day < per.starts_on), 0)::integer)::date,
      (per.ends_on_exclusive + p.move_days
        + COALESCE(count(d.day) FILTER (WHERE d.day < per.ends_on_exclusive), 0)::integer)::date,
      (per.due_date + p.move_days
        + COALESCE(count(d.day) FILTER (WHERE d.day < per.due_date), 0)::integer)::date
    FROM inserted i
    JOIN plan p ON p.membership_id = i.membership_id
    JOIN app.membership_periods per
      ON per.organization_id = p_organization_id
     AND per.membership_id = i.membership_id
     AND per.status <> 'cancelled'
    LEFT JOIN inserted_days d
      ON d.extension_id = i.id AND d.membership_id = i.membership_id
    GROUP BY i.id, i.site_id, i.membership_id, p.move_days,
      per.id, per.starts_on, per.ends_on_exclusive, per.due_date
  )
  SELECT
    (SELECT COALESCE(array_agg(inserted.id ORDER BY inserted.id), ARRAY[]::uuid[]) FROM inserted),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'membershipId', plan_all.root_membership_id,
      'memberId', plan_all.customer_id,
      'name', plan_all.member_name,
      'reason', plan_all.blocked_reason
    ) ORDER BY plan_all.member_name, plan_all.root_membership_id), '[]'::jsonb)
     FROM plan_all
     WHERE plan_all.chain_position = 1 AND plan_all.blocked_reason IS NOT NULL)
  INTO new_extension_ids, skipped;

  IF cardinality(new_extension_ids) > 0 THEN
    SELECT COALESCE(max(rn), 0) INTO max_rank
    FROM (
      SELECT row_number() OVER (
        PARTITION BY e.customer_id
        ORDER BY ep.before_starts_on DESC, ep.period_id DESC
      ) AS rn
      FROM app.site_closure_extension_periods ep
      JOIN app.site_closure_extensions e
        ON e.organization_id = ep.organization_id AND e.id = ep.extension_id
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
          PARTITION BY e.customer_id
          ORDER BY ep.before_starts_on DESC, ep.period_id DESC
        ) AS rn
        FROM app.site_closure_extension_periods ep
        JOIN app.site_closure_extensions e
          ON e.organization_id = ep.organization_id AND e.id = ep.extension_id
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
    SET start_date = e.after_start_date,
        end_date = e.after_end_date,
        updated_at = changed_at
    FROM app.site_closure_extensions e
    WHERE e.organization_id = p_organization_id
      AND e.id = ANY (new_extension_ids)
      AND m.organization_id = e.organization_id
      AND m.id = e.membership_id
      AND (m.start_date, m.end_date)
        IS DISTINCT FROM (e.after_start_date, e.after_end_date);

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'membershipId', e.membership_id,
      'extensionId', e.id,
      'memberId', e.customer_id,
      'name', c.full_name,
      'beforeStartDate', e.before_start_date,
      'afterStartDate', e.after_start_date,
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
    ) ORDER BY c.full_name, e.before_start_date, e.id), '[]'::jsonb)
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
    'skippedCount', jsonb_array_length(skipped),
    'extended', results,
    'skipped', skipped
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
  changed_at timestamptz := clock_timestamp();
  chain_ids uuid[] := ARRAY[]::uuid[];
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
    ORDER BY e.id
    FOR UPDATE;

  WITH affected_customers AS (
    SELECT DISTINCT e.customer_id
    FROM app.site_closure_extensions e
    WHERE e.organization_id = p_organization_id AND e.closure_id = p_closure_id
      AND e.status = 'active'
  )
  SELECT COALESCE(array_agg(DISTINCT m.id ORDER BY m.id), ARRAY[]::uuid[])
  INTO chain_ids
  FROM app.memberships m
  JOIN affected_customers c ON c.customer_id = m.customer_id
  WHERE m.organization_id = p_organization_id
    AND m.status <> 'cancelled';
  IF cardinality(chain_ids) > 0 THEN
    PERFORM 1 FROM app.memberships m
      WHERE m.organization_id = p_organization_id AND m.id = ANY (chain_ids)
      ORDER BY m.id
      FOR UPDATE;
  END IF;

  WITH active_ext AS (
    SELECT
      e.*,
      m.status AS membership_status,
      m.site_id AS membership_site_id,
      m.start_date AS current_start_date,
      m.end_date AS current_end_date,
      c.full_name
    FROM app.site_closure_extensions e
    JOIN app.memberships m
      ON m.organization_id = e.organization_id AND m.id = e.membership_id
    JOIN app.customers c
      ON c.organization_id = e.organization_id AND c.id = e.customer_id
    WHERE e.organization_id = p_organization_id AND e.closure_id = p_closure_id
      AND e.status = 'active'
  ),
  checked AS (
    SELECT
      ae.*,
      (
        ae.membership_status = 'active'
        AND ae.current_start_date = ae.after_start_date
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
        )
      ) AS data_ok,
      private.closure_actor_allowed(p_organization_id, ae.site_id)
        AND private.closure_actor_allowed(p_organization_id, ae.membership_site_id) AS site_ok
    FROM active_ext ae
  ),
  classified AS (
    SELECT
      checked.*,
      bool_and(checked.data_ok AND checked.site_ok) OVER (
        PARTITION BY checked.customer_id
      ) AS chain_eligible,
      bool_or(NOT checked.data_ok) OVER (
        PARTITION BY checked.customer_id
      ) AS any_changed
    FROM checked
  )
  SELECT
    COALESCE(array_agg(id ORDER BY created_at, id) FILTER (WHERE chain_eligible), ARRAY[]::uuid[]),
    COALESCE(jsonb_agg(jsonb_build_object(
      'membershipId', membership_id,
      'memberId', customer_id,
      'name', full_name,
      'extensionId', id,
      'reason', CASE WHEN any_changed THEN 'changed' ELSE 'successor_site' END
    ) ORDER BY created_at, id) FILTER (WHERE NOT chain_eligible), '[]'::jsonb)
  INTO eligible_ids, skipped
  FROM classified;

  IF cardinality(eligible_ids) > 0 THEN
    UPDATE app.site_closure_extensions e
    SET status = 'undone', undone_by_auth_user_id = actor, undone_at = changed_at
    WHERE e.organization_id = p_organization_id
      AND e.id = ANY (eligible_ids) AND e.status = 'active';

    UPDATE app.site_closure_extension_days d
    SET active = false
    WHERE d.organization_id = p_organization_id
      AND d.extension_id = ANY (eligible_ids);

    SELECT COALESCE(max(rn), 0) INTO max_rank
    FROM (
      SELECT row_number() OVER (
        PARTITION BY e.customer_id
        ORDER BY ep.before_starts_on, ep.period_id
      ) AS rn
      FROM app.site_closure_extension_periods ep
      JOIN app.site_closure_extensions e
        ON e.organization_id = ep.organization_id AND e.id = ep.extension_id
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
          PARTITION BY e.customer_id
          ORDER BY ep.before_starts_on, ep.period_id
        ) AS rn
        FROM app.site_closure_extension_periods ep
        JOIN app.site_closure_extensions e
          ON e.organization_id = ep.organization_id AND e.id = ep.extension_id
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
    SET start_date = e.before_start_date,
        end_date = e.before_end_date,
        updated_at = changed_at
    FROM app.site_closure_extensions e
    WHERE e.organization_id = p_organization_id
      AND e.id = ANY (eligible_ids)
      AND m.organization_id = e.organization_id
      AND m.id = e.membership_id
      AND (m.start_date, m.end_date)
        IS DISTINCT FROM (e.before_start_date, e.before_end_date);

    SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'membershipId', e.membership_id,
      'extensionId', e.id,
      'memberId', e.customer_id,
      'beforeStartDate', e.before_start_date,
      'afterStartDate', e.after_start_date,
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
      'movedCount', row.moved_count,
      'movedStartDate', row.moved_start_date,
      'movedEndDate', row.moved_end_date,
      'skipReason', row.skip_reason,
      'alreadyExtended', row.already_extended,
      'extensionStatus', row.extension_status,
      'extensionId', row.extension_id
    ) ORDER BY row.full_name, row.membership_id)
      FILTER (WHERE row.membership_id IS NOT NULL), '[]'::jsonb)
  INTO candidate_count, candidates
  FROM private.site_closure_candidate_rows(
    p_organization_id, closure.site_id, closure.starts_on, closure.ends_on, closure.id,
    p_limit, p_offset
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
