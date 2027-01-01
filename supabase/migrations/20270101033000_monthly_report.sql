BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.report_sources (
  source text PRIMARY KEY CHECK (source IN (
    'archives', 'departures', 'cash_returns', 'cash_sessions', 'unpaid', 'offers', 'insurance', 'fees'
  )),
  available_from timestamptz NOT NULL
);
ALTER TABLE private.report_sources OWNER TO postgres;
ALTER TABLE private.report_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.report_sources FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.report_sources FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

INSERT INTO private.report_sources (source, available_from)
SELECT first_event.source, LEAST(COALESCE(first_event.occurred_at, now()), now())
FROM (
  SELECT 'archives' AS source, (SELECT min(occurred_at) FROM app.member_archive_events) AS occurred_at
  UNION ALL SELECT 'departures', (SELECT min(created_at) FROM app.member_answers)
  UNION ALL SELECT 'cash_returns', (SELECT min(occurred_at) FROM app.cash_movements WHERE kind = 'returned')
  UNION ALL SELECT 'cash_sessions', (SELECT min(opened_at) FROM app.cash_sessions)
  UNION ALL SELECT 'unpaid', (SELECT min(cancelled_at) FROM app.membership_periods)
  UNION ALL SELECT 'offers', (SELECT min(created_at) FROM app.membership_periods WHERE offer_id IS NOT NULL)
  UNION ALL SELECT 'insurance', (
    SELECT min(payment.recorded_at) FROM app.payment_lines line
    JOIN app.payments payment ON payment.organization_id = line.organization_id AND payment.id = line.payment_id
    WHERE line.kind = 'insurance')
  UNION ALL SELECT 'fees', (SELECT min(recorded_at) FROM app.member_fee_payments)
) first_event;

CREATE INDEX cash_movements_returned_idx ON app.cash_movements (organization_id, occurred_at)
  WHERE kind = 'returned';

CREATE FUNCTION private.member_site_at(
  p_organization_id uuid, p_customer_id uuid, p_current_site_id uuid, p_at timestamptz
) RETURNS uuid
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  SELECT COALESCE((
    SELECT move.from_site_id FROM app.member_site_moves move
    WHERE move.organization_id = p_organization_id AND move.customer_id = p_customer_id
      AND move.moved_at >= p_at
    ORDER BY move.id LIMIT 1
  ), p_current_site_id)
$$;

