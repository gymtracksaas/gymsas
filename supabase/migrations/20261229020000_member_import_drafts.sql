BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.member_import_drafts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  site_id uuid NOT NULL,
  created_by_auth_user_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  total_rows integer NOT NULL,
  saved_on_purpose boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT member_import_drafts_pkey PRIMARY KEY (id),
  CONSTRAINT member_import_drafts_organization_id_fkey FOREIGN KEY (organization_id)
    REFERENCES app.organizations (id) ON DELETE RESTRICT,
  CONSTRAINT member_import_drafts_site_fkey FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT member_import_drafts_creator_fkey FOREIGN KEY (created_by_auth_user_id)
    REFERENCES auth.users (id) ON DELETE RESTRICT,
  CONSTRAINT member_import_drafts_org_id_key UNIQUE (organization_id, id),
  CONSTRAINT member_import_drafts_status_check
    CHECK (status IN ('draft', 'importing', 'imported', 'cancelled', 'expired')),
  CONSTRAINT member_import_drafts_total_rows_check CHECK (total_rows BETWEEN 1 AND 2000)
);

CREATE INDEX member_import_drafts_owner_idx
  ON app.member_import_drafts (organization_id, created_by_auth_user_id, status, expires_at);
CREATE INDEX member_import_drafts_expiry_idx
  ON app.member_import_drafts (expires_at);

CREATE TABLE app.member_import_rows (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  row_number integer NOT NULL,
  full_name varchar(201),
  phone varchar(30),
  email varchar(255),
  plan_name varchar(150),
  end_date date,
  state text NOT NULL DEFAULT 'ready',
  error_codes jsonb NOT NULL DEFAULT '[]'::jsonb,
  duplicate_matches jsonb NOT NULL DEFAULT '[]'::jsonb,
  selected boolean NOT NULL DEFAULT false,
  was_corrected boolean NOT NULL DEFAULT false,
  name_key text GENERATED ALWAYS AS (
    CASE
      WHEN full_name IS NOT NULL AND char_length(private.search_words(full_name)) > 1
        THEN E'\n' || private.search_key(private.search_words(full_name)) || E'\n'
      ELSE NULL
    END
  ) STORED,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT member_import_rows_pkey PRIMARY KEY (id),
  CONSTRAINT member_import_rows_draft_fkey FOREIGN KEY (organization_id, draft_id)
    REFERENCES app.member_import_drafts (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT member_import_rows_row_number_check CHECK (row_number >= 2),
  CONSTRAINT member_import_rows_state_check
    CHECK (state IN ('ready', 'duplicate', 'error', 'skipped')),
  CONSTRAINT member_import_rows_error_codes_check CHECK (jsonb_typeof(error_codes) = 'array'),
  CONSTRAINT member_import_rows_duplicate_matches_check CHECK (jsonb_typeof(duplicate_matches) = 'array'),
  CONSTRAINT member_import_rows_selected_ready_check CHECK (NOT selected OR state = 'ready'),
  CONSTRAINT member_import_rows_draft_row_key UNIQUE (draft_id, row_number)
);

CREATE INDEX member_import_rows_draft_order_idx
  ON app.member_import_rows (draft_id, row_number);
CREATE INDEX member_import_rows_draft_phone_idx
  ON app.member_import_rows (draft_id, phone) WHERE phone IS NOT NULL;
CREATE INDEX member_import_rows_draft_state_idx
  ON app.member_import_rows (draft_id, state);

ALTER TABLE app.member_import_drafts OWNER TO postgres;
ALTER TABLE app.member_import_rows OWNER TO postgres;
ALTER TABLE app.member_import_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.member_import_drafts FORCE ROW LEVEL SECURITY;
ALTER TABLE app.member_import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.member_import_rows FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.member_import_drafts, app.member_import_rows
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.member_import_drafts, app.member_import_rows
  TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.member_import_drafts
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY credential_gate_business_access ON app.member_import_rows
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY member_import_drafts_owner_select ON app.member_import_drafts
  FOR SELECT TO gymtrack_runtime
  USING (
    created_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    AND organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
  );

CREATE POLICY member_import_drafts_owner_insert ON app.member_import_drafts
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    created_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    AND organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
  );

CREATE POLICY member_import_drafts_owner_update ON app.member_import_drafts
  FOR UPDATE TO gymtrack_runtime
  USING (
    created_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    AND organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
  )
  WITH CHECK (
    created_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    AND organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
  );

CREATE POLICY member_import_drafts_owner_delete ON app.member_import_drafts
  FOR DELETE TO gymtrack_runtime
  USING (
    created_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    AND organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
  );

CREATE POLICY member_import_rows_owner_select ON app.member_import_rows
  FOR SELECT TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1 FROM app.member_import_drafts draft
      WHERE draft.id = member_import_rows.draft_id
        AND draft.organization_id = member_import_rows.organization_id
        AND draft.created_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
        AND draft.organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    )
  );

CREATE POLICY member_import_rows_owner_insert ON app.member_import_rows
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM app.member_import_drafts draft
      WHERE draft.id = member_import_rows.draft_id
        AND draft.organization_id = member_import_rows.organization_id
        AND draft.created_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
        AND draft.organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    )
  );

CREATE POLICY member_import_rows_owner_update ON app.member_import_rows
  FOR UPDATE TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1 FROM app.member_import_drafts draft
      WHERE draft.id = member_import_rows.draft_id
        AND draft.organization_id = member_import_rows.organization_id
        AND draft.created_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
        AND draft.organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM app.member_import_drafts draft
      WHERE draft.id = member_import_rows.draft_id
        AND draft.organization_id = member_import_rows.organization_id
        AND draft.created_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
        AND draft.organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    )
  );

CREATE POLICY member_import_rows_owner_delete ON app.member_import_rows
  FOR DELETE TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1 FROM app.member_import_drafts draft
      WHERE draft.id = member_import_rows.draft_id
        AND draft.organization_id = member_import_rows.organization_id
        AND draft.created_by_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
        AND draft.organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    )
  );

COMMIT;
