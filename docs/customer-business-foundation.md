# Customer business foundation review

Prepared migration: `20261004120849_customer_memberships.sql`. No hosted database was modified. No commit, push or merge request was created.

## Initial audit and decision

The repository contained organizations, sites, staff memberships and site assignments, but no customer, customer membership or membership-plan equivalent. Staff memberships remain intact. MIGRATION_DATABASE_URL was unavailable in the process environment; no remote inspection was performed. One forward migration creates the three missing tables in dependency order.

## Files for this task

- supabase/migrations/20261004120849_customer_memberships.sql (new)
- supabase/migrations/manifest.json
- supabase/migrations/README.md
- scripts/db/catalogs/20261004120849.json (new)
- scripts/db/verify-state.mjs
- scripts/db/workflow.test.mjs
- scripts/db/customer-database.test.mjs (new)
- scripts/db/test-isolated.sh
- scripts/db/new-migration.mjs
- apps/api/src/database/database.service.ts
- apps/api/test/database-security.integration.test.ts
- CONTEXT.md
- docs/customer-business-foundation.md (new)

Changes from the preceding manual-DEV workflow task are separate and remain in the worktree.

## Relations and deletion

Organizations own sites, customers and plans. A membership references its organization, site, customer and plan. The composite customer FK includes organization_id, site_id and customer_id; the composite plan FK includes organization_id and membership_plan_id. Both customers and memberships reference sites by organization_id and site_id. This prevents mixed tenants and mismatched customer sites. Composite unique keys supply the FK targets.

All new FKs use ON DELETE RESTRICT. Existing organization/site cascade behavior cannot silently remove customer history while these restrictive references exist. Runtime receives neither DELETE nor TRUNCATE.

## RLS policies

Each table has three policies: <table>_staff_select, <table>_staff_insert and <table>_staff_update, for nine policies total. The migration's DO block generates explicit policies; it installs no permanent authorization helper.

The existing transaction-local gymtrack.auth_user_id is checked against an unrevoked staff membership. Owners have organization access. Managers need an unrevoked assignment to the row's site for customers and memberships; they can only read organization plans. Plan writes additionally require owner role. Reads do not require active organization status; INSERT and both UPDATE predicates do. Missing identity, revoked staff, foreign tenants and Platform Admin without staff membership confer no access. All three tables have ENABLE/FORCE RLS and owner postgres.

Runtime gets SELECT and narrow column INSERT/UPDATE. IDs, tenant/site/customer keys and creation times cannot be changed by runtime. No privileged runtime-role attributes, role memberships, schema creation or migration privileges are added.

## Indexes and checks

Besides PK/unique indexes, five indexes cover organization/site/status, plan activity, membership customer and membership plan lookups. The leading organization key serves tenant queries without redundant single-column indexes.

Customer names and plan names cannot be blank. Customer status is active/inactive; membership status is active/expired/cancelled/suspended. Duration must be positive; price is numeric(12,2), nonnegative and not NaN. Currency defaults to MAD and must have three uppercase letters. Dates are NOT NULL with end_date >= start_date. Names/contact fields are bounded; no additional personal data is stored.

## Catalog and verifier

The new catalog includes all seven business tables' columns, PK/FK/CHECK definitions, indexes, policies and exact runtime column privileges. Historical catalogs are unchanged. The inspector scans the seven known tables, while expected table sets follow the live registered history prefix. The prior eight-migration state is still valid before application; full post-apply verification requires the ninth migration. Dangerous TRUNCATE/REFERENCES/TRIGGER/MAINTAIN privileges are explicitly rejected. API readiness now requires all seven tables to have effective forced RLS and checks that runtime owns none of them.

## Validation

- pnpm --config.verify-deps-before-run=false db:new customer_memberships: completed using the pinned Supabase CLI after a Windows cache-access retry. The existing workflow was retained; new-migration.mjs now selects Git Bash on Windows.
- pnpm --config.verify-deps-before-run=false db:register: passed; historic checksums preserved.
- node --test --test-reporter=tap scripts/tests/*.test.mjs scripts/db/*.test.mjs scripts/delivery/*.test.mjs: 59 passed, 0 failed; five opt-in database tests skipped in this command.
- PowerShell: $env:GYMTRACK_CUSTOMER_TEST_PG_BIN='C:/Program Files/PostgreSQL/12/bin'; node --test scripts/db/customer-database.test.mjs: five real PostgreSQL tests passed. Each run starts/stops its own disposable loopback cluster; no hosted credential is read. Exact new catalog data is compared with PostgreSQL observations.
- pnpm --config.verify-deps-before-run=false check:api: lint, TypeScript, 53 unit tests, 22 HTTP tests and build passed.
- pnpm --config.verify-deps-before-run=false check: web lint/TypeScript passed; existing frontend architecture tests fail on Windows path handling, so this complete command is not green.
- git diff --check: passed.

Initial local DB attempts failed because Windows sandbox token creation blocked pg_ctl and a piped subprocess kept an inherited stream open. The authorized local retry and corrected runner pass. No remote operation was substituted.

The real DB evidence here is PostgreSQL 12.18, not the project's PostgreSQL 16+ creator-role proof. test-isolated.sh now runs the new five-test suite using its PostgreSQL binaries after the existing integration suite; that 16+ gate must still run in its supported environment. Node on this workstation is 24.21.0 rather than pinned 24.18.0.

## Decisions and limits

No automatic expiration, payment table, date arithmetic or billing logic is introduced. Membership dates and statuses are explicit. updated_at defaults at creation and must be maintained by future application writes; no new trigger convention is introduced. Plans may be edited; price/duration snapshots for historical purchases are a later business decision. Currency format validation is not an ISO currency registry check. Changing a customer's tenant/site is deliberately not granted.

Apply this migration before deploying the new API readiness requirement. The PostgreSQL 16+ validation and review must finish before shared DEV application.

The reviewed next command is `pnpm db:apply:dev`, with the approved migration credential supplied securely. IT WAS NOT RUN. No PROD activation or release is authorized by this work.

## Complete migration SQL

```sql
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
```
