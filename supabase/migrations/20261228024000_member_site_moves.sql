BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION private.validate_membership_period()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  agreement app.memberships%ROWTYPE;
  month_offset integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.site_id IS DISTINCT FROM OLD.site_id
      AND to_jsonb(NEW) - 'site_id' = to_jsonb(OLD) - 'site_id'
    THEN RETURN NEW; END IF;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    IF EXISTS (SELECT 1 FROM app.payments p
      WHERE p.organization_id = OLD.organization_id AND p.membership_period_id = OLD.id) THEN
      RAISE EXCEPTION 'receipt coverage is immutable' USING ERRCODE = '23514';
    END IF;
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  END IF;
  SELECT * INTO agreement FROM app.memberships m
  WHERE m.organization_id = NEW.organization_id AND m.site_id = NEW.site_id
    AND m.customer_id = NEW.customer_id AND m.id = NEW.membership_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'agreement unavailable' USING ERRCODE = '23503'; END IF;
  month_offset := (extract(year FROM NEW.starts_on)::integer - extract(year FROM agreement.start_date)::integer) * 12
    + extract(month FROM NEW.starts_on)::integer - extract(month FROM agreement.start_date)::integer;
  IF month_offset < 0 OR month_offset % agreement.interval_months <> 0
    OR NEW.starts_on <> (agreement.start_date + make_interval(months => month_offset))::date
    OR NEW.ends_on_exclusive <> (agreement.start_date + make_interval(months => month_offset + agreement.interval_months))::date
    OR NEW.ends_on_exclusive > agreement.end_date + 1
    OR NEW.due_date <> NEW.starts_on
    OR NEW.price_minor <> agreement.price_minor
    OR agreement.currency <> 'MAD'
  THEN RAISE EXCEPTION 'coverage conflicts with agreement' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

LOCK TABLE app.staff_role_permissions, app.customers, app.memberships,
  app.membership_periods, app.payments
  IN ACCESS EXCLUSIVE MODE;

ALTER TABLE app.memberships
  DROP CONSTRAINT memberships_customer_fkey,
  ADD CONSTRAINT memberships_customer_fkey
    FOREIGN KEY (organization_id, site_id, customer_id)
    REFERENCES app.customers (organization_id, site_id, id)
    ON UPDATE CASCADE ON DELETE RESTRICT;

ALTER TABLE app.membership_periods
  DROP CONSTRAINT membership_periods_membership_fkey,
  ADD CONSTRAINT membership_periods_membership_fkey
    FOREIGN KEY (organization_id, site_id, customer_id, membership_id)
    REFERENCES app.memberships (organization_id, site_id, customer_id, id)
    ON UPDATE CASCADE ON DELETE RESTRICT;

