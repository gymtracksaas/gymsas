BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.payment_replacements (
  organization_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  replaces_payment_id uuid NOT NULL,
  root_payment_id uuid NOT NULL,
  created_by_auth_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_replacements_pkey PRIMARY KEY (organization_id, payment_id),
  CONSTRAINT payment_replacements_replaces_key UNIQUE (organization_id, replaces_payment_id),
  CONSTRAINT payment_replacements_payment_fkey
    FOREIGN KEY (organization_id, payment_id)
    REFERENCES app.payments (organization_id, id) ON DELETE RESTRICT
    DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT payment_replacements_replaces_fkey
    FOREIGN KEY (organization_id, replaces_payment_id)
    REFERENCES app.payments (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT payment_replacements_root_fkey
    FOREIGN KEY (organization_id, root_payment_id)
    REFERENCES app.payments (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT payment_replacements_created_by_fkey
    FOREIGN KEY (created_by_auth_user_id) REFERENCES auth.users (id) ON DELETE RESTRICT,
  CONSTRAINT payment_replacements_self_check
    CHECK (payment_id <> replaces_payment_id AND payment_id <> root_payment_id)
);

CREATE INDEX payment_replacements_root_idx
  ON app.payment_replacements (organization_id, root_payment_id);

CREATE TRIGGER payment_replacements_append_only_trigger
BEFORE UPDATE OR DELETE ON app.payment_replacements
FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();

ALTER TABLE app.payment_replacements OWNER TO postgres;
ALTER TABLE app.payment_replacements ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.payment_replacements FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.payment_replacements
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT ON app.payment_replacements TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.payment_replacements
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY payment_replacements_staff_select ON app.payment_replacements
  FOR SELECT TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    OR (
      EXISTS (
        SELECT 1 FROM app.payments payment
        WHERE payment.organization_id = payment_replacements.organization_id
          AND payment.id = payment_replacements.payment_id
      )
      AND EXISTS (
        SELECT 1 FROM app.payments payment
        WHERE payment.organization_id = payment_replacements.organization_id
          AND payment.id = payment_replacements.replaces_payment_id
      )
    )
  );

CREATE FUNCTION private.payment_cash_position(p_organization_id uuid, p_payment_id uuid)
RETURNS TABLE (held_minor bigint, due_minor bigint)
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  WITH root AS (
    SELECT COALESCE((
      SELECT link.root_payment_id FROM app.payment_replacements link
      WHERE link.organization_id = p_organization_id AND link.payment_id = p_payment_id
    ), p_payment_id) AS id
  ), family AS (
    SELECT root.id AS payment_id, NULL::uuid AS replaces_payment_id FROM root
    UNION ALL
    SELECT link.payment_id, link.replaces_payment_id
    FROM app.payment_replacements link
    JOIN root ON root.id = link.root_payment_id
    WHERE link.organization_id = p_organization_id
  ), cash AS (
    SELECT COALESCE(sum(movement.amount_minor), 0)::bigint AS held
    FROM app.cash_movements movement
    JOIN family ON family.payment_id = movement.payment_id
    WHERE movement.organization_id = p_organization_id
  ), latest AS (
    SELECT member.payment_id, member.replaces_payment_id, payment.amount_minor,
      EXISTS (
        SELECT 1 FROM app.payment_reversals reversal
        WHERE reversal.organization_id = p_organization_id AND reversal.payment_id = member.payment_id
      ) AS cancelled
    FROM family member
    JOIN app.payments payment
      ON payment.organization_id = p_organization_id AND payment.id = member.payment_id
    WHERE NOT EXISTS (
      SELECT 1 FROM family successor WHERE successor.replaces_payment_id = member.payment_id
    )
  )
  SELECT cash.held,
    COALESCE((
      SELECT CASE
        WHEN latest.cancelled AND latest.payment_id = p_payment_id THEN cash.held
        WHEN NOT latest.cancelled AND latest.replaces_payment_id = p_payment_id
          THEN greatest(cash.held - latest.amount_minor, 0)
        ELSE 0
      END
      FROM latest
    ), 0)::bigint
  FROM cash
$$;

REVOKE ALL ON FUNCTION private.payment_cash_position(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.payment_cash_position(uuid, uuid)
  TO gymtrack_runtime;

CREATE OR REPLACE FUNCTION private.record_payment_cash_movement()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  replaced_payment uuid;
  collected bigint := NEW.amount_minor;
BEGIN
  SELECT link.replaces_payment_id INTO replaced_payment
  FROM app.payment_replacements link
  WHERE link.organization_id = NEW.organization_id
    AND link.payment_id = NEW.id;

  IF replaced_payment IS NOT NULL THEN
    IF (
      SELECT count(DISTINCT COALESCE(period.customer_id, payment.customer_id))
      FROM app.payments payment
      LEFT JOIN app.membership_periods period
        ON period.organization_id = payment.organization_id
       AND period.id = payment.membership_period_id
      WHERE payment.organization_id = NEW.organization_id
        AND payment.id IN (NEW.id, replaced_payment)
    ) <> 1 THEN
      RAISE EXCEPTION 'a replacement keeps the member of the first payment'
        USING ERRCODE = '23514';
    END IF;

    SELECT NEW.amount_minor - cash.held_minor INTO collected
    FROM private.payment_cash_position(NEW.organization_id, NEW.id) AS cash;
    IF collected <= 0 THEN
      RETURN NULL;
    END IF;
  END IF;

  INSERT INTO app.cash_movements (
    organization_id, site_id, payment_id, kind, amount_minor,
    person_auth_user_id, recorded_by_auth_user_id, occurred_at, recorded_at
  ) VALUES (
    NEW.organization_id, NEW.collected_site_id, NEW.id, 'received', collected,
    NEW.recorded_by_auth_user_id, NEW.recorded_by_auth_user_id, NEW.received_at, NEW.recorded_at
  );
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION private.record_payment_return(
  p_organization_id uuid,
  p_payment_id uuid,
  p_amount_minor bigint,
  p_staff_membership_id uuid,
  p_source text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  organization_status text;
  payment app.payments%ROWTYPE;
  person uuid;
  due bigint;
  member_id uuid;
  agreement_id uuid;
  code integer;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  PERFORM 1 FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.auth_user_id = actor
    AND m.role = 'owner'
    AND m.revoked_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  SELECT o.status INTO organization_status
  FROM app.organizations o
  WHERE o.id = p_organization_id
  FOR SHARE;
  IF organization_status IS DISTINCT FROM 'active' THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;

  SELECT * INTO payment
  FROM app.payments p
  WHERE p.organization_id = p_organization_id
    AND p.id = p_payment_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  SELECT m.auth_user_id INTO person
  FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.id = p_staff_membership_id
    AND m.revoked_at IS NULL
    AND (
      m.role = 'owner'
      OR EXISTS (
        SELECT 1 FROM app.site_assignments a
        WHERE a.organization_id = m.organization_id
          AND a.staff_membership_id = m.id
          AND a.site_id = payment.collected_site_id
          AND a.revoked_at IS NULL
      )
    )
  FOR SHARE;
  IF person IS NULL THEN
    RETURN jsonb_build_object('state', 'not_found');
  END IF;

  SELECT cash.due_minor INTO due
  FROM private.payment_cash_position(p_organization_id, p_payment_id) AS cash;
  IF due <= 0
    OR p_amount_minor IS DISTINCT FROM due
    OR p_source IS NULL
    OR p_source NOT IN ('drawer', 'other')
  THEN
    RETURN jsonb_build_object('state', 'conflict');
  END IF;

  INSERT INTO app.cash_movements (
    organization_id, site_id, payment_id, kind, amount_minor,
    person_auth_user_id, source, recorded_by_auth_user_id, occurred_at
  ) VALUES (
    p_organization_id, payment.collected_site_id, p_payment_id, 'returned', -p_amount_minor,
    person, p_source, actor, now()
  );

  SELECT c.id, c.member_code, p.membership_id
  INTO member_id, code, agreement_id
  FROM app.customers c
  LEFT JOIN app.membership_periods p
    ON p.organization_id = c.organization_id
   AND p.id = payment.membership_period_id
  WHERE c.organization_id = p_organization_id
    AND c.id = COALESCE(p.customer_id, payment.customer_id);

  RETURN jsonb_build_object(
    'state', 'returned',
    'siteId', payment.collected_site_id,
    'memberId', member_id,
    'memberCode', code::text,
    'membershipId', agreement_id
  );
END
$$;

CREATE FUNCTION private.link_payment_replacement(
  p_organization_id uuid,
  p_payment_id uuid,
  p_replacement_id uuid,
  p_held_minor bigint
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  organization_status text;
  held bigint;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN 'denied';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  PERFORM 1 FROM app.staff_memberships m
  WHERE m.organization_id = p_organization_id
    AND m.auth_user_id = actor
    AND m.role = 'owner'
    AND m.revoked_at IS NULL
  FOR SHARE;
  IF NOT FOUND THEN
    RETURN 'denied';
  END IF;

  SELECT o.status INTO organization_status
  FROM app.organizations o
  WHERE o.id = p_organization_id
  FOR SHARE;
  IF organization_status IS DISTINCT FROM 'active' THEN
    RETURN 'inactive';
  END IF;

  PERFORM 1 FROM app.payments p
  WHERE p.organization_id = p_organization_id
    AND p.id = p_payment_id;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;

  IF p_replacement_id IS NULL
    OR EXISTS (
      SELECT 1 FROM app.payments p
      WHERE p.organization_id = p_organization_id
        AND p.id = p_replacement_id
    )
    OR NOT EXISTS (
      SELECT 1 FROM app.payment_reversals r
      WHERE r.organization_id = p_organization_id
        AND r.payment_id = p_payment_id
    )
    OR EXISTS (
      SELECT 1 FROM app.payment_replacements l
      WHERE l.organization_id = p_organization_id
        AND l.replaces_payment_id = p_payment_id
    )
  THEN
    RETURN 'conflict';
  END IF;

  SELECT cash.held_minor INTO held
  FROM private.payment_cash_position(p_organization_id, p_payment_id) AS cash;
  IF p_held_minor IS DISTINCT FROM held THEN
    RETURN 'conflict';
  END IF;

  INSERT INTO app.payment_replacements (
    organization_id, payment_id, replaces_payment_id, root_payment_id, created_by_auth_user_id
  ) VALUES (
    p_organization_id, p_replacement_id, p_payment_id,
    COALESCE((
      SELECT l.root_payment_id FROM app.payment_replacements l
      WHERE l.organization_id = p_organization_id
        AND l.payment_id = p_payment_id
    ), p_payment_id),
    actor
  );
  RETURN 'linked';
END
$$;

REVOKE ALL ON FUNCTION private.link_payment_replacement(uuid, uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.link_payment_replacement(uuid, uuid, uuid, bigint)
  TO gymtrack_runtime;

COMMIT;
