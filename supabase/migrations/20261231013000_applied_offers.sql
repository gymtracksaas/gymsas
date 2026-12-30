BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.offers IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE app.membership_periods IN ACCESS EXCLUSIVE MODE;

ALTER TABLE app.membership_periods
  ADD COLUMN offer_id uuid,
  ADD COLUMN offer_name text,
  ADD COLUMN normal_price_minor bigint,
  ADD CONSTRAINT membership_periods_offer_check CHECK (
    num_nonnulls(offer_id, offer_name, normal_price_minor) = 0
    OR (
      num_nonnulls(offer_id, offer_name, normal_price_minor) = 3
      AND price_minor > 0
      AND normal_price_minor > price_minor
    )
  ),
  ADD CONSTRAINT membership_periods_offer_fkey FOREIGN KEY (organization_id, offer_id)
    REFERENCES app.offers (organization_id, id) ON DELETE RESTRICT;

CREATE INDEX membership_periods_offer_idx
  ON app.membership_periods (organization_id, offer_id)
  WHERE offer_id IS NOT NULL;

GRANT INSERT (offer_id) ON app.membership_periods TO gymtrack_runtime;

CREATE FUNCTION private.member_offers(
  p_organization_id uuid,
  p_site_id uuid,
  p_member_id uuid,
  p_new_membership_id uuid
) RETURNS TABLE (
  offer_id uuid,
  offer_name text,
  membership_plan_id uuid,
  offer_price_minor bigint,
  ends_on date,
  created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT offer.id, offer.name, plan.id, reduced.price_minor, offer.ends_on, offer.created_at
  FROM app.sites site
  LEFT JOIN app.customers member
    ON member.organization_id = site.organization_id
   AND member.site_id = site.id
   AND member.id = p_member_id
  CROSS JOIN LATERAL (
    SELECT (now() AT TIME ZONE site.timezone)::date AS today,
      member.import_draft_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM app.memberships earlier
        WHERE earlier.organization_id = site.organization_id
          AND earlier.customer_id = member.id
          AND earlier.status <> 'cancelled'
          AND earlier.id IS DISTINCT FROM p_new_membership_id
      ) AS returning_member
  ) person
  JOIN app.offers offer
    ON offer.organization_id = site.organization_id
   AND offer.stopped_at IS NULL
   AND offer.starts_on <= person.today
   AND (offer.ends_on IS NULL OR offer.ends_on >= person.today)
   AND offer.audience IN ('all', CASE WHEN person.returning_member THEN 'renewal' ELSE 'new' END)
  JOIN app.offer_plans chosen
    ON chosen.organization_id = offer.organization_id
   AND chosen.offer_id = offer.id
  JOIN app.membership_plans plan
    ON plan.organization_id = chosen.organization_id
   AND plan.id = chosen.membership_plan_id
   AND plan.is_active
  CROSS JOIN LATERAL (SELECT round(plan.price * 100)::bigint AS price_minor) normal
  CROSS JOIN LATERAL (
    SELECT CASE offer.reduction
      WHEN 'percent' THEN normal.price_minor * (100 - offer.percent_off) / 100
      WHEN 'amount' THEN normal.price_minor - offer.amount_minor
      ELSE offer.amount_minor
    END AS price_minor
  ) reduced
  WHERE site.organization_id = p_organization_id
    AND site.id = p_site_id
    AND (p_member_id IS NULL OR member.id IS NOT NULL)
    AND reduced.price_minor > 0
    AND reduced.price_minor < normal.price_minor
    AND private.credential_gate_allows_business_access()
    AND p_organization_id = ANY (private.actor_member_organization_ids())
$$;

