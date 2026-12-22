BEGIN;

SET LOCAL lock_timeout = '5s';

SET LOCAL statement_timeout = '30s';

DROP INDEX IF EXISTS app.customers_org_lower_first_name_idx;

DROP INDEX IF EXISTS app.customers_org_lower_last_name_idx;

DROP INDEX IF EXISTS app.customers_org_lower_phone_idx;

COMMIT;
