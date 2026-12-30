BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.organization_fees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE CASCADE,
  name text NOT NULL,
  price_minor bigint NOT NULL,
  required boolean NOT NULL DEFAULT false,
  repeatable boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  active_slot smallint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organization_fees_org_id_key UNIQUE (organization_id, id),
  CONSTRAINT organization_fees_active_slot_key UNIQUE (organization_id, active_slot),
  CONSTRAINT organization_fees_name_check CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 100),
  CONSTRAINT organization_fees_price_check CHECK (price_minor BETWEEN 1 AND 999999999999),
  CONSTRAINT organization_fees_slot_check CHECK (
    (active AND active_slot IS NOT NULL AND active_slot BETWEEN 1 AND 20) OR (NOT active AND active_slot IS NULL)
  )
);
CREATE UNIQUE INDEX organization_fees_active_name_key ON app.organization_fees (organization_id, lower(name)) WHERE active;
CREATE INDEX organization_fees_list_idx ON app.organization_fees (organization_id, active DESC, created_at DESC, id DESC);

CREATE FUNCTION private.assign_organization_fee_slot() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.organization_id::text, 230026));
  IF NOT NEW.active THEN
    NEW.active_slot := NULL;
  ELSIF TG_OP = 'UPDATE' AND OLD.active THEN
    NEW.active_slot := OLD.active_slot;
  ELSE
    SELECT candidate.slot INTO NEW.active_slot
    FROM generate_series(1, 20) AS candidate(slot)
    WHERE NOT EXISTS (SELECT 1 FROM app.organization_fees fee
      WHERE fee.organization_id = NEW.organization_id AND fee.active_slot = candidate.slot)
    ORDER BY candidate.slot LIMIT 1;
    IF NEW.active_slot IS NULL THEN
      RAISE EXCEPTION 'active fee limit reached' USING ERRCODE = '23505';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.assign_organization_fee_slot() FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
CREATE TRIGGER assign_organization_fee_slot BEFORE INSERT OR UPDATE OF active ON app.organization_fees
  FOR EACH ROW EXECUTE FUNCTION private.assign_organization_fee_slot();

ALTER TABLE app.organization_fees OWNER TO postgres;
ALTER TABLE app.organization_fees ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.organization_fees FORCE ROW LEVEL SECURITY;
REVOKE ALL ON app.organization_fees FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (id, organization_id, name, price_minor, required, repeatable, active, created_at, updated_at),
  INSERT (organization_id, name, price_minor, required, repeatable, active),
  UPDATE (name, price_minor, required, repeatable, active, updated_at)
  ON app.organization_fees TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.organization_fees
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));
CREATE POLICY fees_owner_select ON app.organization_fees FOR SELECT TO gymtrack_runtime
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[]));
CREATE POLICY fees_owner_insert ON app.organization_fees FOR INSERT TO gymtrack_runtime
  WITH CHECK (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (SELECT 1 FROM app.organizations organization
      WHERE organization.id = organization_fees.organization_id AND organization.status = 'active'));
CREATE POLICY fees_owner_update ON app.organization_fees FOR UPDATE TO gymtrack_runtime
  USING (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (SELECT 1 FROM app.organizations organization
      WHERE organization.id = organization_fees.organization_id AND organization.status = 'active'))
  WITH CHECK (organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (SELECT 1 FROM app.organizations organization
      WHERE organization.id = organization_fees.organization_id AND organization.status = 'active'));

ALTER TABLE app.organization_setup_checklists ADD COLUMN skipped_fees boolean NOT NULL DEFAULT false;
GRANT SELECT (skipped_fees), INSERT (skipped_fees), UPDATE (skipped_fees) ON app.organization_setup_checklists TO gymtrack_runtime;

COMMIT;
