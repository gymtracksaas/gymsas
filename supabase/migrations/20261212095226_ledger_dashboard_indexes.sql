BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE INDEX payments_org_recorded_at_idx
  ON app.payments (organization_id, recorded_at DESC, id DESC);

CREATE INDEX memberships_org_deadline_idx
  ON app.memberships (organization_id, end_date DESC, id DESC)
  WHERE status IN ('active', 'expired');

COMMIT;
