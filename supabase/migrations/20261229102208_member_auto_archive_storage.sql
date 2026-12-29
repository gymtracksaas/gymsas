BEGIN;

SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

CREATE TABLE private.member_auto_archive_work (
  organization_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  next_action_at timestamptz,
  kept_on date,
  notice_revision uuid,
  notice_delivered_at timestamptz,
  PRIMARY KEY (organization_id, customer_id),
  FOREIGN KEY (organization_id, customer_id)
    REFERENCES app.customers (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT member_auto_archive_notice_pair CHECK (
    (notice_revision IS NULL) = (notice_delivered_at IS NULL)
  ),
  CONSTRAINT member_auto_archive_notice_current CHECK (notice_revision = revision),
  CONSTRAINT member_auto_archive_notice_delay CHECK (
    next_action_at >= notice_delivered_at + interval '168 hours'
  ),
  CONSTRAINT member_auto_archive_finite_dates CHECK (
    isfinite(next_action_at) IS NOT FALSE AND isfinite(kept_on) IS NOT FALSE
    AND isfinite(notice_delivered_at) IS NOT FALSE
  )
);

CREATE INDEX member_auto_archive_due_idx
  ON private.member_auto_archive_work (next_action_at, organization_id, customer_id)
  WHERE next_action_at IS NOT NULL;

CREATE TABLE private.member_auto_archive_lease (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  owner_id uuid NOT NULL,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at))
);

ALTER TABLE private.member_auto_archive_work OWNER TO postgres;
ALTER TABLE private.member_auto_archive_work ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.member_auto_archive_work FORCE ROW LEVEL SECURITY;
ALTER TABLE private.member_auto_archive_lease OWNER TO postgres;
ALTER TABLE private.member_auto_archive_lease ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.member_auto_archive_lease FORCE ROW LEVEL SECURITY;

REVOKE ALL ON private.member_auto_archive_work, private.member_auto_archive_lease
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

COMMIT;
