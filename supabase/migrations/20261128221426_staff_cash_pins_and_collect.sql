-- Issue 60 — staff cash collection permissions, org-scoped 4-digit payment PIN,
-- and the Owner toggle.
--
-- Forward-only, append-only. Three groups:
--
--   1. app.organization_cash_settings — the organization-scoped PIN toggle.
--      app.organizations keeps its Platform-Admin-only write RLS; an Owner
--      toggle must never widen it, so the toggle lives in its own table.
--   2. private.staff_cash_pins + private.staff_cash_pin_verifiers — the
--      per-staff PIN state, keyed by (organization_id, auth_user_id) so an
--      Owner reset in Org A can never touch Org B. The verifier lives in its
--      own relation readable only by its owner: a DELETE whose WHERE clause
--      references the target columns also applies the SELECT policies, so an
--      Owner-scoped reset requires Owner visibility of the PIN row itself,
--      and splitting the verifier out keeps it out of that visibility.
--      Replaces private.owner_cash_codes (left untouched: the default
--      cash_pin_required = false keeps existing organizations able to collect
--      while each staff member re-sets a 4-digit PIN).
--   3. payments.collect / payments.summary.read — storable custom-role keys,
--      with site-scoped INSERT branches on app.payments and
--      app.period_settlements and a collector branch on the
--      app.membership_periods and app.payments SELECT policies so a collector
--      can read back the receipt it just recorded. app.payment_reversals
--      INSERT stays strictly Owner-only: no policy here touches it, and no
--      branch below admits a custom role to a reversal.
--
-- Predicate style follows 20261019220000_financial_permissions.sql: every
-- branch re-derives the LIVE membership (revoked_at IS NULL) bound to the
-- caller through the transaction-local gymtrack.auth_user_id setting, and the
-- site-scoped branches require a LIVE assignment for the row's own site. The
-- organization and the site come from the guarded row, never from a request
-- value, so a forged header cannot widen them.
--
-- No existing policy's admitted set is narrowed; no grant is removed; the
-- FORCE ROW LEVEL SECURITY, CHECK constraints, triggers and append-only
-- financial history of the touched financial tables are preserved unchanged.
BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Organization cash-PIN settings.
-- ---------------------------------------------------------------------------

CREATE TABLE app.organization_cash_settings (
  organization_id uuid PRIMARY KEY REFERENCES app.organizations(id) ON DELETE CASCADE,
  cash_pin_required boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by_auth_user_id uuid
);

ALTER TABLE app.organization_cash_settings OWNER TO postgres;

ALTER TABLE app.organization_cash_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.organization_cash_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY organization_cash_settings_staff_select
  ON app.organization_cash_settings
  FOR SELECT
  TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o
        ON o.id = organization_cash_settings.organization_id
      WHERE m.organization_id = organization_cash_settings.organization_id
        AND m.auth_user_id =
          NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL
        AND o.status IN ('active', 'suspended')
    )
  );

CREATE POLICY organization_cash_settings_owner_insert
  ON app.organization_cash_settings
  FOR INSERT
  TO gymtrack_runtime
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o
        ON o.id = organization_cash_settings.organization_id
      WHERE m.organization_id = organization_cash_settings.organization_id
        AND m.auth_user_id =
          NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.role = 'owner'
        AND m.revoked_at IS NULL
        AND o.status = 'active'
    )
  );

CREATE POLICY organization_cash_settings_owner_update
  ON app.organization_cash_settings
  FOR UPDATE
  TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o
        ON o.id = organization_cash_settings.organization_id
      WHERE m.organization_id = organization_cash_settings.organization_id
        AND m.auth_user_id =
          NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.role = 'owner'
        AND m.revoked_at IS NULL
        AND o.status = 'active'
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o
        ON o.id = organization_cash_settings.organization_id
      WHERE m.organization_id = organization_cash_settings.organization_id
        AND m.auth_user_id =
          NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.role = 'owner'
        AND m.revoked_at IS NULL
        AND o.status = 'active'
    )
  );

REVOKE ALL ON app.organization_cash_settings
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

