BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.customers IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE app.payments IN ACCESS EXCLUSIVE MODE;

ALTER TABLE app.payments
  ALTER COLUMN membership_period_id DROP NOT NULL,
  ADD COLUMN customer_id uuid,
  ADD COLUMN line_count smallint NOT NULL DEFAULT 1,
  ADD CONSTRAINT payments_customer_fkey
    FOREIGN KEY (organization_id, customer_id)
    REFERENCES app.customers (organization_id, id) ON DELETE RESTRICT,
  ADD CONSTRAINT payments_payer_check
    CHECK (num_nonnulls(membership_period_id, customer_id) = 1),
  ADD CONSTRAINT payments_line_count_check
    CHECK (line_count BETWEEN 1 AND 20);

CREATE INDEX payments_customer_idx
  ON app.payments (organization_id, customer_id)
  WHERE customer_id IS NOT NULL;

CREATE TABLE app.payment_lines (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  position smallint NOT NULL,
  kind text NOT NULL,
  label text NOT NULL,
  amount_minor bigint NOT NULL,
  membership_period_id uuid,
  CONSTRAINT payment_lines_pkey PRIMARY KEY (id),
  CONSTRAINT payment_lines_position_key UNIQUE (organization_id, payment_id, position),
  CONSTRAINT payment_lines_payment_fkey
    FOREIGN KEY (organization_id, payment_id)
    REFERENCES app.payments (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT payment_lines_period_fkey
    FOREIGN KEY (organization_id, membership_period_id, payment_id)
    REFERENCES app.payments (organization_id, membership_period_id, id) ON DELETE RESTRICT,
  CONSTRAINT payment_lines_position_check CHECK (position BETWEEN 1 AND 20),
  CONSTRAINT payment_lines_kind_check
    CHECK (kind IN ('membership', 'discount', 'insurance', 'fee')),
  CONSTRAINT payment_lines_label_check
    CHECK (btrim(label) <> '' AND char_length(label) <= 200),
  CONSTRAINT payment_lines_amount_check
    CHECK (amount_minor <> 0 AND (kind = 'discount') = (amount_minor < 0)),
  CONSTRAINT payment_lines_period_check
    CHECK ((kind = 'membership') = (membership_period_id IS NOT NULL))
);

CREATE UNIQUE INDEX payment_lines_membership_key
  ON app.payment_lines (organization_id, payment_id)
  WHERE kind = 'membership';

INSERT INTO app.payment_lines (
  organization_id, payment_id, position, kind, label, amount_minor, membership_period_id
)
SELECT payment.organization_id, payment.id, 1, 'membership',
  COALESCE(NULLIF(btrim(plan.name), ''), 'Abonnement'),
  payment.amount_minor, payment.membership_period_id
FROM app.payments payment
LEFT JOIN app.membership_periods period
  ON period.organization_id = payment.organization_id
 AND period.id = payment.membership_period_id
LEFT JOIN app.memberships membership
  ON membership.organization_id = period.organization_id
 AND membership.id = period.membership_id
LEFT JOIN app.membership_plans plan
  ON plan.organization_id = membership.organization_id
 AND plan.id = membership.membership_plan_id;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM app.payments payment
    LEFT JOIN app.payment_lines line
      ON line.organization_id = payment.organization_id
     AND line.payment_id = payment.id
    GROUP BY payment.id
    HAVING count(line.id) <> 1
      OR sum(line.amount_minor) IS DISTINCT FROM payment.amount_minor::numeric
  ) THEN
    RAISE EXCEPTION 'payment lines do not match the existing payments'
      USING ERRCODE = '23514';
  END IF;
END
$$;

CREATE FUNCTION private.check_payment_lines()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  target_payment_id uuid;
  payment app.payments%ROWTYPE;
  found_lines integer;
  first_position smallint;
  last_position smallint;
  total_minor numeric;
  membership_minor numeric;
