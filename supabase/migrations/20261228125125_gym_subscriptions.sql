BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.gymtrack_plans (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL,
  price_minor bigint NOT NULL,
  duration_months integer NOT NULL,
  member_limit integer NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gymtrack_plans_pkey PRIMARY KEY (id),
  CONSTRAINT gymtrack_plans_name_check CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 80),
  CONSTRAINT gymtrack_plans_price_check CHECK (price_minor BETWEEN 0 AND 100000000),
  CONSTRAINT gymtrack_plans_duration_check CHECK (duration_months BETWEEN 1 AND 60),
  CONSTRAINT gymtrack_plans_member_limit_check CHECK (member_limit BETWEEN 1 AND 1000000)
);

CREATE UNIQUE INDEX gymtrack_plans_name_key ON private.gymtrack_plans (lower(name));

CREATE TABLE app.gym_subscriptions (
  id uuid NOT NULL,
  organization_id uuid NOT NULL,
  plan_id uuid,
  plan_name text NOT NULL,
  price_minor bigint,
  duration_months integer,
  member_limit integer,
  is_trial boolean NOT NULL DEFAULT false,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  cancelled_at timestamptz,
  created_by_auth_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gym_subscriptions_pkey PRIMARY KEY (id),
  CONSTRAINT gym_subscriptions_organization_fkey FOREIGN KEY (organization_id)
    REFERENCES app.organizations (id) ON DELETE RESTRICT,
  CONSTRAINT gym_subscriptions_plan_fkey FOREIGN KEY (plan_id)
    REFERENCES private.gymtrack_plans (id) ON DELETE RESTRICT,
  CONSTRAINT gym_subscriptions_plan_name_check
    CHECK (plan_name = btrim(plan_name) AND char_length(plan_name) BETWEEN 1 AND 80),
  CONSTRAINT gym_subscriptions_price_check CHECK (price_minor BETWEEN 0 AND 100000000),
  CONSTRAINT gym_subscriptions_duration_check CHECK (duration_months BETWEEN 1 AND 60),
  CONSTRAINT gym_subscriptions_member_limit_check CHECK (member_limit BETWEEN 1 AND 1000000),
  CONSTRAINT gym_subscriptions_plan_copy_check CHECK (
    plan_id IS NULL
    OR (price_minor IS NOT NULL AND duration_months IS NOT NULL AND member_limit IS NOT NULL)
  ),
  CONSTRAINT gym_subscriptions_trial_end_check CHECK (NOT is_trial OR ends_at IS NOT NULL),
  CONSTRAINT gym_subscriptions_dates_check CHECK (ends_at > starts_at),
  CONSTRAINT gym_subscriptions_no_overlap EXCLUDE USING gist (
    organization_id WITH =,
    tstzrange(starts_at, ends_at, '[)') WITH &&
  ) WHERE (cancelled_at IS NULL)
);

CREATE INDEX gym_subscriptions_organization_start_idx
  ON app.gym_subscriptions (organization_id, starts_at DESC);
CREATE INDEX gym_subscriptions_plan_idx ON app.gym_subscriptions (plan_id);

ALTER TABLE private.gymtrack_plans OWNER TO postgres;
ALTER TABLE private.gymtrack_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gymtrack_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE app.gym_subscriptions OWNER TO postgres;
ALTER TABLE app.gym_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.gym_subscriptions FORCE ROW LEVEL SECURITY;

REVOKE ALL ON private.gymtrack_plans, app.gym_subscriptions
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

GRANT SELECT (id, name, price_minor, duration_months, member_limit, is_active, created_at, updated_at)
  ON private.gymtrack_plans TO gymtrack_runtime;
GRANT INSERT (name, price_minor, duration_months, member_limit)
  ON private.gymtrack_plans TO gymtrack_runtime;
GRANT UPDATE (name, price_minor, duration_months, member_limit, is_active, updated_at)
  ON private.gymtrack_plans TO gymtrack_runtime;

