BEGIN;

-- ============================================================
-- GYM-56 — PAYMENTS V1
-- Agreement snapshots + membership periods + cash receipts
-- ============================================================

-- ------------------------------------------------------------
-- 1. MEMBERSHIP PLAN CALENDAR RULE
-- ------------------------------------------------------------

ALTER TABLE app.membership_plans
  ADD COLUMN calendar_rule_id text;

UPDATE app.membership_plans
SET calendar_rule_id = 'calendar_anniversary_v1'
WHERE calendar_rule_id IS NULL;

ALTER TABLE app.membership_plans
  ALTER COLUMN calendar_rule_id SET DEFAULT 'calendar_anniversary_v1',
  ALTER COLUMN calendar_rule_id SET NOT NULL;

ALTER TABLE app.membership_plans
  ADD CONSTRAINT membership_plans_calendar_rule_check
  CHECK (calendar_rule_id = 'calendar_anniversary_v1');


-- ------------------------------------------------------------
-- 2. IMMUTABLE MEMBERSHIP SNAPSHOTS
-- ------------------------------------------------------------

ALTER TABLE app.memberships
  ADD COLUMN price_minor bigint,
  ADD COLUMN interval_months integer,
  ADD COLUMN calendar_rule_id text;

UPDATE app.memberships m
SET
  price_minor = round(p.price * 100)::bigint,
  interval_months = p.duration_months,
  calendar_rule_id = p.calendar_rule_id
FROM app.membership_plans p
WHERE p.organization_id = m.organization_id
  AND p.id = m.membership_plan_id
  AND (
    m.price_minor IS NULL
    OR m.interval_months IS NULL
    OR m.calendar_rule_id IS NULL
  );

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM app.memberships
    WHERE price_minor IS NULL
       OR interval_months IS NULL
       OR calendar_rule_id IS NULL
  ) THEN
    RAISE EXCEPTION
      'Cannot backfill all membership payment snapshots';
  END IF;
END
$$;

ALTER TABLE app.memberships
  ALTER COLUMN price_minor SET NOT NULL,
  ALTER COLUMN interval_months SET NOT NULL,
  ALTER COLUMN calendar_rule_id SET NOT NULL;

ALTER TABLE app.memberships
  ADD CONSTRAINT memberships_price_minor_check
    CHECK (price_minor >= 0),
  ADD CONSTRAINT memberships_interval_months_check
    CHECK (interval_months > 0),
  ADD CONSTRAINT memberships_calendar_rule_check
    CHECK (calendar_rule_id = 'calendar_anniversary_v1');

ALTER TABLE app.memberships
  ADD CONSTRAINT memberships_org_site_customer_id_key
  UNIQUE (organization_id, site_id, customer_id, id);


-- ------------------------------------------------------------
-- 3. MEMBERSHIP PERIODS
-- ------------------------------------------------------------

CREATE TABLE app.membership_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  membership_id uuid NOT NULL,

  starts_on date NOT NULL,
  ends_on_exclusive date NOT NULL,
  due_date date NOT NULL,

  price_minor bigint NOT NULL,

  status text NOT NULL DEFAULT 'expected',
  exempt_reason text,

  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT membership_periods_dates_check
    CHECK (ends_on_exclusive > starts_on),

  CONSTRAINT membership_periods_price_check
    CHECK (price_minor >= 0),

  CONSTRAINT membership_periods_status_check
    CHECK (status IN ('expected', 'exempt', 'cancelled')),

  CONSTRAINT membership_periods_exempt_check
    CHECK (
      (
        status = 'exempt'
        AND price_minor = 0
        AND exempt_reason IS NOT NULL
        AND btrim(exempt_reason) <> ''
      )
      OR
      (
        status <> 'exempt'
        AND exempt_reason IS NULL
      )
    ),

  CONSTRAINT membership_periods_expected_price_check
    CHECK (
      status <> 'expected'
      OR price_minor > 0
    ),

  CONSTRAINT membership_periods_membership_fkey
    FOREIGN KEY (
      organization_id,
      site_id,
      customer_id,
      membership_id
    )
    REFERENCES app.memberships (
      organization_id,
      site_id,
      customer_id,
      id
    )
    ON DELETE RESTRICT
);

