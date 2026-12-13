BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX payments_summary_collector_groups_idx
  ON app.payments (organization_id, collected_site_id, recorded_by_auth_user_id)
  WHERE amount_minor > 0;

COMMIT;
