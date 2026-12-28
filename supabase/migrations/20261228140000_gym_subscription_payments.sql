BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.gym_subscriptions
  ADD COLUMN base_ends_at timestamptz,
  ADD CONSTRAINT gym_subscriptions_organization_id_id_key UNIQUE (organization_id, id);

UPDATE app.gym_subscriptions
SET base_ends_at = ends_at
WHERE ends_at IS NOT NULL;

GRANT SELECT (base_ends_at) ON app.gym_subscriptions TO gymtrack_runtime;
GRANT INSERT (base_ends_at) ON app.gym_subscriptions TO gymtrack_runtime;
GRANT UPDATE (base_ends_at) ON app.gym_subscriptions TO gymtrack_runtime;

CREATE TABLE private.gym_subscription_payments (
  id uuid NOT NULL,
  organization_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  amount_minor bigint NOT NULL,
  paid_on date NOT NULL,
  method_note text NOT NULL,
  period_starts_on date NOT NULL,
  new_ends_on date NOT NULL,
  duration_months integer NOT NULL DEFAULT 0,
  duration_days integer NOT NULL DEFAULT 0,
  started_from text NOT NULL,
  recorded_by_auth_user_id uuid NOT NULL,
  recorded_by_label text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  cancelled_by_auth_user_id uuid,
  cancelled_by_label text,
  cancellation_reason text,
  CONSTRAINT gym_subscription_payments_pkey PRIMARY KEY (id),
  CONSTRAINT gym_subscription_payments_subscription_fkey
    FOREIGN KEY (organization_id, subscription_id)
    REFERENCES app.gym_subscriptions (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT gym_subscription_payments_amount_check
    CHECK (amount_minor BETWEEN 0 AND 100000000),
  CONSTRAINT gym_subscription_payments_method_note_check
    CHECK (method_note = btrim(method_note) AND char_length(method_note) BETWEEN 1 AND 200),
  CONSTRAINT gym_subscription_payments_period_check
    CHECK (new_ends_on > period_starts_on),
  CONSTRAINT gym_subscription_payments_duration_months_check
    CHECK (duration_months BETWEEN 0 AND 60),
  CONSTRAINT gym_subscription_payments_duration_days_check
    CHECK (duration_days BETWEEN 0 AND 3660),
  CONSTRAINT gym_subscription_payments_duration_exclusive_check
    CHECK ((duration_months > 0 AND duration_days = 0) OR (duration_months = 0 AND duration_days > 0)),
  CONSTRAINT gym_subscription_payments_started_from_check
    CHECK (started_from IN ('previous_end', 'payment_date')),
  CONSTRAINT gym_subscription_payments_recorded_by_label_check
    CHECK (recorded_by_label = btrim(recorded_by_label) AND char_length(recorded_by_label) BETWEEN 1 AND 255),
  CONSTRAINT gym_subscription_payments_cancellation_check
    CHECK (
      (cancelled_at IS NULL AND cancelled_by_auth_user_id IS NULL AND cancelled_by_label IS NULL AND cancellation_reason IS NULL)
      OR (
        cancelled_at IS NOT NULL
        AND cancelled_by_auth_user_id IS NOT NULL
        AND cancelled_by_label IS NOT NULL
        AND cancelled_by_label = btrim(cancelled_by_label)
        AND char_length(cancelled_by_label) BETWEEN 1 AND 255
        AND cancellation_reason IS NOT NULL
        AND cancellation_reason = btrim(cancellation_reason)
        AND char_length(cancellation_reason) BETWEEN 1 AND 300
      )
    )
);

CREATE INDEX gym_subscription_payments_org_recorded_idx
  ON private.gym_subscription_payments (organization_id, recorded_at DESC, id DESC);
CREATE INDEX gym_subscription_payments_sub_recorded_idx
  ON private.gym_subscription_payments (subscription_id, recorded_at ASC, id ASC);

CREATE TABLE private.gym_subscription_extensions (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  subscription_id uuid NOT NULL,
  days integer NOT NULL,
  reason text NOT NULL,
  created_by_auth_user_id uuid NOT NULL,
  created_by_label text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gym_subscription_extensions_pkey PRIMARY KEY (id),
  CONSTRAINT gym_subscription_extensions_subscription_fkey
    FOREIGN KEY (organization_id, subscription_id)
    REFERENCES app.gym_subscriptions (organization_id, id)
    ON DELETE RESTRICT,
  CONSTRAINT gym_subscription_extensions_days_check
    CHECK (days <> 0 AND days BETWEEN -3660 AND 3660),
  CONSTRAINT gym_subscription_extensions_reason_check
    CHECK (reason = btrim(reason) AND char_length(reason) BETWEEN 1 AND 300),
  CONSTRAINT gym_subscription_extensions_created_by_label_check
    CHECK (created_by_label = btrim(created_by_label) AND char_length(created_by_label) BETWEEN 1 AND 255)
);

CREATE INDEX gym_subscription_extensions_sub_created_idx
  ON private.gym_subscription_extensions (subscription_id, created_at ASC, id ASC);
CREATE INDEX gym_subscription_extensions_org_created_idx
  ON private.gym_subscription_extensions (organization_id, created_at DESC, id DESC);

ALTER TABLE private.gym_subscription_payments OWNER TO postgres;
ALTER TABLE private.gym_subscription_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gym_subscription_payments FORCE ROW LEVEL SECURITY;

ALTER TABLE private.gym_subscription_extensions OWNER TO postgres;
ALTER TABLE private.gym_subscription_extensions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gym_subscription_extensions FORCE ROW LEVEL SECURITY;

REVOKE ALL ON private.gym_subscription_payments, private.gym_subscription_extensions
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

GRANT SELECT (
  id, organization_id, subscription_id, amount_minor, paid_on, method_note,
  period_starts_on, new_ends_on, duration_months, duration_days, started_from,
  recorded_by_auth_user_id, recorded_by_label, recorded_at,
  cancelled_at, cancelled_by_auth_user_id, cancelled_by_label, cancellation_reason
) ON private.gym_subscription_payments TO gymtrack_runtime;

GRANT INSERT (
  id, organization_id, subscription_id, amount_minor, paid_on, method_note,
  period_starts_on, new_ends_on, duration_months, duration_days, started_from,
  recorded_by_auth_user_id, recorded_by_label
) ON private.gym_subscription_payments TO gymtrack_runtime;

GRANT UPDATE (
  cancelled_at, cancelled_by_auth_user_id, cancelled_by_label, cancellation_reason
) ON private.gym_subscription_payments TO gymtrack_runtime;

GRANT SELECT (
  id, organization_id, subscription_id, days, reason,
  created_by_auth_user_id, created_by_label, created_at
) ON private.gym_subscription_extensions TO gymtrack_runtime;

GRANT INSERT (
  organization_id, subscription_id, days, reason,
  created_by_auth_user_id, created_by_label
) ON private.gym_subscription_extensions TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON private.gym_subscription_payments
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY gym_subscription_payments_admin_read ON private.gym_subscription_payments
  FOR SELECT TO gymtrack_runtime
  USING ((SELECT private.actor_is_platform_admin()));

CREATE POLICY gym_subscription_payments_admin_insert ON private.gym_subscription_payments
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    (SELECT private.actor_is_platform_admin())
    AND recorded_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
  );