REVOKE ALL ON FUNCTION private.member_offers(uuid, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.member_offers(uuid, uuid, uuid, uuid) TO gymtrack_runtime;

CREATE OR REPLACE FUNCTION private.validate_membership_period()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  agreement app.memberships%ROWTYPE;
  month_offset integer;
  expected_start date;
  expected_end date;
  expected_price bigint;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.origin := CASE
      WHEN NEW.status = 'exempt' OR NEW.exempt_reason IS NOT NULL OR NEW.price_minor = 0 THEN 'free'
      ELSE 'unpaid'
    END;
    NEW.cancelled_at := NULL;
    NEW.cancelled_by_auth_user_id := NULL;
    NEW.cancel_reason := NULL;
    NEW.offer_name := NULL;
    NEW.normal_price_minor := NULL;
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
  IF agreement.imported_from_file THEN
    RAISE EXCEPTION 'Imported agreement cannot be billed' USING ERRCODE = '23514';
  END IF;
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
  expected_price := agreement.price_minor;
  IF NEW.offer_id IS NOT NULL THEN
    SELECT offered.offer_name, offered.offer_price_minor INTO NEW.offer_name, expected_price
    FROM private.member_offers(NEW.organization_id, NEW.site_id, NEW.customer_id, NEW.membership_id) offered
    WHERE offered.offer_id = NEW.offer_id AND offered.membership_plan_id = agreement.membership_plan_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'offer unavailable' USING ERRCODE = '23514'; END IF;
    NEW.normal_price_minor := agreement.price_minor;
  END IF;
  IF NEW.starts_on <> expected_start
    OR NEW.ends_on_exclusive <> expected_end
    OR NEW.ends_on_exclusive > agreement.end_date + 1
    OR NEW.due_date <> NEW.starts_on
    OR NEW.price_minor <> expected_price
    OR agreement.currency <> 'MAD'
  THEN RAISE EXCEPTION 'coverage conflicts with agreement' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION private.record_changed_price_payment(
  p_organization_id uuid,
  p_payment_id uuid,
  p_period_id uuid,
  p_site_id uuid,
  p_original_minor bigint,
  p_changed_minor bigint,
  p_reason text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  reason text := btrim(COALESCE(p_reason, ''));
  period_price bigint;
  plan_name text;
  has_offer boolean;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN 'denied';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  PERFORM 1 FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.auth_user_id = actor
    AND m.revoked_at IS NULL
    AND (
      m.role = 'owner'
      OR EXISTS (
        SELECT 1 FROM app.staff_role_permissions granted
        WHERE granted.staff_role_id = m.custom_role_id
          AND granted.permission_key = 'payments.price.change'
      )
    )
  FOR SHARE;
  IF NOT FOUND
    OR NOT private.can_insert_payment(p_organization_id, p_period_id, p_site_id, actor, now(), NULL)
  THEN
    RETURN 'denied';
  END IF;

  SELECT period.price_minor, COALESCE(NULLIF(btrim(plan.name), ''), 'Abonnement'), period.offer_id IS NOT NULL
  INTO period_price, plan_name, has_offer
  FROM app.membership_periods period
  LEFT JOIN app.memberships membership
    ON membership.organization_id = period.organization_id
   AND membership.id = period.membership_id
  LEFT JOIN app.membership_plans plan
    ON plan.organization_id = membership.organization_id
   AND plan.id = membership.membership_plan_id
  WHERE period.organization_id = p_organization_id
    AND period.id = p_period_id;

  IF p_payment_id IS NULL
    OR has_offer
    OR period_price IS DISTINCT FROM p_original_minor
    OR p_changed_minor IS NULL
    OR p_changed_minor <= 0
    OR p_changed_minor = period_price
    OR reason = ''
    OR char_length(reason) > 500
  THEN
    RETURN 'conflict';
  END IF;

  INSERT INTO app.payments (
    id, organization_id, membership_period_id, line_count, amount_minor, received_at,
    recorded_by_auth_user_id, collected_site_id, original_price_minor, changed_price_minor, price_change_reason
  ) VALUES (
    p_payment_id, p_organization_id, p_period_id, 2, p_changed_minor, now(),
    actor, p_site_id, period_price, p_changed_minor, reason
  );

  INSERT INTO app.payment_lines (
    organization_id, payment_id, position, kind, label, amount_minor, membership_period_id
  ) VALUES
    (p_organization_id, p_payment_id, 1, 'membership', plan_name, period_price, p_period_id),
    (p_organization_id, p_payment_id, 2,
      CASE WHEN p_changed_minor < period_price THEN 'discount' ELSE 'supplement' END,
      CASE WHEN p_changed_minor < period_price THEN 'Réduction' ELSE 'Supplément' END,
      p_changed_minor - period_price, NULL);

  RETURN 'recorded';
END
$$;

COMMIT;