CREATE UNIQUE INDEX membership_periods_org_id_key
  ON app.membership_periods (organization_id, id);

CREATE INDEX membership_periods_membership_idx
  ON app.membership_periods (
    organization_id,
    membership_id,
    starts_on
  );

CREATE INDEX membership_periods_due_idx
  ON app.membership_periods (
    organization_id,
    due_date
  )
  WHERE status = 'expected';

ALTER TABLE app.membership_periods OWNER TO postgres;

ALTER TABLE app.membership_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.membership_periods FORCE ROW LEVEL SECURITY;

-- ------------------------------------------------------------
-- 4. PERIOD OVERLAP PROTECTION
-- ------------------------------------------------------------

CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE app.membership_periods
  ADD CONSTRAINT membership_periods_no_overlap
  EXCLUDE USING gist (
    organization_id WITH =,
    customer_id WITH =,
    daterange(starts_on, ends_on_exclusive, '[)') WITH &&
  )
  WHERE (status <> 'cancelled');


-- ------------------------------------------------------------
-- 5. MEMBERSHIP SNAPSHOT SYNCHRONIZATION
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.sync_membership_payment_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  plan_price_minor bigint;
  plan_interval_months integer;
  plan_calendar_rule_id text;
  has_period boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    SELECT EXISTS (
      SELECT 1
      FROM app.membership_periods p
      WHERE p.organization_id = OLD.organization_id
        AND p.membership_id = OLD.id
    )
    INTO has_period;

    IF has_period AND (
      NEW.membership_plan_id IS DISTINCT FROM OLD.membership_plan_id
      OR NEW.start_date IS DISTINCT FROM OLD.start_date
      OR NEW.end_date IS DISTINCT FROM OLD.end_date
      OR NEW.price_minor IS DISTINCT FROM OLD.price_minor
      OR NEW.interval_months IS DISTINCT FROM OLD.interval_months
      OR NEW.calendar_rule_id IS DISTINCT FROM OLD.calendar_rule_id
    ) THEN
      RAISE EXCEPTION
        'membership financial snapshot is immutable after period creation'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF TG_OP = 'INSERT'
     OR NEW.membership_plan_id IS DISTINCT FROM OLD.membership_plan_id
  THEN
    SELECT
      round(p.price * 100)::bigint,
      p.duration_months,
      p.calendar_rule_id
    INTO
      plan_price_minor,
      plan_interval_months,
      plan_calendar_rule_id
    FROM app.membership_plans p
    WHERE p.organization_id = NEW.organization_id
      AND p.id = NEW.membership_plan_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'membership plan not found'
        USING ERRCODE = '23503';
    END IF;

    NEW.price_minor := plan_price_minor;
    NEW.interval_months := plan_interval_months;
    NEW.calendar_rule_id := plan_calendar_rule_id;

  ELSIF TG_OP = 'UPDATE' AND (
    NEW.price_minor IS DISTINCT FROM OLD.price_minor
    OR NEW.interval_months IS DISTINCT FROM OLD.interval_months
    OR NEW.calendar_rule_id IS DISTINCT FROM OLD.calendar_rule_id
  ) THEN
    RAISE EXCEPTION
      'membership financial snapshot cannot be edited directly'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION private.sync_membership_payment_snapshot()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER memberships_payment_snapshot_trigger
BEFORE INSERT OR UPDATE OF
  membership_plan_id,
  start_date,
  end_date,
  price_minor,
  interval_months,
  calendar_rule_id
ON app.memberships
FOR EACH ROW
EXECUTE FUNCTION private.sync_membership_payment_snapshot();


-- ------------------------------------------------------------
-- 6. PAYMENTS — APPEND-ONLY CASH RECEIPTS
-- ------------------------------------------------------------

