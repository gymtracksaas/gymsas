BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX membership_periods_org_starts_on_idx
  ON app.membership_periods (organization_id, starts_on DESC, id DESC);

COMMIT;
