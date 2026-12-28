BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.organizations
  ADD COLUMN address text,
  ADD COLUMN logo_version uuid,
  ADD CONSTRAINT organizations_address_check CHECK (
    address IS NULL OR (btrim(address) <> '' AND char_length(address) <= 300)
  );

GRANT UPDATE (address, logo_version) ON app.organizations TO gymtrack_runtime;

CREATE FUNCTION private.enforce_owner_organization_update() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog
AS $$
BEGIN
  IF current_user = 'gymtrack_runtime' AND NOT (SELECT private.actor_is_platform_admin()) THEN
    IF NEW.slug IS DISTINCT FROM OLD.slug
      OR NEW.email IS DISTINCT FROM OLD.email
      OR NEW.currency IS DISTINCT FROM OLD.currency
      OR NEW.timezone IS DISTINCT FROM OLD.timezone
      OR NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'Owners can only update organization details and logo'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.enforce_owner_organization_update() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.enforce_owner_organization_update() TO gymtrack_runtime;

CREATE TRIGGER organizations_owner_update_guard
  BEFORE UPDATE ON app.organizations
  FOR EACH ROW
  EXECUTE FUNCTION private.enforce_owner_organization_update();

CREATE POLICY owner_organizations_update ON app.organizations
  FOR UPDATE TO gymtrack_runtime
  USING (
    id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND status = 'active'
  )
  WITH CHECK (
    id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND status = 'active'
  );

COMMIT;