CREATE TABLE app.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  organization_id uuid NOT NULL,
  membership_period_id uuid NOT NULL,

  amount_minor bigint NOT NULL,

  currency varchar(3) NOT NULL DEFAULT 'MAD',
  method text NOT NULL DEFAULT 'cash',

  received_at timestamptz NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),

  recorded_by_auth_user_id uuid NOT NULL
    REFERENCES auth.users(id)
    ON DELETE RESTRICT,

  collected_site_id uuid NOT NULL,

  backdate_reason text,

  CONSTRAINT payments_amount_check
    CHECK (amount_minor > 0),

  CONSTRAINT payments_currency_check
    CHECK (currency = 'MAD'),

  CONSTRAINT payments_method_check
    CHECK (method = 'cash'),

  CONSTRAINT payments_backdate_reason_check
    CHECK (
      backdate_reason IS NULL
      OR btrim(backdate_reason) <> ''
    ),

  CONSTRAINT payments_period_fkey
    FOREIGN KEY (
      organization_id,
      membership_period_id
    )
    REFERENCES app.membership_periods (
      organization_id,
      id
    )
    ON DELETE RESTRICT,

  CONSTRAINT payments_collection_site_fkey
    FOREIGN KEY (
      organization_id,
      collected_site_id
    )
    REFERENCES app.sites (
      organization_id,
      id
    )
    ON DELETE RESTRICT,

  CONSTRAINT payments_org_id_key
    UNIQUE (
      organization_id,
      id
    ),

  CONSTRAINT payments_org_period_id_key
    UNIQUE (
      organization_id,
      membership_period_id,
      id
    )
);

CREATE INDEX payments_period_idx
  ON app.payments (
    organization_id,
    membership_period_id,
    recorded_at
  );

CREATE INDEX payments_recorded_by_idx
  ON app.payments (
    organization_id,
    recorded_by_auth_user_id,
    recorded_at
  );

CREATE INDEX payments_collection_site_idx
  ON app.payments (
    organization_id,
    collected_site_id,
    recorded_at
  );


-- ------------------------------------------------------------
-- 7. CURRENT PERIOD SETTLEMENT
-- ------------------------------------------------------------

CREATE TABLE app.period_settlements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  organization_id uuid NOT NULL,
  membership_period_id uuid NOT NULL,
  payment_id uuid NOT NULL,

  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT period_settlements_period_unique
    UNIQUE (
      organization_id,
      membership_period_id
    ),

  CONSTRAINT period_settlements_payment_unique
    UNIQUE (
      organization_id,
      payment_id
    ),

  CONSTRAINT period_settlements_payment_fkey
    FOREIGN KEY (
      organization_id,
      membership_period_id,
      payment_id
    )
    REFERENCES app.payments (
      organization_id,
      membership_period_id,
      id
    )
    ON DELETE RESTRICT
);


-- ------------------------------------------------------------
-- 8. PAYMENT REVERSALS
-- ------------------------------------------------------------

CREATE TABLE app.payment_reversals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  organization_id uuid NOT NULL,
  payment_id uuid NOT NULL,

  reversed_by_auth_user_id uuid NOT NULL
    REFERENCES auth.users(id)
    ON DELETE RESTRICT,

  reason text NOT NULL,

  reversed_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT payment_reversals_reason_check
    CHECK (btrim(reason) <> ''),

  CONSTRAINT payment_reversals_payment_unique
    UNIQUE (
      organization_id,
      payment_id
    ),

  CONSTRAINT payment_reversals_payment_fkey
    FOREIGN KEY (
      organization_id,
      payment_id
    )
    REFERENCES app.payments (
      organization_id,
      id
    )
    ON DELETE RESTRICT
);

CREATE INDEX payment_reversals_actor_idx
  ON app.payment_reversals (
    organization_id,
    reversed_by_auth_user_id,
    reversed_at
  );


-- ------------------------------------------------------------
-- 9. IDEMPOTENCY REQUESTS
-- ------------------------------------------------------------

CREATE TABLE private.idempotency_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),

  organization_id uuid NOT NULL
    REFERENCES app.organizations(id)
    ON DELETE RESTRICT,

  actor_auth_user_id uuid NOT NULL
    REFERENCES auth.users(id)
    ON DELETE RESTRICT,

  operation varchar(100) NOT NULL,
  idempotency_key varchar(200) NOT NULL,

  request_hash varchar(64) NOT NULL,

  resource_type varchar(100) NOT NULL,
  resource_id uuid NOT NULL,

  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT idempotency_requests_operation_check
    CHECK (btrim(operation) <> ''),

  CONSTRAINT idempotency_requests_key_check
    CHECK (btrim(idempotency_key) <> ''),

  CONSTRAINT idempotency_requests_hash_check
    CHECK (request_hash ~ '^[0-9a-f]{64}$'),

  CONSTRAINT idempotency_requests_resource_type_check
    CHECK (btrim(resource_type) <> ''),

  CONSTRAINT idempotency_requests_business_key
    UNIQUE (
      organization_id,
      actor_auth_user_id,
      operation,
      idempotency_key
    )
);

