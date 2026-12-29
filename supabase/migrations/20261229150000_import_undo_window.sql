BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE private.import_saves (
  organization_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  row_number integer NOT NULL,
  customer_id uuid PRIMARY KEY,
  saved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  original_update timestamptz NOT NULL,
  UNIQUE (organization_id, draft_id, row_number)
);
CREATE INDEX import_saves_latest ON private.import_saves (organization_id, draft_id, saved_at DESC);
ALTER TABLE private.import_saves ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.import_saves FORCE ROW LEVEL SECURITY;
REVOKE ALL ON private.import_saves FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE FUNCTION private.record_import_saves() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
  INSERT INTO private.import_saves (organization_id, draft_id, row_number, customer_id, original_update)
  SELECT n.organization_id, n.draft_id, n.row_number, n.customer_id, c.updated_at
  FROM new_rows n JOIN old_rows o USING (id)
  JOIN app.customers c ON c.id = n.customer_id AND c.organization_id = n.organization_id
  JOIN app.member_import_drafts d ON d.id = n.draft_id AND d.organization_id = n.organization_id
    AND d.site_id = c.site_id AND d.status = 'importing'
  WHERE o.outcome = 'waiting' AND n.outcome = 'imported' AND c.created_at = transaction_timestamp();
  RETURN NULL;
END
$$;
REVOKE ALL ON FUNCTION private.record_import_saves() FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
CREATE TRIGGER record_import_saves AFTER UPDATE ON app.member_import_rows
REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows
FOR EACH STATEMENT EXECUTE FUNCTION private.record_import_saves();

CREATE FUNCTION private.import_undo_deadline(org uuid, draft uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT least(s.saved_at + interval '24 hours', d.confirmed_at + interval '192 hours')
  FROM app.member_import_drafts d
  JOIN app.organizations g ON g.id = d.organization_id AND g.status = 'active'
  JOIN private.import_saves s ON s.organization_id = d.organization_id AND s.draft_id = d.id
  WHERE d.organization_id = org AND d.id = draft AND d.confirmed_at IS NOT NULL
    AND d.status IN ('importing','imported')
    AND s.saved_at > statement_timestamp() - interval '24 hours'
    AND d.confirmed_at > statement_timestamp() - interval '192 hours'
    AND d.created_by_auth_user_id = nullif(current_setting('gymtrack.auth_user_id', true), '')::uuid
    AND private.credential_gate_allows_business_access()
    AND org = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
  ORDER BY s.saved_at DESC LIMIT 1
$$;

CREATE FUNCTION private.import_undo_preview(org uuid, draft uuid, after_row integer)
RETURNS TABLE (line integer, member_name text, saved timestamptz, protection text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  WITH page AS MATERIALIZED (
    SELECT s.* FROM private.import_saves s
    WHERE s.organization_id = org AND s.draft_id = draft AND s.row_number > after_row
      AND after_row BETWEEN 0 AND 100000
      AND (SELECT private.import_undo_deadline(org, draft)) > statement_timestamp()
    ORDER BY s.row_number LIMIT 51
  )
  SELECT s.row_number, c.full_name::text, s.saved_at,
    CASE
      WHEN EXISTS (SELECT FROM app.member_archive_events a WHERE a.organization_id = org AND a.customer_id = c.id) THEN 'archive'
      WHEN EXISTS (SELECT FROM app.member_site_moves m WHERE m.organization_id = org AND m.customer_id = c.id) THEN 'move'
      WHEN EXISTS (SELECT FROM app.member_reminders r WHERE r.organization_id = org AND r.customer_id = c.id) THEN 'message'
      WHEN EXISTS (SELECT FROM app.memberships m JOIN app.membership_periods p ON p.organization_id = org AND p.membership_id = m.id
        JOIN app.payments t ON t.organization_id = org AND t.membership_period_id = p.id
        WHERE m.organization_id = org AND m.site_id = c.site_id AND m.customer_id = c.id) THEN 'payment'
      WHEN EXISTS (SELECT FROM app.memberships m JOIN app.site_closure_extensions e ON e.membership_id = m.id AND e.organization_id = org
        WHERE m.organization_id = org AND m.site_id = c.site_id AND m.customer_id = c.id) THEN 'group'
      WHEN c.updated_at IS DISTINCT FROM s.original_update OR EXISTS (SELECT FROM app.memberships m
        WHERE m.organization_id = org AND m.site_id = c.site_id AND m.customer_id = c.id) THEN 'edit'
    END
  FROM page s JOIN app.customers c ON c.organization_id = org AND c.id = s.customer_id
  ORDER BY s.row_number
$$;
REVOKE ALL ON FUNCTION private.import_undo_deadline(uuid,uuid), private.import_undo_preview(uuid,uuid,integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.import_undo_deadline(uuid,uuid), private.import_undo_preview(uuid,uuid,integer)
  TO gymtrack_runtime;
COMMIT;
