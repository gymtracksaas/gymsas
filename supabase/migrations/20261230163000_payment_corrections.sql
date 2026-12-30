BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE FUNCTION private.payment_corrections(p_organization_id uuid, p_payment_ids uuid[])
RETURNS TABLE (
  payment_id uuid, replaces_payment_id uuid, replaced_by_payment_id uuid,
  cash_due_minor bigint, cash_return_tracked boolean
)
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path = pg_catalog
SET plan_cache_mode = force_generic_plan
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH page AS (
    SELECT asked.id, link.replaces_payment_id AS replaces_id, COALESCE(link.root_payment_id, asked.id) AS root_id
    FROM (SELECT DISTINCT unnest(p_payment_ids) AS id) AS asked
    LEFT JOIN app.payment_replacements AS link
      ON link.organization_id = p_organization_id AND link.payment_id = asked.id
  ), chain AS (
    SELECT DISTINCT page.root_id, page.root_id AS id, NULL::uuid AS replaces_id
    FROM page
    UNION ALL
    SELECT link.root_payment_id, link.payment_id, link.replaces_payment_id
    FROM app.payment_replacements AS link
    WHERE link.organization_id = p_organization_id
      AND link.root_payment_id IN (SELECT page.root_id FROM page)
  ), family AS (
    SELECT chain.root_id, chain.id, chain.replaces_id, successor.id AS replaced_by_id,
      reversal.id IS NOT NULL AS cancelled,
      COALESCE(reversal.cash_return_tracked, true) AS tracked
    FROM chain
    LEFT JOIN chain AS successor ON successor.replaces_id = chain.id
    LEFT JOIN app.payment_reversals AS reversal
      ON reversal.organization_id = p_organization_id AND reversal.payment_id = chain.id
  ), held AS (
    SELECT family.root_id, sum(movement.amount_minor)::bigint AS minor
    FROM family
    JOIN app.cash_movements AS movement
      ON movement.organization_id = p_organization_id AND movement.payment_id = family.id
    WHERE family.root_id IN (SELECT cancelled.root_id FROM family AS cancelled WHERE cancelled.cancelled)
    GROUP BY family.root_id
  ), latest AS (
    SELECT family.root_id, family.id, family.replaces_id, family.cancelled, payment.amount_minor
    FROM family
    LEFT JOIN app.payments AS payment
      ON NOT family.cancelled AND family.replaces_id IS NOT NULL
     AND payment.organization_id = p_organization_id AND payment.id = family.id
    WHERE family.replaced_by_id IS NULL
  )
  SELECT page.id, page.replaces_id, family.replaced_by_id,
    (CASE
      WHEN latest.cancelled AND latest.id = page.id THEN COALESCE(held.minor, 0)
      WHEN NOT latest.cancelled AND latest.replaces_id = page.id
        THEN greatest(COALESCE(held.minor, 0) - latest.amount_minor, 0)
      ELSE 0
    END)::bigint,
    family.tracked OR family.replaced_by_id IS NOT NULL
  FROM page
  JOIN family ON family.id = page.id
  JOIN latest ON latest.root_id = page.root_id
  LEFT JOIN held ON held.root_id = page.root_id
  WHERE family.cancelled OR page.replaces_id IS NOT NULL;
END
$$;

REVOKE ALL ON FUNCTION private.payment_corrections(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.payment_corrections(uuid, uuid[])
  TO gymtrack_runtime;

COMMIT;
