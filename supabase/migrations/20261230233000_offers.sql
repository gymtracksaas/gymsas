BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.organizations, app.membership_plans IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE app.offers (
  id uuid NOT NULL,
  organization_id uuid NOT NULL,
  name text NOT NULL,
  audience text NOT NULL,
  reduction text NOT NULL,
  amount_minor bigint,
  percent_off smallint,
  starts_on date,
  ends_on date,
  stopped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT offers_pkey PRIMARY KEY (id),
  CONSTRAINT offers_org_id_key UNIQUE (organization_id, id),
  CONSTRAINT offers_name_check CHECK (btrim(name) <> '' AND char_length(name) <= 100),
  CONSTRAINT offers_audience_check CHECK (audience IN ('new', 'renewal', 'all')),
  CONSTRAINT offers_reduction_check CHECK (
    CASE reduction
      WHEN 'percent' THEN amount_minor IS NULL AND percent_off IS NOT NULL AND percent_off BETWEEN 1 AND 99
      WHEN 'price' THEN percent_off IS NULL AND amount_minor IS NOT NULL AND amount_minor > 0
      WHEN 'amount' THEN percent_off IS NULL AND amount_minor IS NOT NULL AND amount_minor > 0
      ELSE false
    END
  ),
  CONSTRAINT offers_dates_check CHECK (starts_on IS NULL OR ends_on IS NULL OR starts_on <= ends_on),
  CONSTRAINT offers_organization_fkey FOREIGN KEY (organization_id)
    REFERENCES app.organizations (id) ON DELETE RESTRICT
);

CREATE TABLE app.offer_plans (
  organization_id uuid NOT NULL,
  offer_id uuid NOT NULL,
  membership_plan_id uuid NOT NULL,
  CONSTRAINT offer_plans_pkey PRIMARY KEY (organization_id, offer_id, membership_plan_id),
  CONSTRAINT offer_plans_offer_fkey FOREIGN KEY (organization_id, offer_id)
    REFERENCES app.offers (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT offer_plans_plan_fkey FOREIGN KEY (organization_id, membership_plan_id)
    REFERENCES app.membership_plans (organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX offer_plans_plan_idx ON app.offer_plans (organization_id, membership_plan_id);

ALTER TABLE app.offers OWNER TO postgres;
ALTER TABLE app.offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.offers FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.offers
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (
    id, organization_id, name, audience, reduction, amount_minor, percent_off, starts_on, ends_on, stopped_at, created_at
  ),
  INSERT (id, organization_id, name, audience, reduction, amount_minor, percent_off, starts_on, ends_on),
  UPDATE (name, audience, reduction, amount_minor, percent_off, starts_on, ends_on, stopped_at),
  DELETE
  ON app.offers TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.offers
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY offers_staff_select ON app.offers
  FOR SELECT TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_member_organization_ids())::uuid[])
  );

CREATE POLICY offers_owner_insert ON app.offers
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = offers.organization_id
        AND organization.status = 'active'
    )
  );

CREATE POLICY offers_owner_update ON app.offers
  FOR UPDATE TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = offers.organization_id
        AND organization.status = 'active'
    )
  )
  WITH CHECK (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = offers.organization_id
        AND organization.status = 'active'
    )
  );

CREATE POLICY offers_owner_delete ON app.offers
  FOR DELETE TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = offers.organization_id
        AND organization.status = 'active'
    )
  );

ALTER TABLE app.offer_plans OWNER TO postgres;
ALTER TABLE app.offer_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.offer_plans FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.offer_plans
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (organization_id, offer_id, membership_plan_id),
  INSERT (organization_id, offer_id, membership_plan_id),
  DELETE
  ON app.offer_plans TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.offer_plans
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY offer_plans_staff_select ON app.offer_plans
  FOR SELECT TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_member_organization_ids())::uuid[])
  );

CREATE POLICY offer_plans_owner_insert ON app.offer_plans
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = offer_plans.organization_id
        AND organization.status = 'active'
    )
  );

CREATE POLICY offer_plans_owner_delete ON app.offer_plans
  FOR DELETE TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = offer_plans.organization_id
        AND organization.status = 'active'
    )
  );

ALTER TABLE app.organization_setup_checklists
  ADD COLUMN skipped_offers boolean NOT NULL DEFAULT false;

GRANT SELECT (skipped_offers), INSERT (skipped_offers), UPDATE (skipped_offers)
  ON app.organization_setup_checklists TO gymtrack_runtime;

COMMIT;
