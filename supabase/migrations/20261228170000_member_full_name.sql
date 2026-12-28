BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.customers
  ADD COLUMN full_name varchar(201);

UPDATE app.customers
SET full_name = btrim(concat_ws(' ', NULLIF(btrim(first_name), ''), NULLIF(btrim(last_name), '')))
WHERE full_name IS NULL;

ALTER TABLE app.customers
  ALTER COLUMN full_name SET NOT NULL,
  ADD CONSTRAINT customers_full_name_check CHECK (btrim(full_name) <> ''),
  ALTER COLUMN first_name DROP NOT NULL,
  ALTER COLUMN last_name DROP NOT NULL,
  DROP CONSTRAINT customers_first_name_check,
  DROP CONSTRAINT customers_last_name_check,
  ADD CONSTRAINT customers_first_name_check CHECK (first_name IS NULL OR btrim(first_name) <> ''),
  ADD CONSTRAINT customers_last_name_check CHECK (last_name IS NULL OR btrim(last_name) <> '');

CREATE FUNCTION private.sync_customer_full_name()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
DECLARE
  combined text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.full_name IS NULL OR pg_catalog.btrim(NEW.full_name) = '' THEN
      combined := pg_catalog.btrim(
        pg_catalog.concat_ws(
          ' ',
          NULLIF(pg_catalog.btrim(COALESCE(NEW.first_name, '')), ''),
          NULLIF(pg_catalog.btrim(COALESCE(NEW.last_name, '')), '')
        )
      );
      IF combined <> '' THEN
        NEW.full_name := combined;
      END IF;
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.full_name IS NOT DISTINCT FROM OLD.full_name
      AND (NEW.first_name IS DISTINCT FROM OLD.first_name OR NEW.last_name IS DISTINCT FROM OLD.last_name)
    THEN
      combined := pg_catalog.btrim(
        pg_catalog.concat_ws(
          ' ',
          NULLIF(pg_catalog.btrim(COALESCE(NEW.first_name, '')), ''),
          NULLIF(pg_catalog.btrim(COALESCE(NEW.last_name, '')), '')
        )
      );
      IF combined <> '' THEN
        NEW.full_name := combined;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.sync_customer_full_name()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER customers_sync_full_name
  BEFORE INSERT OR UPDATE ON app.customers
  FOR EACH ROW
  EXECUTE FUNCTION private.sync_customer_full_name();

