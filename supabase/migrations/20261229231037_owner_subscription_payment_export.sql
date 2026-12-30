BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.owner_gym_subscription_payments(p_organization_id uuid)
RETURNS TABLE (
  payment_id uuid,
  plan_name text,
  amount_minor bigint,
  paid_on date,
  period_starts_on date,
  new_ends_on date,
  recorded_at timestamptz,
  cancelled_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT payment.id, subscription.plan_name, payment.amount_minor, payment.paid_on,
    payment.period_starts_on, payment.new_ends_on, payment.recorded_at, payment.cancelled_at
  FROM private.gym_subscription_payments payment
  JOIN app.gym_subscriptions subscription
    ON subscription.organization_id = payment.organization_id AND subscription.id = payment.subscription_id
  WHERE payment.organization_id = p_organization_id
    AND (SELECT private.credential_gate_allows_business_access())
    AND EXISTS (
      SELECT 1 FROM app.staff_memberships m
      WHERE m.organization_id = p_organization_id
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.role = 'owner'
        AND m.revoked_at IS NULL
    )
$$;

CREATE FUNCTION private.owner_gym_subscription_extensions(p_organization_id uuid)
RETURNS TABLE (
  extension_id uuid,
  plan_name text,
  days integer,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT extension.id, subscription.plan_name, extension.days, extension.created_at
  FROM private.gym_subscription_extensions extension
  JOIN app.gym_subscriptions subscription
    ON subscription.organization_id = extension.organization_id AND subscription.id = extension.subscription_id
  WHERE extension.organization_id = p_organization_id
    AND (SELECT private.credential_gate_allows_business_access())
    AND EXISTS (
      SELECT 1 FROM app.staff_memberships m
      WHERE m.organization_id = p_organization_id
        AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.role = 'owner'
        AND m.revoked_at IS NULL
    )
$$;

REVOKE ALL ON FUNCTION
  private.owner_gym_subscription_payments(uuid),
  private.owner_gym_subscription_extensions(uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION
  private.owner_gym_subscription_payments(uuid),
  private.owner_gym_subscription_extensions(uuid)
  TO gymtrack_runtime;

COMMIT;