CREATE INDEX idempotency_requests_resource_idx
  ON private.idempotency_requests (
    organization_id,
    resource_type,
    resource_id
  );


-- ------------------------------------------------------------
-- 10. SETTLEMENT VALIDATION
-- ------------------------------------------------------------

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
  payment_amount bigint;
BEGIN
  SELECT
    p.status,
    p.price_minor
  INTO
    period_status,
    period_price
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

  SELECT
    p.membership_period_id,
    p.amount_minor
  INTO
    payment_period_id,
    payment_amount
  FROM app.payments p
  WHERE p.organization_id = NEW.organization_id
    AND p.id = NEW.payment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'payment not found'
      USING ERRCODE = '23503';
  END IF;

  IF payment_period_id <> NEW.membership_period_id THEN
    RAISE EXCEPTION 'payment belongs to another period'
      USING ERRCODE = '23514';
  END IF;

  IF payment_amount <> period_price THEN
    RAISE EXCEPTION 'payment amount must equal period price'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION private.validate_period_settlement()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER period_settlements_validate_trigger
BEFORE INSERT
ON app.period_settlements
FOR EACH ROW
EXECUTE FUNCTION private.validate_period_settlement();


-- ------------------------------------------------------------
-- 11. REVERSAL REMOVES CURRENT SETTLEMENT
-- ------------------------------------------------------------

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
    RAISE EXCEPTION 'payment has no current settlement'
      USING ERRCODE = '23514';
  END IF;

  DELETE FROM app.period_settlements
  WHERE id = settlement_id;

  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION private.apply_payment_reversal()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER payment_reversals_apply_trigger
BEFORE INSERT
ON app.payment_reversals
FOR EACH ROW
EXECUTE FUNCTION private.apply_payment_reversal();


-- ------------------------------------------------------------
-- 12. APPEND-ONLY FINANCIAL HISTORY
-- ------------------------------------------------------------

CREATE OR REPLACE FUNCTION private.reject_financial_history_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'financial history is append-only'
    USING ERRCODE = '55000';
END
$$;

REVOKE ALL ON FUNCTION private.reject_financial_history_mutation()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER payments_append_only_trigger
BEFORE UPDATE OR DELETE
ON app.payments
FOR EACH ROW
EXECUTE FUNCTION private.reject_financial_history_mutation();

CREATE TRIGGER payment_reversals_append_only_trigger
BEFORE UPDATE OR DELETE
ON app.payment_reversals
FOR EACH ROW
EXECUTE FUNCTION private.reject_financial_history_mutation();

CREATE TRIGGER idempotency_requests_append_only_trigger
BEFORE UPDATE OR DELETE
ON private.idempotency_requests
FOR EACH ROW
EXECUTE FUNCTION private.reject_financial_history_mutation();

CREATE TRIGGER period_settlements_no_update_trigger
BEFORE UPDATE
ON app.period_settlements
FOR EACH ROW
EXECUTE FUNCTION private.reject_financial_history_mutation();


-- ------------------------------------------------------------
-- 13. OWNERSHIP + RLS
-- ------------------------------------------------------------

ALTER TABLE app.payments OWNER TO postgres;
ALTER TABLE app.period_settlements OWNER TO postgres;
ALTER TABLE app.payment_reversals OWNER TO postgres;
ALTER TABLE private.idempotency_requests OWNER TO postgres;

ALTER TABLE app.payments
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE app.payments
  FORCE ROW LEVEL SECURITY;

ALTER TABLE app.period_settlements
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE app.period_settlements
  FORCE ROW LEVEL SECURITY;

ALTER TABLE app.payment_reversals
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE app.payment_reversals
  FORCE ROW LEVEL SECURITY;

ALTER TABLE private.idempotency_requests
  ENABLE ROW LEVEL SECURITY;

