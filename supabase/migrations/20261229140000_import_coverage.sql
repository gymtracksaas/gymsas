BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE INDEX membership_plans_import_name ON app.membership_plans (organization_id, lower(btrim(name))) WHERE is_active;

CREATE TABLE private.imported_coverage (
  organization_id uuid NOT NULL,
  customer_id uuid PRIMARY KEY,
  draft_id uuid NOT NULL,
  row_id uuid UNIQUE NOT NULL,
  plan_id uuid NOT NULL,
  covered_through date NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  FOREIGN KEY (organization_id, customer_id) REFERENCES app.customers(organization_id, id),
  FOREIGN KEY (organization_id, plan_id) REFERENCES app.membership_plans(organization_id, id)
);
ALTER TABLE private.imported_coverage ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.imported_coverage FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.imported_coverage FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.capture_import_coverage() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.end_date IS NULL THEN RETURN NEW; END IF;
  INSERT INTO private.imported_coverage (organization_id, customer_id, draft_id, row_id, plan_id, covered_through)
  SELECT NEW.organization_id, NEW.customer_id, NEW.draft_id, NEW.id, p.id, NEW.end_date
  FROM app.member_import_drafts d
  JOIN app.customers c ON c.organization_id = d.organization_id AND c.site_id = d.site_id AND c.id = NEW.customer_id
  JOIN app.membership_plans p ON p.organization_id = d.organization_id AND p.is_active
    AND lower(btrim(p.name)) = lower(btrim(NEW.plan_name))
  WHERE d.id = NEW.draft_id AND d.organization_id = NEW.organization_id AND d.status = 'importing'
    AND d.created_by_auth_user_id = nullif(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND c.created_at = transaction_timestamp()
    AND EXISTS (SELECT FROM app.staff_memberships m WHERE m.organization_id = d.organization_id
      AND m.auth_user_id = d.created_by_auth_user_id AND m.role = 'owner' AND m.revoked_at IS NULL)
  LIMIT 2;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid imported coverage' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END
$$;
REVOKE ALL ON FUNCTION private.capture_import_coverage() FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
CREATE TRIGGER capture_import_coverage AFTER UPDATE OF outcome ON app.member_import_rows
FOR EACH ROW WHEN (OLD.outcome = 'waiting' AND NEW.outcome = 'imported')
EXECUTE FUNCTION private.capture_import_coverage();
COMMIT;
