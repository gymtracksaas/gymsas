BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE INDEX customers_org_first_name_prefix_idx
  ON app.customers (organization_id, lower(first_name) text_pattern_ops);

CREATE INDEX customers_org_last_name_prefix_idx
  ON app.customers (organization_id, lower(last_name) text_pattern_ops);

CREATE INDEX customers_org_phone_prefix_idx
  ON app.customers (organization_id, lower(phone) text_pattern_ops);

COMMIT;
