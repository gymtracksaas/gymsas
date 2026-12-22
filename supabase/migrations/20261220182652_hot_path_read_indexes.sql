BEGIN;

SET LOCAL lock_timeout = '5s';

SET LOCAL statement_timeout = '30s';

CREATE INDEX IF NOT EXISTS customers_org_lower_first_name_idx
  ON app.customers (organization_id, lower(first_name) text_pattern_ops);

CREATE INDEX IF NOT EXISTS customers_org_lower_last_name_idx
  ON app.customers (organization_id, lower(last_name) text_pattern_ops);

CREATE INDEX IF NOT EXISTS customers_org_lower_phone_idx
  ON app.customers (organization_id, lower(phone) text_pattern_ops)
  WHERE phone IS NOT NULL;

CREATE INDEX IF NOT EXISTS staff_memberships_org_user_created_idx
  ON app.staff_memberships (organization_id, auth_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS announcement_sites_org_site_idx
  ON app.announcement_sites (organization_id, site_id, announcement_id);

COMMIT;
