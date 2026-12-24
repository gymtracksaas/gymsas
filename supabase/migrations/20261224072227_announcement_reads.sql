BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.announcements
  ADD COLUMN reads_tracked boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT announcements_org_id_reads_tracked_key UNIQUE (organization_id, id, reads_tracked);

ALTER TABLE app.announcements ALTER COLUMN reads_tracked SET DEFAULT true;

GRANT SELECT (reads_tracked) ON app.announcements TO gymtrack_runtime;

CREATE TABLE app.announcement_reads (
  organization_id uuid NOT NULL,
  announcement_id uuid NOT NULL,
  staff_membership_id uuid NOT NULL,
  read_at timestamptz NOT NULL DEFAULT now(),
  reads_tracked boolean NOT NULL DEFAULT true CHECK (reads_tracked),
  PRIMARY KEY (organization_id, announcement_id, staff_membership_id),
  CONSTRAINT announcement_reads_announcement_fkey
    FOREIGN KEY (organization_id, announcement_id, reads_tracked)
    REFERENCES app.announcements (organization_id, id, reads_tracked) ON DELETE CASCADE,
  CONSTRAINT announcement_reads_member_fkey
    FOREIGN KEY (organization_id, staff_membership_id) REFERENCES app.staff_memberships (organization_id, id)
);

CREATE INDEX announcement_reads_org_member_idx
  ON app.announcement_reads (organization_id, staff_membership_id, announcement_id);

ALTER TABLE app.announcement_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.announcement_reads FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.announcement_reads
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (organization_id, announcement_id, staff_membership_id, read_at),
  INSERT (organization_id, announcement_id, staff_membership_id)
  ON app.announcement_reads TO gymtrack_runtime;

CREATE POLICY announcement_reads_read ON app.announcement_reads
  FOR SELECT TO gymtrack_runtime
  USING (
    (SELECT private.credential_gate_allows_business_access())
    AND (
      organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR staff_membership_id = ANY ((SELECT private.actor_staff_membership_ids())::uuid[])
    )
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcement_reads.organization_id AND o.status = 'active'
    )
  );

CREATE POLICY announcement_reads_record ON app.announcement_reads
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    (SELECT private.credential_gate_allows_business_access())
    AND staff_membership_id = ANY ((SELECT private.actor_staff_membership_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.announcements a
      JOIN app.organizations o ON o.id = a.organization_id AND o.status = 'active'
      WHERE a.organization_id = announcement_reads.organization_id
        AND a.id = announcement_reads.announcement_id
        AND a.reads_tracked
        AND a.withdrawn_at IS NULL
        AND a.published_at <= now()
        AND (a.expires_at IS NULL OR a.expires_at > now())
    )
  );

COMMIT;