ALTER TABLE private.idempotency_requests
  FORCE ROW LEVEL SECURITY;


-- ------------------------------------------------------------
-- 14. MEMBERSHIP PERIOD RLS
-- ------------------------------------------------------------

CREATE POLICY membership_periods_staff_select
ON app.membership_periods
FOR SELECT
TO gymtrack_runtime
USING (
  EXISTS (
    SELECT 1
    FROM app.staff_memberships m
    WHERE m.organization_id = membership_periods.organization_id
      AND m.auth_user_id =
        NULLIF(
          current_setting('gymtrack.auth_user_id', true),
          ''
        )::uuid
      AND m.revoked_at IS NULL
      AND (
        m.role = 'owner'
        OR (
          m.role = 'manager'
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments a
            WHERE a.organization_id =
              membership_periods.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = membership_periods.site_id
              AND a.revoked_at IS NULL
          )
        )
      )
  )
);

CREATE POLICY membership_periods_staff_insert
ON app.membership_periods
FOR INSERT
TO gymtrack_runtime
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM app.staff_memberships m
    JOIN app.organizations o
      ON o.id = membership_periods.organization_id
    WHERE m.organization_id =
      membership_periods.organization_id
      AND m.auth_user_id =
        NULLIF(
          current_setting('gymtrack.auth_user_id', true),
          ''
        )::uuid
      AND m.revoked_at IS NULL
      AND o.status = 'active'
      AND (
        m.role = 'owner'
        OR (
          m.role = 'manager'
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments a
            WHERE a.organization_id =
              membership_periods.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = membership_periods.site_id
              AND a.revoked_at IS NULL
          )
        )
      )
  )
);


-- ------------------------------------------------------------
-- 15. PAYMENT RLS
-- ------------------------------------------------------------

CREATE POLICY payments_staff_select
ON app.payments
FOR SELECT
TO gymtrack_runtime
USING (
  EXISTS (
    SELECT 1
    FROM app.membership_periods period
    JOIN app.staff_memberships m
      ON m.organization_id = period.organization_id
    WHERE period.organization_id = payments.organization_id
      AND period.id = payments.membership_period_id
      AND m.auth_user_id =
        NULLIF(
          current_setting('gymtrack.auth_user_id', true),
          ''
        )::uuid
      AND m.revoked_at IS NULL
      AND (
        m.role = 'owner'
        OR (
          m.role = 'manager'
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments a
            WHERE a.organization_id = period.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = period.site_id
              AND a.revoked_at IS NULL
          )
        )
      )
  )
);

CREATE POLICY payments_staff_insert
ON app.payments
FOR INSERT
TO gymtrack_runtime
WITH CHECK (
  recorded_by_auth_user_id =
    NULLIF(
      current_setting('gymtrack.auth_user_id', true),
      ''
    )::uuid

  AND received_at <= now()

  AND EXISTS (
    SELECT 1
    FROM app.membership_periods period
    JOIN app.organizations o
      ON o.id = period.organization_id
    JOIN app.staff_memberships m
      ON m.organization_id = period.organization_id
    JOIN app.sites collection_site
      ON collection_site.organization_id =
        payments.organization_id
      AND collection_site.id =
        payments.collected_site_id
    WHERE period.organization_id =
      payments.organization_id
      AND period.id =
        payments.membership_period_id
      AND period.status = 'expected'
      AND o.status = 'active'
      AND m.auth_user_id =
        NULLIF(
          current_setting('gymtrack.auth_user_id', true),
          ''
        )::uuid
      AND m.revoked_at IS NULL

      AND (
        (
          m.role = 'owner'

          AND (
            payments.received_at
              AT TIME ZONE collection_site.timezone
          )::date
            BETWEEN
              (
                now()
                  AT TIME ZONE collection_site.timezone
              )::date - 7
            AND
              (
                now()
                  AT TIME ZONE collection_site.timezone
              )::date

          AND (
            (
              payments.received_at
                AT TIME ZONE collection_site.timezone
            )::date =
              (
                now()
                  AT TIME ZONE collection_site.timezone
              )::date

            OR (
              payments.backdate_reason IS NOT NULL
              AND btrim(payments.backdate_reason) <> ''
            )
          )
        )

        OR

        (
          m.role = 'manager'

          AND (
            payments.received_at
              AT TIME ZONE collection_site.timezone
          )::date =
            (
              now()
                AT TIME ZONE collection_site.timezone
            )::date

          AND payments.backdate_reason IS NULL

          AND EXISTS (
            SELECT 1
            FROM app.site_assignments period_assignment
            WHERE period_assignment.organization_id =
              payments.organization_id
              AND period_assignment.staff_membership_id = m.id
              AND period_assignment.site_id = period.site_id
              AND period_assignment.revoked_at IS NULL
          )

          AND EXISTS (
            SELECT 1
            FROM app.site_assignments collection_assignment
            WHERE collection_assignment.organization_id =
              payments.organization_id
              AND collection_assignment.staff_membership_id = m.id
              AND collection_assignment.site_id =
                payments.collected_site_id
              AND collection_assignment.revoked_at IS NULL
          )
        )
      )
  )
);