GRANT SELECT
  ON app.organization_cash_settings
  TO gymtrack_runtime;

GRANT INSERT (organization_id, cash_pin_required, updated_by_auth_user_id),
  UPDATE (cash_pin_required, updated_at, updated_by_auth_user_id)
  ON app.organization_cash_settings
  TO gymtrack_runtime;

-- ---------------------------------------------------------------------------
-- 2. Org-scoped staff cash PINs.
-- ---------------------------------------------------------------------------

CREATE TABLE private.staff_cash_pins (
  organization_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE CASCADE,
  auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  failures integer NOT NULL DEFAULT 0 CHECK (failures BETWEEN 0 AND 5),
  blocked_until timestamptz,
  PRIMARY KEY (organization_id, auth_user_id)
);

ALTER TABLE private.staff_cash_pins OWNER TO postgres;

ALTER TABLE private.staff_cash_pins ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.staff_cash_pins FORCE ROW LEVEL SECURITY;

-- PIN metadata is visible to the row's own staff member (active and suspended
-- organizations keep the read) and to the active Owner of the row's
-- organization, whose scoped reset deletes the row.
CREATE POLICY staff_cash_pins_select
  ON private.staff_cash_pins
  FOR SELECT
  TO gymtrack_runtime
  USING (
    staff_cash_pins.auth_user_id =
      NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    OR EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o
        ON o.id = staff_cash_pins.organization_id
      WHERE m.organization_id = staff_cash_pins.organization_id
        AND m.auth_user_id =
          NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.role = 'owner'
        AND m.revoked_at IS NULL
        AND o.status = 'active'
    )
  );

CREATE POLICY staff_cash_pins_self_insert
  ON private.staff_cash_pins
  FOR INSERT
  TO gymtrack_runtime
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o
        ON o.id = staff_cash_pins.organization_id
      WHERE m.organization_id = staff_cash_pins.organization_id
        AND m.auth_user_id = staff_cash_pins.auth_user_id
        AND m.auth_user_id =
          NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL
        AND o.status = 'active'
        AND (
          m.role IN ('owner', 'manager')
          OR (
            m.custom_role_id IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM app.staff_role_permissions p
              WHERE p.staff_role_id = m.custom_role_id
                AND p.permission_key = 'payments.collect'
            )
          )
        )
    )
  );

CREATE POLICY staff_cash_pins_self_update
  ON private.staff_cash_pins
  FOR UPDATE
  TO gymtrack_runtime
  USING (
    staff_cash_pins.auth_user_id =
      NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
  )
  WITH CHECK (
    staff_cash_pins.auth_user_id =
      NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o
        ON o.id = staff_cash_pins.organization_id
      WHERE m.organization_id = staff_cash_pins.organization_id
        AND m.auth_user_id = staff_cash_pins.auth_user_id
        AND m.auth_user_id =
          NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL
        AND o.status = 'active'
        AND (
          m.role IN ('owner', 'manager')
          OR (
            m.custom_role_id IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM app.staff_role_permissions p
              WHERE p.staff_role_id = m.custom_role_id
                AND p.permission_key = 'payments.collect'
            )
          )
        )
    )
  );

-- An active Owner may delete a PIN row of their own organization only: the
-- predicate reads the row's organization_id, so a reset in Org A never touches
-- Org B, including for a dual-organization staff member.
CREATE POLICY staff_cash_pins_owner_delete
  ON private.staff_cash_pins
  FOR DELETE
  TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o
        ON o.id = staff_cash_pins.organization_id
      WHERE m.organization_id = staff_cash_pins.organization_id
        AND m.auth_user_id =
          NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.role = 'owner'
        AND m.revoked_at IS NULL
        AND o.status = 'active'
    )
  );

CREATE TABLE private.staff_cash_pin_verifiers (
  organization_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE CASCADE,
  auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  verifier text NOT NULL,
  PRIMARY KEY (organization_id, auth_user_id),
  FOREIGN KEY (organization_id, auth_user_id)
    REFERENCES private.staff_cash_pins(organization_id, auth_user_id) ON DELETE CASCADE
);

