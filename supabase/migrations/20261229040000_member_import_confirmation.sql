BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.member_import_drafts
  ADD COLUMN confirmed_at timestamptz,
  ADD COLUMN preview_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN run_token uuid,
  ADD COLUMN run_lease_until timestamptz,
  ADD COLUMN imported_count integer NOT NULL DEFAULT 0,
  ADD COLUMN refused_count integer NOT NULL DEFAULT 0,
  ADD COLUMN skipped_count integer NOT NULL DEFAULT 0,
  ADD COLUMN waiting_count integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT member_import_drafts_preview_counts_check CHECK (jsonb_typeof(preview_counts) = 'object'),
  ADD CONSTRAINT member_import_drafts_imported_count_check CHECK (imported_count >= 0),
  ADD CONSTRAINT member_import_drafts_refused_count_check CHECK (refused_count >= 0),
  ADD CONSTRAINT member_import_drafts_skipped_count_check CHECK (skipped_count >= 0),
  ADD CONSTRAINT member_import_drafts_waiting_count_check CHECK (waiting_count >= 0),
  ADD CONSTRAINT member_import_drafts_run_lease_check CHECK ((run_token IS NULL) = (run_lease_until IS NULL));

ALTER TABLE app.member_import_rows
  ADD COLUMN outcome text,
  ADD COLUMN refusal_reason text,
  ADD COLUMN customer_id uuid,
  ADD CONSTRAINT member_import_rows_outcome_check
    CHECK (outcome IS NULL OR outcome IN ('waiting', 'imported', 'refused', 'skipped')),
  ADD CONSTRAINT member_import_rows_refusal_reason_check
    CHECK (refusal_reason IS NULL OR refusal_reason IN ('DUPLICATE_MEMBER', 'DUPLICATE_ROW', 'INVALID_ROW')),
  ADD CONSTRAINT member_import_rows_refusal_outcome_check
    CHECK (outcome IS NULL OR (outcome = 'refused') = (refusal_reason IS NOT NULL)),
  ADD CONSTRAINT member_import_rows_customer_outcome_check
    CHECK (outcome IS NULL OR (outcome = 'imported') = (customer_id IS NOT NULL)),
  ADD CONSTRAINT member_import_rows_customer_fkey
    FOREIGN KEY (organization_id, customer_id)
    REFERENCES app.customers (organization_id, id) ON DELETE RESTRICT;

CREATE UNIQUE INDEX member_import_rows_customer_link_idx
  ON app.member_import_rows (organization_id, customer_id)
  WHERE customer_id IS NOT NULL;

CREATE INDEX member_import_rows_draft_outcome_idx
  ON app.member_import_rows (draft_id, outcome, row_number);

CREATE INDEX member_import_drafts_confirmed_idx
  ON app.member_import_drafts (confirmed_at)
  WHERE confirmed_at IS NOT NULL;

GRANT INSERT (id) ON app.customers TO gymtrack_runtime;

CREATE FUNCTION private.purge_expired_member_import_rows()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  removed integer := 0;
  batch integer;
BEGIN
  LOOP
    WITH expired AS (
      SELECT import_row.id
      FROM app.member_import_rows AS import_row
      JOIN app.member_import_drafts AS draft
        ON draft.organization_id = import_row.organization_id AND draft.id = import_row.draft_id
      WHERE draft.confirmed_at IS NOT NULL
        AND draft.confirmed_at <= now() - interval '7 days'
        AND draft.status IN ('importing', 'imported')
        AND (draft.run_lease_until IS NULL OR draft.run_lease_until <= now())
      ORDER BY import_row.id
      LIMIT 1000
      FOR UPDATE OF draft, import_row SKIP LOCKED
    )
    DELETE FROM app.member_import_rows AS import_row
    USING expired
    WHERE import_row.id = expired.id;
    GET DIAGNOSTICS batch = ROW_COUNT;
    EXIT WHEN batch = 0;
    removed := removed + batch;
  END LOOP;
  RETURN removed;
END;
$$;

REVOKE ALL ON FUNCTION private.purge_expired_member_import_rows()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

COMMIT;