-- ------------------------------------------------------------
-- 16. SETTLEMENT RLS
-- ------------------------------------------------------------

CREATE POLICY period_settlements_staff_select
ON app.period_settlements
FOR SELECT
TO gymtrack_runtime
USING (
  EXISTS (
    SELECT 1
    FROM app.membership_periods period
    JOIN app.staff_memberships m
      ON m.organization_id = period.organization_id
    WHERE period.organization_id =
      period_settlements.organization_id
      AND period.id =
        period_settlements.membership_period_id
      AND m.auth_user_id =
        NULLIF(
          current_setting('gymtrack.auth_user_id', true),
          ''
        )::uuid
      AND m.revoked_at IS NULL
      AND (
        m.role = 'owner'
        OR EXISTS (
          SELECT 1
          FROM app.site_assignments a
          WHERE a.organization_id = period.organization_id
            AND a.staff_membership_id = m.id
            AND a.site_id = period.site_id
            AND a.revoked_at IS NULL
        )
      )
  )
);

CREATE POLICY period_settlements_staff_insert
ON app.period_settlements
FOR INSERT
TO gymtrack_runtime
WITH CHECK (
  EXISTS (
    SELECT 1
    FROM app.membership_periods period
    JOIN app.organizations o
      ON o.id = period.organization_id
    JOIN app.staff_memberships m
      ON m.organization_id = period.organization_id
    WHERE period.organization_id =
      period_settlements.organization_id
      AND period.id =
        period_settlements.membership_period_id
      AND o.status = 'active'
      AND m.auth_user_id =
        NULLIF(
          current_setting('gymtrack.auth_user_id', true),
          ''
        )::uuid
      AND m.revoked_at IS NULL
      AND (
        m.role = 'owner'
        OR EXISTS (
          SELECT 1
          FROM app.site_assignments a
          WHERE a.organization_id = period.organization_id
            AND a.staff_membership_id = m.id
            AND a.site_id = period.site_id
            AND a.revoked_at IS NULL
        )
      )
  )
);


-- ------------------------------------------------------------
-- 17. REVERSAL RLS — OWNER ONLY
-- ------------------------------------------------------------

CREATE POLICY payment_reversals_staff_select
ON app.payment_reversals
FOR SELECT
TO gymtrack_runtime
USING (
  EXISTS (
    SELECT 1
    FROM app.payments payment
    JOIN app.membership_periods period
      ON period.organization_id = payment.organization_id
      AND period.id = payment.membership_period_id
    JOIN app.staff_memberships m
      ON m.organization_id = payment.organization_id
    WHERE payment.organization_id =
      payment_reversals.organization_id
      AND payment.id =
        payment_reversals.payment_id
      AND m.auth_user_id =
        NULLIF(
          current_setting('gymtrack.auth_user_id', true),
          ''
        )::uuid
      AND m.revoked_at IS NULL
      AND (
        m.role = 'owner'
        OR EXISTS (
          SELECT 1
          FROM app.site_assignments a
          WHERE a.organization_id = period.organization_id
            AND a.staff_membership_id = m.id
            AND a.site_id = period.site_id
            AND a.revoked_at IS NULL
        )
      )
  )
);