ALTER TABLE private.staff_cash_pin_verifiers OWNER TO postgres;

ALTER TABLE private.staff_cash_pin_verifiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.staff_cash_pin_verifiers FORCE ROW LEVEL SECURITY;

-- Only the row's own staff member ever reads or replaces the verifier. The
-- Owner's reset deletes the PIN metadata row, whose ON DELETE CASCADE removes
-- the verifier through the referential-integrity action; verifiers are never
-- exposed across a staff membership, not even to the Owner.
CREATE POLICY staff_cash_pin_verifiers_self
  ON private.staff_cash_pin_verifiers
  FOR SELECT
  TO gymtrack_runtime
  USING (
    staff_cash_pin_verifiers.auth_user_id =
      NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
  );

CREATE POLICY staff_cash_pin_verifiers_self_insert
  ON private.staff_cash_pin_verifiers
  FOR INSERT
  TO gymtrack_runtime
  WITH CHECK (
    staff_cash_pin_verifiers.auth_user_id =
      NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o
        ON o.id = staff_cash_pin_verifiers.organization_id
      WHERE m.organization_id = staff_cash_pin_verifiers.organization_id
        AND m.auth_user_id = staff_cash_pin_verifiers.auth_user_id
        AND m.auth_user_id =
          NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL
        AND o.status = 'active'
        AND (
          m.role IN ('owner', 'manager')
          OR (
            m.custom_role_id IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM app.staff_role_permissions p
              WHERE p.staff_role_id = m.custom_role_id
                AND p.permission_key = 'payments.collect'
            )
          )
        )
    )
  );

CREATE POLICY staff_cash_pin_verifiers_self_update
  ON private.staff_cash_pin_verifiers
  FOR UPDATE
  TO gymtrack_runtime
  USING (
    staff_cash_pin_verifiers.auth_user_id =
      NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
  )
  WITH CHECK (
    staff_cash_pin_verifiers.auth_user_id =
      NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND EXISTS (
      SELECT 1
      FROM app.staff_memberships m
      JOIN app.organizations o
        ON o.id = staff_cash_pin_verifiers.organization_id
      WHERE m.organization_id = staff_cash_pin_verifiers.organization_id
        AND m.auth_user_id = staff_cash_pin_verifiers.auth_user_id
        AND m.auth_user_id =
          NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
        AND m.revoked_at IS NULL
        AND o.status = 'active'
        AND (
          m.role IN ('owner', 'manager')
          OR (
            m.custom_role_id IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM app.staff_role_permissions p
              WHERE p.staff_role_id = m.custom_role_id
                AND p.permission_key = 'payments.collect'
            )
          )
        )
    )
  );

REVOKE ALL ON private.staff_cash_pins, private.staff_cash_pin_verifiers
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

GRANT SELECT,
  INSERT (organization_id, auth_user_id),
  UPDATE (failures, blocked_until),
  DELETE
  ON private.staff_cash_pins
  TO gymtrack_runtime;

GRANT SELECT,
  INSERT (organization_id, auth_user_id, verifier),
  UPDATE (verifier),
  DELETE
  ON private.staff_cash_pin_verifiers
  TO gymtrack_runtime;

-- ---------------------------------------------------------------------------
-- 3. Storable custom-role keys.
-- ---------------------------------------------------------------------------

ALTER TABLE app.staff_role_permissions DROP CONSTRAINT staff_role_permissions_key_check;
ALTER TABLE app.staff_role_permissions
  ADD CONSTRAINT staff_role_permissions_key_check CHECK (permission_key IN (
    'members.read', 'members.create', 'members.update',
    'plans.read',
    'memberships.read', 'memberships.create', 'memberships.update',
    'periods.read', 'periods.generate',
    'payments.read', 'payments.collect', 'payments.summary.read'
  ));

