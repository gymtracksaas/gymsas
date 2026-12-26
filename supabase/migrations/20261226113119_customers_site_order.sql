BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX customers_org_site_created_at_idx
  ON app.customers (organization_id, site_id, created_at DESC, id DESC);

COMMIT;