CREATE FUNCTION private.monthly_report_events(
  p_organization_id uuid, p_from date, p_until date, p_now timestamptz
) RETURNS TABLE (
  site_id uuid, metric text, item_id text, item_label text, item_count bigint, amount_minor bigint,
  customer_id uuid, source_id text, occurred_at timestamptz
)
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $$
  WITH span AS MATERIALIZED (
    SELECT site.id, p_from::timestamp AT TIME ZONE site.timezone AS starts,
      LEAST(p_until::timestamp AT TIME ZONE site.timezone, p_now) AS ends
    FROM app.sites site WHERE site.organization_id = p_organization_id
  ), bounds AS MATERIALIZED (
    SELECT min(starts) AS starts, max(ends) AS ends, min(ends) AS first_end FROM span
  ), money AS MATERIALIZED (
    SELECT payment.id, payment.collected_site_id AS site_id, payment.membership_period_id,
      payment.customer_id, payment.amount_minor, 1 AS sign, payment.received_at AS occurred_at
    FROM app.payments payment
    JOIN span ON span.id = payment.collected_site_id
    WHERE payment.organization_id = p_organization_id
      AND payment.received_at >= (SELECT starts FROM bounds)
      AND payment.received_at < (SELECT ends FROM bounds)
      AND payment.received_at >= span.starts AND payment.received_at < span.ends
    UNION ALL
    SELECT payment.id, payment.collected_site_id, payment.membership_period_id,
      payment.customer_id, payment.amount_minor, -1, reversal.reversed_at
    FROM app.payment_reversals reversal
    JOIN app.payments payment
      ON payment.organization_id = reversal.organization_id AND payment.id = reversal.payment_id
    JOIN span ON span.id = payment.collected_site_id
    WHERE reversal.organization_id = p_organization_id
      AND reversal.reversed_at >= (SELECT starts FROM bounds)
      AND reversal.reversed_at < (SELECT ends FROM bounds)
      AND reversal.reversed_at >= span.starts AND reversal.reversed_at < span.ends
  ), sold AS MATERIALIZED (
    SELECT money.*, COALESCE(money.customer_id, period.customer_id) AS member_id,
      membership.membership_plan_id, plan.name AS plan_name, period.offer_id, period.offer_name
    FROM money
    LEFT JOIN app.membership_periods period
      ON period.organization_id = p_organization_id AND period.id = money.membership_period_id
    LEFT JOIN app.memberships membership
      ON membership.organization_id = p_organization_id AND membership.id = period.membership_id
    LEFT JOIN app.membership_plans plan
      ON plan.organization_id = p_organization_id AND plan.id = membership.membership_plan_id
  ), line AS MATERIALIZED (
    SELECT sold.id, sold.sign, detail.position, detail.kind, sold.sign * detail.amount_minor AS amount_minor
    FROM sold
    JOIN app.payment_lines detail
      ON detail.organization_id = p_organization_id AND detail.payment_id = sold.id
  ), correction AS MATERIALIZED (
    SELECT corrected.membership_id, original.membership_id AS original_id, link.created_at, link.payment_id
    FROM app.payment_replacements link
    JOIN app.payments payment
      ON payment.organization_id = link.organization_id AND payment.id = link.payment_id
    JOIN app.membership_periods corrected
      ON corrected.organization_id = link.organization_id AND corrected.id = payment.membership_period_id
    JOIN app.payments root
      ON root.organization_id = link.organization_id AND root.id = link.root_payment_id
    JOIN app.membership_periods original
      ON original.organization_id = link.organization_id AND original.id = root.membership_period_id
    WHERE link.organization_id = p_organization_id AND corrected.membership_id <> original.membership_id
  ), recorded AS MATERIALIZED (
    SELECT membership.id, membership.customer_id, membership.created_at, span.id AS site_id,
      COALESCE(fixed.membership_plan_id, membership.membership_plan_id) AS membership_plan_id,
      EXISTS (
        SELECT 1 FROM app.memberships earlier
        WHERE earlier.organization_id = p_organization_id AND earlier.customer_id = membership.customer_id
          AND (earlier.created_at, earlier.id) < (membership.created_at, membership.id)
      ) AS renewal
    FROM app.memberships membership
    JOIN app.customers member
      ON member.organization_id = p_organization_id AND member.id = membership.customer_id
    JOIN span ON span.id = private.member_site_at(
      p_organization_id, member.id, member.site_id, membership.created_at)
    LEFT JOIN LATERAL (
      SELECT latest.membership_plan_id FROM correction
      JOIN app.memberships latest
        ON latest.organization_id = p_organization_id AND latest.id = correction.membership_id
      WHERE correction.original_id = membership.id AND correction.created_at < span.ends
      ORDER BY correction.created_at DESC, correction.payment_id DESC LIMIT 1
    ) fixed ON true
    WHERE membership.organization_id = p_organization_id AND NOT membership.imported_from_file
      AND membership.created_at >= (SELECT starts FROM bounds)
      AND membership.created_at < (SELECT ends FROM bounds)
      AND membership.created_at >= span.starts AND membership.created_at < span.ends
      AND NOT EXISTS (SELECT 1 FROM correction WHERE correction.membership_id = membership.id)
  ), owed AS MATERIALIZED (
    SELECT period.id, period.customer_id, period.price_minor, period.created_at, period.cancelled_at,
      member.site_id AS current_site_id
    FROM app.membership_periods period
    JOIN app.customers member
      ON member.organization_id = p_organization_id AND member.id = period.customer_id
    WHERE period.organization_id = p_organization_id
      AND period.created_at < (SELECT ends FROM bounds)
      AND period.price_minor > 0 AND period.exempt_reason IS NULL AND period.status <> 'exempt'
      AND (period.status <> 'cancelled' OR period.cancelled_at >= (SELECT first_end FROM bounds))
      AND NOT EXISTS (
        SELECT 1 FROM app.payments payment
        LEFT JOIN app.payment_reversals reversal
          ON reversal.organization_id = p_organization_id AND reversal.payment_id = payment.id
        WHERE payment.organization_id = p_organization_id AND payment.membership_period_id = period.id
          AND payment.received_at < (SELECT first_end FROM bounds) AND reversal.id IS NULL
      )
  ), corrected_root AS MATERIALIZED (
    SELECT DISTINCT COALESCE(link.root_payment_id, reversal.payment_id) AS id
    FROM app.payment_reversals reversal
    LEFT JOIN app.payment_replacements link
      ON link.organization_id = p_organization_id AND link.payment_id = reversal.payment_id
    WHERE reversal.organization_id = p_organization_id
      AND reversal.reversed_at < (SELECT ends FROM bounds)
  )
  SELECT sold.site_id, CASE sold.sign WHEN 1 THEN 'paid' ELSE 'cancelled' END, NULL::text, NULL::text,
    1::bigint, sold.sign * sold.amount_minor, sold.member_id, sold.id::text, sold.occurred_at
  FROM sold

  UNION ALL
  SELECT sold.site_id, 'membership_money', sold.membership_plan_id::text, sold.plan_name,
    sold.sign::bigint, membership_lines.amount_minor, sold.member_id, sold.id::text, sold.occurred_at
  FROM sold
  JOIN (
    SELECT line.id, line.sign, sum(line.amount_minor)::bigint AS amount_minor FROM line
    WHERE line.kind IN ('membership', 'discount', 'supplement') GROUP BY line.id, line.sign
  ) membership_lines ON membership_lines.id = sold.id AND membership_lines.sign = sold.sign

  UNION ALL
  SELECT sold.site_id, 'offer', sold.offer_id::text, sold.offer_name,
    (sold.sign = 1)::int::bigint, membership_lines.amount_minor, sold.member_id, sold.id::text, sold.occurred_at
  FROM sold
  JOIN (
    SELECT line.id, line.sign, sum(line.amount_minor)::bigint AS amount_minor FROM line
    WHERE line.kind IN ('membership', 'discount', 'supplement') GROUP BY line.id, line.sign
  ) membership_lines ON membership_lines.id = sold.id AND membership_lines.sign = sold.sign
  WHERE sold.offer_id IS NOT NULL

  UNION ALL
  SELECT sold.site_id, 'insurance', NULL, NULL,
    sold.sign::bigint, line.amount_minor, sold.member_id, sold.id::text, sold.occurred_at
  FROM sold JOIN line ON line.id = sold.id AND line.sign = sold.sign
  WHERE line.kind = 'insurance'

  UNION ALL
  SELECT sold.site_id, 'fee', fee.fee_id::text, fee.name,
    (sold.sign * fee.quantity)::bigint, line.amount_minor, sold.member_id, sold.id::text, sold.occurred_at
  FROM sold
  JOIN line ON line.id = sold.id AND line.sign = sold.sign AND line.kind = 'fee'
  JOIN app.member_fee_payments fee
    ON fee.organization_id = p_organization_id AND fee.payment_id = line.id
   AND fee.payment_position = line.position

  UNION ALL
  SELECT movement.site_id, 'cash_returned', NULL, NULL, 1, -movement.amount_minor,
    COALESCE(payment.customer_id, period.customer_id), payment.id::text, movement.occurred_at
  FROM app.cash_movements movement
  JOIN span ON span.id = movement.site_id
  JOIN app.payments payment
    ON payment.organization_id = p_organization_id AND payment.id = movement.payment_id
  LEFT JOIN app.membership_periods period
    ON period.organization_id = p_organization_id AND period.id = payment.membership_period_id
  WHERE movement.organization_id = p_organization_id AND movement.kind = 'returned'
    AND movement.occurred_at >= (SELECT starts FROM bounds)
    AND movement.occurred_at < (SELECT ends FROM bounds)
    AND movement.occurred_at >= span.starts AND movement.occurred_at < span.ends

  UNION ALL
  SELECT latest.collected_site_id, 'cash_due', NULL, NULL, 1, due.amount_minor,
    COALESCE(latest.customer_id, period.customer_id), latest.id::text, latest.changed_at
  FROM corrected_root
  JOIN app.payments root ON root.organization_id = p_organization_id AND root.id = corrected_root.id
  JOIN span ON span.id = root.collected_site_id
  CROSS JOIN LATERAL (
    SELECT payment.id, payment.collected_site_id, payment.customer_id, payment.membership_period_id,
      payment.amount_minor, reversal.id IS NOT NULL AS cancelled,
      COALESCE(reversal.cash_return_tracked, true) AS tracked,
      COALESCE(reversal.reversed_at, family.created_at) AS changed_at
    FROM (
      SELECT root.id AS payment_id, NULL::timestamptz AS created_at
      UNION ALL
      SELECT link.payment_id, link.created_at FROM app.payment_replacements link
      WHERE link.organization_id = p_organization_id AND link.root_payment_id = root.id
        AND link.created_at < span.ends
    ) family
    JOIN app.payments payment
      ON payment.organization_id = p_organization_id AND payment.id = family.payment_id
    LEFT JOIN app.payment_reversals reversal
      ON reversal.organization_id = p_organization_id AND reversal.payment_id = payment.id
     AND reversal.reversed_at < span.ends
    ORDER BY family.created_at DESC NULLS LAST, payment.recorded_at DESC LIMIT 1
  ) latest
  CROSS JOIN LATERAL (
    SELECT COALESCE(sum(movement.amount_minor), 0)::bigint AS amount_minor
    FROM app.cash_movements movement
    WHERE movement.organization_id = p_organization_id AND movement.occurred_at < span.ends
      AND (movement.payment_id = root.id OR movement.payment_id IN (
        SELECT link.payment_id FROM app.payment_replacements link
        WHERE link.organization_id = p_organization_id AND link.root_payment_id = root.id
      ))
  ) held
  CROSS JOIN LATERAL (
    SELECT CASE WHEN latest.cancelled THEN held.amount_minor
      ELSE held.amount_minor - latest.amount_minor END AS amount_minor
  ) due
  LEFT JOIN app.membership_periods period
    ON period.organization_id = p_organization_id AND period.id = latest.membership_period_id
  WHERE (latest.cancelled OR latest.id <> root.id) AND latest.tracked AND due.amount_minor > 0

  UNION ALL
  SELECT span.id, CASE WHEN (
      SELECT event.action FROM app.member_archive_events event
      WHERE event.organization_id = p_organization_id AND event.customer_id = owed.customer_id
        AND event.occurred_at < span.ends
      ORDER BY event.id DESC LIMIT 1
    ) = 'archived' THEN 'unpaid_archived' ELSE 'unpaid' END,
    NULL, NULL, 1, owed.price_minor, owed.customer_id, owed.id::text, owed.created_at
  FROM owed
  JOIN span ON span.id = private.member_site_at(
    p_organization_id, owed.customer_id, owed.current_site_id,
    (SELECT here.ends FROM span here WHERE here.id = owed.current_site_id))
  WHERE owed.created_at < span.ends
    AND (owed.cancelled_at IS NULL OR owed.cancelled_at >= span.ends)
    AND NOT EXISTS (
      SELECT 1 FROM app.payments payment
      LEFT JOIN app.payment_reversals reversal
        ON reversal.organization_id = p_organization_id AND reversal.payment_id = payment.id
       AND reversal.reversed_at < span.ends
      WHERE payment.organization_id = p_organization_id AND payment.membership_period_id = owed.id
        AND payment.received_at < span.ends AND reversal.id IS NULL
    )

  UNION ALL
  SELECT span.id, CASE WHEN member.import_draft_id IS NULL THEN 'registration' ELSE 'registration_imported' END,
    NULL, NULL, 1, 0, member.id, member.id::text, member.created_at
  FROM app.customers member
  JOIN span ON span.id = private.member_site_at(
    p_organization_id, member.id, member.site_id, member.created_at)
  WHERE member.organization_id = p_organization_id
    AND member.created_at >= (SELECT starts FROM bounds)
    AND member.created_at < (SELECT ends FROM bounds)
    AND member.created_at >= span.starts AND member.created_at < span.ends

  UNION ALL
  SELECT recorded.site_id, 'plan', recorded.membership_plan_id::text, plan.name,
    1, 0, recorded.customer_id, recorded.id::text, recorded.created_at
  FROM recorded
  JOIN app.membership_plans plan
    ON plan.organization_id = p_organization_id AND plan.id = recorded.membership_plan_id

  UNION ALL
  SELECT recorded.site_id, 'renewal', NULL, NULL,
    1, 0, recorded.customer_id, recorded.id::text, recorded.created_at
  FROM recorded WHERE recorded.renewal

  UNION ALL
  SELECT span.id,
    CASE WHEN event.action = 'returned' THEN 'return'
      WHEN event.origin = 'automatic' THEN 'archive_automatic' ELSE 'departure' END,
    CASE WHEN event.action = 'archived' AND event.origin = 'manual'
      THEN COALESCE(answer.reason, 'unspecified') END,
    NULL, 1, 0, event.customer_id, event.id::text, event.occurred_at
  FROM app.member_archive_events event
  JOIN app.customers member
    ON member.organization_id = p_organization_id AND member.id = event.customer_id
  JOIN span ON span.id = private.member_site_at(
    p_organization_id, member.id, member.site_id, event.occurred_at)
  LEFT JOIN app.member_answers answer
    ON answer.organization_id = p_organization_id AND answer.archive_event_id = event.id
   AND answer.state = 'departed'
  WHERE event.organization_id = p_organization_id
    AND event.occurred_at >= (SELECT starts FROM bounds)
    AND event.occurred_at < (SELECT ends FROM bounds)
    AND event.occurred_at >= span.starts AND event.occurred_at < span.ends
    AND (event.action = 'returned' OR event.origin = 'automatic' OR answer.id IS NOT NULL)

  UNION ALL
  SELECT session.site_id, 'cash_difference', NULL, NULL, 1,
    session.counted_minor - session.expected_minor, NULL, session.id::text, session.closed_at
  FROM app.cash_sessions session
  JOIN span ON span.id = session.site_id
  WHERE session.organization_id = p_organization_id
    AND session.closed_at >= span.starts AND session.closed_at < span.ends
    AND session.counted_minor <> session.expected_minor