CREATE POLICY gym_subscription_payments_admin_update ON private.gym_subscription_payments
  FOR UPDATE TO gymtrack_runtime
  USING (
    (SELECT private.actor_is_platform_admin())
    AND cancelled_at IS NULL
  )
  WITH CHECK (
    (SELECT private.actor_is_platform_admin())
    AND cancelled_at IS NOT NULL
    AND cancelled_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
  );

CREATE POLICY credential_gate_business_access ON private.gym_subscription_extensions
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY gym_subscription_extensions_admin_read ON private.gym_subscription_extensions
  FOR SELECT TO gymtrack_runtime
  USING ((SELECT private.actor_is_platform_admin()));

CREATE POLICY gym_subscription_extensions_admin_insert ON private.gym_subscription_extensions
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    (SELECT private.actor_is_platform_admin())
    AND created_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
  );

CREATE FUNCTION private.admin_organization_usage_metrics(p_organization_ids uuid[])
RETURNS TABLE (
  organization_id uuid,
  member_count integer,
  last_activity_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH allowed AS (
    SELECT 1
    WHERE (SELECT private.credential_gate_allows_business_access())
      AND (SELECT private.actor_is_platform_admin())
  ),
  requested AS (
    SELECT DISTINCT id AS organization_id
    FROM unnest(COALESCE(p_organization_ids, ARRAY[]::uuid[])) AS id
    WHERE EXISTS (SELECT 1 FROM allowed)
  ),
  customer_stats AS (
    SELECT
      c.organization_id,
      count(*) FILTER (WHERE c.archived_at IS NULL)::integer AS member_count,
      max(c.updated_at) AS last_customer_at
    FROM app.customers AS c
    WHERE c.organization_id = ANY(p_organization_ids)
      AND EXISTS (SELECT 1 FROM allowed)
    GROUP BY c.organization_id
  ),
  audit_stats AS (
    SELECT
      a.organization_id,
      max(a.created_at) AS last_event_at
    FROM private.audit_events AS a
    WHERE a.organization_id = ANY(p_organization_ids)
      AND a.history_category IS NOT NULL
      AND EXISTS (SELECT 1 FROM allowed)
    GROUP BY a.organization_id
  )
  SELECT
    r.organization_id,
    COALESCE(c.member_count, 0)::integer AS member_count,
    GREATEST(c.last_customer_at, a.last_event_at) AS last_activity_at
  FROM requested AS r
  LEFT JOIN customer_stats AS c ON c.organization_id = r.organization_id
  LEFT JOIN audit_stats AS a ON a.organization_id = r.organization_id
$$;

REVOKE ALL ON FUNCTION private.admin_organization_usage_metrics(uuid[])
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.admin_organization_usage_metrics(uuid[]) TO gymtrack_runtime;

COMMIT;
