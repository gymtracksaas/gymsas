BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.member_code_counters (
  organization_id uuid NOT NULL,
  last_code integer NOT NULL,
  CONSTRAINT member_code_counters_pkey PRIMARY KEY (organization_id),
  CONSTRAINT member_code_counters_organization_id_fkey
    FOREIGN KEY (organization_id)
    REFERENCES app.organizations (id)
    ON DELETE CASCADE,
  CONSTRAINT member_code_counters_last_code_check CHECK (last_code >= 100)
);

ALTER TABLE private.member_code_counters OWNER TO postgres;
ALTER TABLE private.member_code_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.member_code_counters FORCE ROW LEVEL SECURITY;

REVOKE ALL ON private.member_code_counters
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

ALTER TABLE app.customers ADD COLUMN member_code integer;

UPDATE app.customers AS customer
SET member_code = numbered.member_code
FROM (
  SELECT
    existing.id,
    (pg_catalog.row_number() OVER (
      PARTITION BY existing.organization_id
      ORDER BY existing.created_at, existing.id
    ) + 99)::integer AS member_code
  FROM app.customers AS existing
) AS numbered
WHERE numbered.id = customer.id;

ALTER TABLE app.customers
  ALTER COLUMN member_code SET NOT NULL,
  ADD CONSTRAINT customers_member_code_check CHECK (member_code >= 100),
  ADD CONSTRAINT customers_organization_member_code_key UNIQUE (organization_id, member_code);

INSERT INTO private.member_code_counters (organization_id, last_code)
SELECT customer.organization_id, pg_catalog.max(customer.member_code)
FROM app.customers AS customer
GROUP BY customer.organization_id;

CREATE FUNCTION private.assign_member_code()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  INSERT INTO private.member_code_counters AS counter (organization_id, last_code)
  VALUES (NEW.organization_id, 100)
  ON CONFLICT (organization_id) DO UPDATE
    SET last_code = counter.last_code + 1
  RETURNING counter.last_code INTO NEW.member_code;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.assign_member_code()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER customers_assign_member_code
BEFORE INSERT ON app.customers
FOR EACH ROW
EXECUTE FUNCTION private.assign_member_code();

COMMIT;