CREATE TABLE app.member_site_moves (
  id bigint GENERATED ALWAYS AS IDENTITY,
  organization_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  from_site_id uuid NOT NULL,
  to_site_id uuid NOT NULL,
  moved_at timestamptz NOT NULL,
  moved_by_auth_user_id uuid NOT NULL,
  CONSTRAINT member_site_moves_pkey PRIMARY KEY (id),
  CONSTRAINT member_site_moves_sites_check CHECK (from_site_id <> to_site_id),
  CONSTRAINT member_site_moves_customer_fkey FOREIGN KEY (organization_id, customer_id)
    REFERENCES app.customers (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT member_site_moves_from_site_fkey FOREIGN KEY (organization_id, from_site_id)
    REFERENCES app.sites (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT member_site_moves_to_site_fkey FOREIGN KEY (organization_id, to_site_id)
    REFERENCES app.sites (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT member_site_moves_moved_by_fkey FOREIGN KEY (moved_by_auth_user_id)
    REFERENCES auth.users (id) ON DELETE RESTRICT
);

CREATE INDEX member_site_moves_customer_idx
  ON app.member_site_moves (organization_id, customer_id, id);

ALTER TABLE app.member_site_moves OWNER TO postgres;
ALTER TABLE app.member_site_moves ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.member_site_moves FORCE ROW LEVEL SECURITY;

CREATE TRIGGER member_site_moves_append_only_trigger
BEFORE UPDATE OR DELETE ON app.member_site_moves
FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();

REVOKE ALL ON app.member_site_moves
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT ON app.member_site_moves TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.member_site_moves
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY member_site_moves_staff_select ON app.member_site_moves
  FOR SELECT TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1 FROM app.customers customer
      WHERE customer.organization_id = member_site_moves.organization_id
        AND customer.id = member_site_moves.customer_id
    )
  );

CREATE FUNCTION private.move_member_site(
  p_organization_id uuid, p_member_id uuid, p_from_site_id uuid, p_to_site_id uuid
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
  organization_status text;
  current_site uuid;
  moved timestamptz;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  SELECT * INTO staff FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id AND m.auth_user_id = actor
      AND m.revoked_at IS NULL
    FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'denied'); END IF;

  IF staff.role IS DISTINCT FROM 'owner' AND staff.custom_role_id IS NULL THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  SELECT o.status INTO organization_status FROM app.organizations o
    WHERE o.id = p_organization_id FOR SHARE;
  IF organization_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;

  IF p_member_id IS NULL OR p_from_site_id IS NULL OR p_to_site_id IS NULL
    OR p_from_site_id = p_to_site_id
  THEN RETURN jsonb_build_object('state', 'invalid'); END IF;

  IF (SELECT count(*) FROM app.sites s
      WHERE s.organization_id = p_organization_id
        AND s.id IN (p_from_site_id, p_to_site_id)) <> 2
  THEN RETURN jsonb_build_object('state', 'denied'); END IF;

  IF staff.role IS DISTINCT FROM 'owner' THEN
    IF (SELECT count(*) FROM app.staff_role_permissions p
        WHERE p.staff_role_id = staff.custom_role_id
          AND p.permission_key IN ('members.move', 'members.read')) <> 2
      OR (SELECT count(DISTINCT a.site_id) FROM app.site_assignments a
        WHERE a.organization_id = p_organization_id AND a.staff_membership_id = staff.id
          AND a.revoked_at IS NULL
          AND a.site_id IN (p_from_site_id, p_to_site_id)) <> 2
    THEN RETURN jsonb_build_object('state', 'denied'); END IF;
  END IF;

  SELECT c.site_id INTO current_site FROM app.customers c
    WHERE c.organization_id = p_organization_id AND c.id = p_member_id
    FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;

  IF current_site <> p_from_site_id THEN
    IF staff.role IS NOT DISTINCT FROM 'owner' OR EXISTS (
      SELECT 1 FROM app.site_assignments a
      WHERE a.organization_id = p_organization_id AND a.staff_membership_id = staff.id
        AND a.revoked_at IS NULL AND a.site_id = current_site
    ) THEN RETURN jsonb_build_object('state', 'conflict'); END IF;
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  moved := clock_timestamp();

  UPDATE app.customers SET site_id = p_to_site_id, updated_at = moved
    WHERE organization_id = p_organization_id AND id = p_member_id;

  INSERT INTO app.member_site_moves(
      organization_id, customer_id, from_site_id, to_site_id, moved_at, moved_by_auth_user_id)
    VALUES (p_organization_id, p_member_id, p_from_site_id, p_to_site_id, moved, actor);

  RETURN jsonb_build_object('state', 'moved', 'movedAt', moved);
END;
$$;

CREATE FUNCTION private.payment_receipt_details(p_organization_id uuid, p_payment_ids uuid[])
RETURNS TABLE (
  payment_id uuid,
  collected_site_id uuid,
  site_name text,
  timezone text,
  member_code integer,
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
      CASE WHEN reads_members THEN customer.first_name::text END,
      CASE WHEN reads_members THEN customer.last_name::text END,
      period.starts_on, period.ends_on_exclusive - 1
    FROM app.payments payment
    JOIN app.membership_periods period
      ON period.organization_id = payment.organization_id
      AND period.id = payment.membership_period_id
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

REVOKE EXECUTE ON FUNCTION
  private.move_member_site(uuid, uuid, uuid, uuid),
  private.payment_receipt_details(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  private.move_member_site(uuid, uuid, uuid, uuid),
  private.payment_receipt_details(uuid, uuid[])
  TO gymtrack_runtime;

ALTER POLICY payments_staff_select ON app.payments
  TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR collected_site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['payments.summary.read']))::uuid[])
    OR collected_site_id = ANY ((SELECT private.actor_manager_site_ids())::uuid[])
    OR (
      collected_site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['payments.read']))::uuid[])
      AND collected_site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['periods.read']))::uuid[])
    )
    OR (
      collected_site_id = ANY ((SELECT private.actor_permission_site_ids(ARRAY['payments.collect']))::uuid[])
      AND recorded_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    )
    OR (
      (
        organization_id = ANY ((SELECT private.actor_manager_organization_ids())::uuid[])
        OR organization_id = ANY ((SELECT private.actor_permission_organization_ids(ARRAY['payments.read', 'payments.collect']))::uuid[])
      )
      AND EXISTS (
        SELECT 1 FROM app.membership_periods period
        WHERE period.organization_id = payments.organization_id
          AND period.id = payments.membership_period_id
      )
    )
  );

ALTER TABLE app.staff_role_permissions DROP CONSTRAINT staff_role_permissions_key_check;
ALTER TABLE app.staff_role_permissions
  ADD CONSTRAINT staff_role_permissions_key_check CHECK (permission_key IN (
    'members.read', 'members.create', 'members.update', 'members.move',
    'plans.read',
    'memberships.read', 'memberships.create', 'memberships.update',
    'periods.read', 'periods.generate',
    'payments.read', 'payments.collect', 'payments.summary.read'
  ));

COMMIT;