-- ---------------------------------------------------------------------------
-- 4. app.payments SELECT: the period must be visible, and the caller must hold
-- `payments.read` or `payments.collect` unless it is in the legacy
-- Owner/Manager class. A payments.collect holder reaches the period through
-- the app.membership_periods SELECT policy below, which carries its live site
-- assignment, so the receipt it just recorded is readable without holding
-- payments.read. The legacy and payments.read branches are restated unchanged.
-- ---------------------------------------------------------------------------

DROP POLICY payments_staff_select ON app.payments;

CREATE POLICY payments_staff_select ON app.payments
  FOR SELECT TO gymtrack_runtime
  USING ((
    EXISTS (
      SELECT 1
      FROM app.membership_periods period
      WHERE period.organization_id = payments.organization_id
        AND period.id = payments.membership_period_id
    )
    AND (
      EXISTS (
        SELECT 1
        FROM app.staff_memberships m
        WHERE m.organization_id = payments.organization_id
          AND m.auth_user_id =
            NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND m.role IN ('owner', 'manager')
      )
      OR EXISTS (
        SELECT 1
        FROM app.staff_memberships m
        JOIN app.staff_role_permissions p
          ON p.staff_role_id = m.custom_role_id
        WHERE m.organization_id = payments.organization_id
          AND m.auth_user_id =
            NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND m.custom_role_id IS NOT NULL
          AND p.permission_key IN ('payments.read', 'payments.collect')
      )
    )
  ));

-- ---------------------------------------------------------------------------
-- 4b. SELECT on app.membership_periods: the legacy Owner/Manager branch and
-- the periods.read custom branch are restated unchanged from
-- 20261019220000_financial_permissions.sql; a payments.collect custom branch
-- is added so the collecting role can read the period it settles, site-scoped
-- through the same live-assignment predicate.
-- ---------------------------------------------------------------------------

DROP POLICY membership_periods_staff_select ON app.membership_periods;

CREATE POLICY membership_periods_staff_select ON app.membership_periods
  FOR SELECT TO gymtrack_runtime
  USING ((
    (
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
    )
    OR (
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
          AND m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM app.site_assignments a
            WHERE a.organization_id =
              membership_periods.organization_id
              AND a.staff_membership_id = m.id
              AND a.site_id = membership_periods.site_id
              AND a.revoked_at IS NULL
          )
          AND EXISTS (
            SELECT 1
            FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key IN ('periods.read', 'payments.collect'))
      )
    )
  ));

-- ---------------------------------------------------------------------------
-- 5. app.payments INSERT: the legacy Owner/Manager branches are restated
-- unchanged; a payments.collect holder collects same-day, without a backdate
-- reason, at a period site and a collection site it is assigned to, inside an
-- active organization — the same discipline a legacy Manager is held to.
-- ---------------------------------------------------------------------------

DROP POLICY payments_staff_insert ON app.payments;

CREATE POLICY payments_staff_insert
ON app.payments
FOR INSERT
TO gymtrack_runtime
WITH CHECK (
  recorded_by_auth_user_id =
    NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid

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
        NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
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

        OR

        (
          m.custom_role_id IS NOT NULL

          AND EXISTS (
            SELECT 1
            FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'payments.collect'
          )

          AND payments.backdate_reason IS NULL

          AND (
            payments.received_at
              AT TIME ZONE collection_site.timezone
          )::date =
            (
              now()
                AT TIME ZONE collection_site.timezone
            )::date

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

-- ---------------------------------------------------------------------------
-- 6. app.period_settlements INSERT: the legacy branch is restated unchanged; a
-- payments.collect holder may attach the settlement of the receipt it just
-- recorded, site-scoped to the period's site inside an active organization.
-- ---------------------------------------------------------------------------

DROP POLICY period_settlements_staff_insert ON app.period_settlements;

CREATE POLICY period_settlements_staff_insert
ON app.period_settlements
FOR INSERT
TO gymtrack_runtime
WITH CHECK ((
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
        NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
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
        OR (
          m.custom_role_id IS NOT NULL
          AND EXISTS (
            SELECT 1
            FROM app.staff_role_permissions p
            WHERE p.staff_role_id = m.custom_role_id
              AND p.permission_key = 'payments.collect'
          )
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
));

COMMIT;