$$;

CREATE FUNCTION private.monthly_report(p_organization_id uuid, p_from date, p_until date)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  moment timestamptz := statement_timestamp();
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() OR NOT EXISTS (
    SELECT 1 FROM app.staff_memberships staff
    WHERE staff.organization_id = p_organization_id AND staff.auth_user_id = actor
      AND staff.role = 'owner' AND staff.revoked_at IS NULL
  ) THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;
  IF p_from IS NULL OR p_until IS NULL OR p_until <= p_from OR p_until > p_from + 31 THEN
    RETURN jsonb_build_object('state', 'invalid');
  END IF;

  RETURN jsonb_build_object(
    'state', 'ready',
    'sites', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', site.id,
        'name', site.name,
        'started', period.starts <= moment,
        'finished', period.ends <= moment,
        'missing', COALESCE((
          SELECT jsonb_agg(source.source ORDER BY source.source)
          FROM private.report_sources source
          WHERE source.available_from >= LEAST(period.ends, moment)
        ), '[]'::jsonb)
      ) ORDER BY site.name, site.id)
      FROM app.sites site
      CROSS JOIN LATERAL (
        SELECT p_from::timestamp AT TIME ZONE site.timezone AS starts,
          p_until::timestamp AT TIME ZONE site.timezone AS ends
      ) period
      WHERE site.organization_id = p_organization_id
    ), '[]'::jsonb),
    'rows', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'siteId', total.site_id, 'metric', total.metric, 'id', total.item_id, 'label', total.label,
        'count', total.item_count, 'amountMinor', total.amount_minor::text
      ))
      FROM (
        SELECT event.site_id, event.metric, event.item_id,
          (array_agg(event.item_label ORDER BY event.occurred_at DESC, event.source_id DESC))[1] AS label,
          sum(event.item_count) AS item_count, sum(event.amount_minor) AS amount_minor
        FROM private.monthly_report_events(p_organization_id, p_from, p_until, moment) event
        GROUP BY event.site_id, event.metric, event.item_id
      ) total
    ), '[]'::jsonb)
  );
END
$$;

REVOKE ALL ON FUNCTION private.member_site_at(uuid, uuid, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
REVOKE ALL ON FUNCTION private.monthly_report_events(uuid, date, date, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
REVOKE ALL ON FUNCTION private.monthly_report(uuid, date, date)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.monthly_report(uuid, date, date) TO gymtrack_runtime;

COMMIT;
