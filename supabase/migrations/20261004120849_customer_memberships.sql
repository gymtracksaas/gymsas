BEGIN;

CREATE TABLE app.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  site_id uuid NOT NULL,
  first_name varchar(100) NOT NULL CHECK (btrim(first_name) <> ''),
  last_name varchar(100) NOT NULL CHECK (btrim(last_name) <> ''),
  phone varchar(30),
  email varchar(255),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customers_org_site_id_key UNIQUE (organization_id, site_id, id),
  CONSTRAINT customers_site_fkey FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites(organization_id, id) ON DELETE RESTRICT
);

CREATE TABLE app.membership_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  name varchar(150) NOT NULL CHECK (btrim(name) <> ''),
  description text,
  duration_months integer NOT NULL CHECK (duration_months > 0),
  price numeric(12,2) NOT NULL CHECK (price >= 0 AND price <> 'NaN'::numeric),
  currency varchar(3) NOT NULL DEFAULT 'MAD' CHECK (currency ~ '^[A-Z]{3}$'),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT membership_plans_org_id_key UNIQUE (organization_id, id)
);

CREATE TABLE app.memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES app.organizations(id) ON DELETE RESTRICT,
  site_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  membership_plan_id uuid NOT NULL,
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'cancelled', 'suspended')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT memberships_dates_check CHECK (end_date >= start_date),
  CONSTRAINT memberships_site_fkey FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites(organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT memberships_customer_fkey FOREIGN KEY (organization_id, site_id, customer_id)
    REFERENCES app.customers(organization_id, site_id, id) ON DELETE RESTRICT,
  CONSTRAINT memberships_plan_fkey FOREIGN KEY (organization_id, membership_plan_id)
    REFERENCES app.membership_plans(organization_id, id) ON DELETE RESTRICT
);

CREATE INDEX customers_org_site_status_idx ON app.customers(organization_id, site_id, status);
CREATE INDEX membership_plans_org_active_idx ON app.membership_plans(organization_id, is_active);
CREATE INDEX memberships_org_site_status_idx ON app.memberships(organization_id, site_id, status);
CREATE INDEX memberships_customer_idx ON app.memberships(organization_id, site_id, customer_id);
CREATE INDEX memberships_plan_idx ON app.memberships(organization_id, membership_plan_id);

ALTER TABLE app.customers OWNER TO postgres;
ALTER TABLE app.membership_plans OWNER TO postgres;
ALTER TABLE app.memberships OWNER TO postgres;

ALTER TABLE app.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.customers FORCE ROW LEVEL SECURITY;
ALTER TABLE app.membership_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.membership_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE app.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.memberships FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.customers, app.membership_plans, app.memberships
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

GRANT SELECT ON app.customers, app.membership_plans, app.memberships TO gymtrack_runtime;
GRANT INSERT (organization_id, site_id, first_name, last_name, phone, email, status)
  ON app.customers TO gymtrack_runtime;
GRANT UPDATE (first_name, last_name, phone, email, status, updated_at)
  ON app.customers TO gymtrack_runtime;
GRANT INSERT (organization_id, name, description, duration_months, price, currency, is_active)
  ON app.membership_plans TO gymtrack_runtime;
GRANT UPDATE (name, description, duration_months, price, currency, is_active, updated_at)
  ON app.membership_plans TO gymtrack_runtime;
GRANT INSERT (organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status)
  ON app.memberships TO gymtrack_runtime;
GRANT UPDATE (membership_plan_id, start_date, end_date, status, updated_at)
  ON app.memberships TO gymtrack_runtime;

-- Use the existing identity -> staff membership -> site assignment path.
-- UPDATE checks both old and new rows; tenant/site/customer keys are immutable.
DO $policies$
DECLARE
  relation text;
  read_access text;
  write_access text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['customers', 'membership_plans', 'memberships'] LOOP
    read_access := format($predicate$
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.organization_id = %1$I.organization_id
          AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
          AND m.revoked_at IS NULL
          AND (m.role = 'owner' OR (m.role = 'manager' %2$s)))
    $predicate$, relation, CASE WHEN relation = 'membership_plans' THEN '' ELSE format($site$
      AND EXISTS (SELECT 1 FROM app.site_assignments a
        WHERE a.organization_id = %1$I.organization_id
          AND a.staff_membership_id = m.id AND a.site_id = %1$I.site_id
          AND a.revoked_at IS NULL)
    $site$, relation) END);
    write_access := read_access || format($active$
      AND EXISTS (SELECT 1 FROM app.organizations o
        WHERE o.id = %1$I.organization_id AND o.status = 'active')
    $active$, relation);
    IF relation = 'membership_plans' THEN
      write_access := write_access || format($owner$
        AND EXISTS (SELECT 1 FROM app.staff_memberships m
          WHERE m.organization_id = %1$I.organization_id
            AND m.auth_user_id = NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid
            AND m.role = 'owner' AND m.revoked_at IS NULL)
      $owner$, relation);
    END IF;
    EXECUTE format('CREATE POLICY %I ON app.%I FOR SELECT TO gymtrack_runtime USING (%s)',
      relation || '_staff_select', relation, read_access);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR INSERT TO gymtrack_runtime WITH CHECK (%s)',
      relation || '_staff_insert', relation, write_access);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR UPDATE TO gymtrack_runtime USING (%s) WITH CHECK (%s)',
      relation || '_staff_update', relation, write_access, write_access);
  END LOOP;
END;
$policies$;

COMMIT;