CREATE POLICY payment_reversals_owner_insert
ON app.payment_reversals
FOR INSERT
TO gymtrack_runtime
WITH CHECK (
  reversed_by_auth_user_id =
    NULLIF(
      current_setting('gymtrack.auth_user_id', true),
      ''
    )::uuid

  AND EXISTS (
    SELECT 1
    FROM app.payments payment
    JOIN app.organizations o
      ON o.id = payment.organization_id
    JOIN app.staff_memberships m
      ON m.organization_id = payment.organization_id
    WHERE payment.organization_id =
      payment_reversals.organization_id
      AND payment.id =
        payment_reversals.payment_id
      AND o.status = 'active'
      AND m.auth_user_id =
        NULLIF(
          current_setting('gymtrack.auth_user_id', true),
          ''
        )::uuid
      AND m.role = 'owner'
      AND m.revoked_at IS NULL
  )
);


-- ------------------------------------------------------------
-- 18. IDEMPOTENCY RLS
-- ------------------------------------------------------------

CREATE POLICY idempotency_requests_actor_select
ON private.idempotency_requests
FOR SELECT
TO gymtrack_runtime
USING (
  actor_auth_user_id =
    NULLIF(
      current_setting('gymtrack.auth_user_id', true),
      ''
    )::uuid

  AND EXISTS (
    SELECT 1
    FROM app.staff_memberships m
    WHERE m.organization_id =
      idempotency_requests.organization_id
      AND m.auth_user_id =
        idempotency_requests.actor_auth_user_id
      AND m.revoked_at IS NULL
  )
);

CREATE POLICY idempotency_requests_actor_insert
ON private.idempotency_requests
FOR INSERT
TO gymtrack_runtime
WITH CHECK (
  actor_auth_user_id =
    NULLIF(
      current_setting('gymtrack.auth_user_id', true),
      ''
    )::uuid

  AND EXISTS (
    SELECT 1
    FROM app.staff_memberships m
    JOIN app.organizations o
      ON o.id = m.organization_id
    WHERE m.organization_id =
      idempotency_requests.organization_id
      AND m.auth_user_id =
        idempotency_requests.actor_auth_user_id
      AND m.revoked_at IS NULL
      AND o.status = 'active'
  )
);


-- ------------------------------------------------------------
-- 19. PRIVILEGES
-- ------------------------------------------------------------

REVOKE ALL ON
  app.membership_periods,
  app.payments,
  app.period_settlements,
  app.payment_reversals
FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

REVOKE ALL ON private.idempotency_requests
FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

GRANT SELECT
ON app.membership_periods
TO gymtrack_runtime;

GRANT INSERT (
  organization_id,
  site_id,
  customer_id,
  membership_id,
  starts_on,
  ends_on_exclusive,
  due_date,
  price_minor,
  status,
  exempt_reason
)
ON app.membership_periods
TO gymtrack_runtime;

GRANT SELECT
ON app.payments
TO gymtrack_runtime;

GRANT INSERT (
  id,
  organization_id,
  membership_period_id,
  amount_minor,
  currency,
  method,
  received_at,
  recorded_by_auth_user_id,
  collected_site_id,
  backdate_reason
)
ON app.payments
TO gymtrack_runtime;

GRANT SELECT
ON app.period_settlements
TO gymtrack_runtime;

GRANT INSERT (
  organization_id,
  membership_period_id,
  payment_id
)
ON app.period_settlements
TO gymtrack_runtime;

GRANT SELECT
ON app.payment_reversals
TO gymtrack_runtime;

GRANT INSERT (
  organization_id,
  payment_id,
  reversed_by_auth_user_id,
  reason
)
ON app.payment_reversals
TO gymtrack_runtime;

GRANT SELECT, INSERT
ON private.idempotency_requests
TO gymtrack_runtime;

REVOKE UPDATE, DELETE
ON app.payments, app.payment_reversals
FROM gymtrack_runtime;

REVOKE UPDATE, DELETE
ON private.idempotency_requests
FROM gymtrack_runtime;

REVOKE UPDATE, DELETE
ON app.period_settlements
FROM gymtrack_runtime;


-- ------------------------------------------------------------
-- 20. FINISH
-- ------------------------------------------------------------

COMMIT;