GRANT SELECT (
  id, organization_id, plan_id, plan_name, price_minor, duration_months, member_limit, is_trial,
  starts_at, ends_at, cancelled_at, created_by_auth_user_id, created_at
) ON app.gym_subscriptions TO gymtrack_runtime;
GRANT INSERT (
  id, organization_id, plan_id, plan_name, price_minor, duration_months, member_limit, is_trial,
  starts_at, ends_at, created_by_auth_user_id
) ON app.gym_subscriptions TO gymtrack_runtime;
GRANT UPDATE (ends_at, cancelled_at) ON app.gym_subscriptions TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON private.gymtrack_plans
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY gymtrack_plans_admin_read ON private.gymtrack_plans
  FOR SELECT TO gymtrack_runtime
  USING ((SELECT private.actor_is_platform_admin()));

CREATE POLICY gymtrack_plans_admin_insert ON private.gymtrack_plans
  FOR INSERT TO gymtrack_runtime
  WITH CHECK ((SELECT private.actor_is_platform_admin()));

CREATE POLICY gymtrack_plans_admin_update ON private.gymtrack_plans
  FOR UPDATE TO gymtrack_runtime
  USING ((SELECT private.actor_is_platform_admin()))
  WITH CHECK ((SELECT private.actor_is_platform_admin()));

CREATE POLICY credential_gate_business_access ON app.gym_subscriptions
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY gym_subscriptions_admin_read ON app.gym_subscriptions
  FOR SELECT TO gymtrack_runtime
  USING ((SELECT private.actor_is_platform_admin()));

CREATE POLICY gym_subscriptions_admin_insert ON app.gym_subscriptions
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    (SELECT private.actor_is_platform_admin())
    AND created_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
  );

CREATE POLICY gym_subscriptions_admin_update ON app.gym_subscriptions
  FOR UPDATE TO gymtrack_runtime
  USING ((SELECT private.actor_is_platform_admin()))
  WITH CHECK ((SELECT private.actor_is_platform_admin()));

INSERT INTO app.gym_subscriptions (id, organization_id, plan_name, starts_at)
SELECT gen_random_uuid(), organization.id, 'Existing access', organization.created_at
FROM app.organizations organization;

CREATE FUNCTION private.gym_subscription(p_organization_id uuid)
RETURNS TABLE (
  subscription_id uuid,
  plan_name text,
  state text,
  is_trial boolean,
  member_limit integer,
  starts_at timestamptz,
  ends_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH known AS (
    SELECT s.*, o.timezone,
      s.starts_at <= statement_timestamp() AS started,
      s.ends_at IS NOT NULL AND s.ends_at <= statement_timestamp() AS ended
    FROM app.gym_subscriptions s
    JOIN app.organizations o ON o.id = s.organization_id
    WHERE s.organization_id = p_organization_id
      AND s.cancelled_at IS NULL
      AND (SELECT private.credential_gate_allows_business_access())
      AND (
        (SELECT private.actor_is_platform_admin())
        OR EXISTS (
          SELECT 1 FROM app.staff_memberships m
          WHERE m.organization_id = p_organization_id
            AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
            AND m.revoked_at IS NULL
        )
      )
  ), current AS (
    SELECT k.* FROM known k
    ORDER BY (k.started AND NOT k.ended) DESC, k.ended DESC,
      CASE WHEN k.ended THEN k.ends_at END DESC, k.starts_at
    LIMIT 1
  )
  SELECT c.id, c.plan_name,
    CASE
      WHEN c.ended THEN 'expired'
      WHEN NOT c.started THEN 'scheduled'
      WHEN c.is_trial THEN 'trial'
      WHEN (c.ends_at AT TIME ZONE c.timezone)::date - (statement_timestamp() AT TIME ZONE c.timezone)::date <= 5
        AND NOT EXISTS (SELECT 1 FROM known k WHERE k.starts_at = c.ends_at)
        THEN 'ending_soon'
      ELSE 'active'
    END,
    c.is_trial,
    CASE WHEN c.member_limit IS NOT NULL THEN (
      SELECT CASE WHEN bool_or(k.member_limit IS NULL) THEN NULL ELSE max(k.member_limit) END
      FROM known k WHERE k.id = c.id OR NOT k.started
    ) END,
    c.starts_at, c.ends_at
  FROM current c
$$;

REVOKE ALL ON FUNCTION private.gym_subscription(uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.gym_subscription(uuid) TO gymtrack_runtime;

COMMIT;