BEGIN
  IF TG_TABLE_NAME = 'payments' THEN
    target_payment_id := NEW.id;
  ELSE
    target_payment_id := NEW.payment_id;
  END IF;

  SELECT * INTO payment
  FROM app.payments p
  WHERE p.organization_id = NEW.organization_id
    AND p.id = target_payment_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  IF TG_TABLE_NAME = 'payments'
    AND payment.membership_period_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM app.payment_lines l
      WHERE l.organization_id = payment.organization_id
        AND l.payment_id = payment.id
    )
  THEN
    INSERT INTO app.payment_lines (
      organization_id, payment_id, position, kind, label, amount_minor, membership_period_id
    )
    SELECT payment.organization_id, payment.id, 1, 'membership',
      COALESCE(NULLIF(btrim(plan.name), ''), 'Abonnement'),
      payment.amount_minor, payment.membership_period_id
    FROM app.membership_periods period
    LEFT JOIN app.memberships membership
      ON membership.organization_id = period.organization_id
     AND membership.id = period.membership_id
    LEFT JOIN app.membership_plans plan
      ON plan.organization_id = membership.organization_id
     AND plan.id = membership.membership_plan_id
    WHERE period.organization_id = payment.organization_id
      AND period.id = payment.membership_period_id;
    RETURN NULL;
  END IF;

  SELECT count(*)::integer, min(l.position), max(l.position), sum(l.amount_minor),
    sum(l.amount_minor) FILTER (WHERE l.kind = 'membership')
  INTO found_lines, first_position, last_position, total_minor, membership_minor
  FROM app.payment_lines l
  WHERE l.organization_id = payment.organization_id
    AND l.payment_id = payment.id;

  IF found_lines <> payment.line_count
    OR first_position IS DISTINCT FROM 1
    OR last_position IS DISTINCT FROM payment.line_count
    OR total_minor IS DISTINCT FROM payment.amount_minor::numeric
    OR (membership_minor IS NULL) <> (payment.membership_period_id IS NULL)
  THEN
    RAISE EXCEPTION 'payment lines must equal the payment'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM app.period_settlements settlement
    JOIN app.membership_periods period
      ON period.organization_id = settlement.organization_id
     AND period.id = settlement.membership_period_id
    WHERE settlement.organization_id = payment.organization_id
      AND settlement.payment_id = payment.id
      AND period.price_minor <> membership_minor
  ) THEN
    RAISE EXCEPTION 'membership line must equal period price'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION private.check_payment_lines()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE CONSTRAINT TRIGGER payments_lines_check_trigger
AFTER INSERT ON app.payments
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION private.check_payment_lines();

CREATE CONSTRAINT TRIGGER payment_lines_check_trigger
AFTER INSERT ON app.payment_lines
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION private.check_payment_lines();

CREATE TRIGGER payment_lines_append_only_trigger
BEFORE UPDATE OR DELETE ON app.payment_lines
FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();

ALTER TABLE app.payment_lines OWNER TO postgres;
ALTER TABLE app.payment_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.payment_lines FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.payment_lines
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT ON app.payment_lines TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.payment_lines
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY payment_lines_owner_select ON app.payment_lines
  FOR SELECT TO gymtrack_runtime
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[]));

CREATE OR REPLACE FUNCTION private.validate_period_settlement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  period_status text;
  period_price bigint;
  payment_period_id uuid;
  settled_amount bigint;
BEGIN
  SELECT p.status, p.price_minor
  INTO period_status, period_price
  FROM app.membership_periods p
  WHERE p.organization_id = NEW.organization_id
    AND p.id = NEW.membership_period_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'membership period not found'
      USING ERRCODE = '23503';
  END IF;

  IF period_status <> 'expected' THEN
    RAISE EXCEPTION 'period cannot be settled'
      USING ERRCODE = '23514';
  END IF;

  SELECT p.membership_period_id, COALESCE((
    SELECT l.amount_minor
    FROM app.payment_lines l
    WHERE l.organization_id = p.organization_id
      AND l.payment_id = p.id
      AND l.kind = 'membership'
  ), p.amount_minor)
  INTO payment_period_id, settled_amount
  FROM app.payments p
  WHERE p.organization_id = NEW.organization_id
    AND p.id = NEW.payment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment not found'
      USING ERRCODE = '23503';
  END IF;

  IF payment_period_id IS DISTINCT FROM NEW.membership_period_id THEN
    RAISE EXCEPTION 'payment belongs to another period'
      USING ERRCODE = '23514';
  END IF;

  IF settled_amount <> period_price THEN
    RAISE EXCEPTION 'payment amount must equal period price'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION private.apply_payment_reversal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  settlement_id uuid;
BEGIN
  SELECT s.id
  INTO settlement_id
  FROM app.period_settlements s
  WHERE s.organization_id = NEW.organization_id
    AND s.payment_id = NEW.payment_id
  FOR UPDATE;

  IF settlement_id IS NULL THEN
    IF EXISTS (
      SELECT 1 FROM app.payments p
      WHERE p.organization_id = NEW.organization_id
        AND p.id = NEW.payment_id
        AND p.membership_period_id IS NULL
    ) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'payment has no current settlement'
      USING ERRCODE = '23514';
  END IF;

  DELETE FROM app.period_settlements
  WHERE id = settlement_id;

  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION private.import_undo_members(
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
        SELECT 1 FROM app.payments pay
        WHERE pay.organization_id = p_organization_id
          AND pay.customer_id = c.id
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
              AND m.created_at = c.created_at
            )
        )
        OR EXISTS (
          SELECT 1 FROM app.memberships m
          WHERE m.organization_id = p_organization_id
            AND m.customer_id = c.id
            AND m.imported_from_file
            AND m.status = 'active'
            AND m.updated_at = m.created_at
            AND m.created_at = c.created_at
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

COMMIT;
