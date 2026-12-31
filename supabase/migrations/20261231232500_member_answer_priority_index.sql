BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
CREATE INDEX membership_periods_answer_priority_idx
  ON app.membership_periods(organization_id,customer_id,site_id,created_at)
  WHERE origin='unpaid';
COMMIT;
