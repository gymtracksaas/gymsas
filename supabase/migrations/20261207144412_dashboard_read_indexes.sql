BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE INDEX customers_org_created_at_idx
  ON app.customers (organization_id, created_at DESC, id DESC);

CREATE INDEX payments_org_received_at_idx
  ON app.payments (organization_id, received_at DESC, id DESC);

CREATE INDEX payment_reversals_org_reversed_at_idx
  ON app.payment_reversals (organization_id, reversed_at);

CREATE INDEX memberships_org_active_end_date_idx
  ON app.memberships (organization_id, end_date, id)
  WHERE status = 'active';

COMMIT;