CREATE FUNCTION private.member_search_words(full_name text, first_name text, last_name text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
DECLARE
  normalized text;
  words text[];
  word_count integer;
  suffixes text := '';
  i integer;
BEGIN
  IF first_name IS NOT NULL AND last_name IS NOT NULL THEN
    RETURN E'\n' || private.search_words(full_name)
      || E'\n' || private.search_words(last_name || ' ' || first_name)
      || E'\n';
  END IF;

  normalized := private.search_words(COALESCE(full_name, ''));
  IF normalized = '' THEN
    RETURN E'\n';
  END IF;

  words := pg_catalog.string_to_array(normalized, ' ');
  word_count := pg_catalog.array_length(words, 1);
  FOR i IN 1..word_count LOOP
    suffixes := suffixes || E'\n' || pg_catalog.array_to_string(words[i:word_count], ' ');
  END LOOP;
  RETURN suffixes || E'\n';
END;
$$;

CREATE FUNCTION private.member_search_key(full_name text, first_name text, last_name text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path = pg_catalog
AS $$
BEGIN
  IF first_name IS NOT NULL AND last_name IS NOT NULL THEN
    RETURN E'\n' || private.search_key(private.search_words(full_name))
      || E'\n' || private.search_key(private.search_words(last_name || ' ' || first_name))
      || E'\n';
  END IF;

  RETURN E'\n' || private.search_key(private.search_words(COALESCE(full_name, ''))) || E'\n';
END;
$$;

REVOKE ALL ON FUNCTION
  private.member_search_words(text, text, text),
  private.member_search_key(text, text, text)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

GRANT EXECUTE ON FUNCTION
  private.member_search_words(text, text, text),
  private.member_search_key(text, text, text)
  TO gymtrack_runtime;

ALTER TABLE app.customers
  ALTER COLUMN search_words
    SET EXPRESSION AS (private.member_search_words(full_name, first_name, last_name)),
  ALTER COLUMN search_key
    SET EXPRESSION AS (private.member_search_key(full_name, first_name, last_name));

GRANT INSERT (full_name) ON app.customers TO gymtrack_runtime;
GRANT UPDATE (full_name) ON app.customers TO gymtrack_runtime;

DROP FUNCTION private.payment_receipt_details(uuid, uuid[]);

CREATE FUNCTION private.payment_receipt_details(p_organization_id uuid, p_payment_ids uuid[])
RETURNS TABLE (
  payment_id uuid,
  collected_site_id uuid,
  site_name text,
  timezone text,
  member_code integer,
  full_name text,
  first_name text,
  last_name text,
  period_start date,
  period_end date
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
  permissions text[] := ARRAY[]::text[];
  site_ids uuid[];
  reads_all boolean;
  reads_members boolean;
  reads_payments boolean;
  collects boolean;
BEGIN
  IF actor IS NULL OR cardinality(p_payment_ids) > 101
    OR NOT private.credential_gate_allows_business_access()
  THEN RETURN; END IF;

  SELECT * INTO staff FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id AND m.auth_user_id = actor
      AND m.revoked_at IS NULL;
  IF NOT FOUND THEN RETURN; END IF;

  IF staff.custom_role_id IS NOT NULL THEN
    permissions := ARRAY(SELECT p.permission_key FROM app.staff_role_permissions p
      WHERE p.staff_role_id = staff.custom_role_id);
  END IF;
  site_ids := ARRAY(SELECT a.site_id FROM app.site_assignments a
    WHERE a.organization_id = p_organization_id AND a.staff_membership_id = staff.id
      AND a.revoked_at IS NULL);
  reads_all := staff.role IS NOT DISTINCT FROM 'owner';
  reads_members := reads_all OR staff.role IS NOT DISTINCT FROM 'manager'
    OR 'members.read' = ANY (permissions);
  reads_payments := staff.role IS NOT DISTINCT FROM 'manager'
    OR permissions @> ARRAY['payments.read', 'periods.read'];
  collects := 'payments.collect' = ANY (permissions);

  RETURN QUERY
    SELECT payment.id, payment.collected_site_id, site.name::text, site.timezone::text,
      CASE WHEN reads_members THEN customer.member_code END,
      CASE WHEN reads_members THEN customer.full_name::text END,
      CASE WHEN reads_members THEN COALESCE(customer.first_name, customer.full_name)::text END,
      CASE WHEN reads_members THEN COALESCE(customer.last_name, '')::text END,
      period.starts_on, period.ends_on_exclusive - 1
    FROM app.payments payment
    JOIN app.membership_periods period
      ON period.organization_id = payment.organization_id
      AND period.id = payment.membership_period_id
    JOIN app.customers customer
      ON customer.organization_id = period.organization_id
      AND customer.id = period.customer_id
    JOIN app.sites site
      ON site.organization_id = payment.organization_id
      AND site.id = payment.collected_site_id
    WHERE payment.organization_id = p_organization_id
      AND payment.id = ANY (p_payment_ids)
      AND (
        reads_all
        OR (
          (payment.collected_site_id = ANY (site_ids) OR period.site_id = ANY (site_ids))
          AND (reads_payments OR (collects AND payment.recorded_by_auth_user_id = actor))
        )
      );
END;
$$;

REVOKE EXECUTE ON FUNCTION private.payment_receipt_details(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.payment_receipt_details(uuid, uuid[])
  TO gymtrack_runtime;

COMMIT;
