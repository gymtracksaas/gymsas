BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.organizations IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE app.organization_message_texts (
  organization_id uuid NOT NULL,
  message text NOT NULL,
  language text NOT NULL,
  body text NOT NULL,
  closing text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organization_message_texts_pkey PRIMARY KEY (organization_id, message, language),
  CONSTRAINT organization_message_texts_message_check
    CHECK (message IN ('welcome', 'ending', 'comeback', 'unpaid', 'receipt')),
  CONSTRAINT organization_message_texts_language_check CHECK (language IN ('fr', 'darija', 'en')),
  CONSTRAINT organization_message_texts_body_check CHECK (
    length(btrim(body, E' \t\r\n')) > 0
    AND char_length(body) <= CASE WHEN message = 'receipt' THEN 250 ELSE 600 END
  ),
  CONSTRAINT organization_message_texts_closing_check CHECK (
    closing IS NULL
    OR (message = 'receipt' AND length(btrim(closing, E' \t\r\n')) > 0 AND char_length(closing) <= 250)
  ),
  CONSTRAINT organization_message_texts_organization_fkey FOREIGN KEY (organization_id)
    REFERENCES app.organizations (id) ON DELETE CASCADE
);

ALTER TABLE app.organization_message_texts OWNER TO postgres;
ALTER TABLE app.organization_message_texts ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.organization_message_texts FORCE ROW LEVEL SECURITY;

REVOKE ALL ON app.organization_message_texts
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT (organization_id, message, language, body, closing),
  INSERT (organization_id, message, language, body, closing),
  UPDATE (body, closing, updated_at),
  DELETE
  ON app.organization_message_texts TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.organization_message_texts
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY organization_message_texts_staff_select ON app.organization_message_texts
  FOR SELECT TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_member_organization_ids())::uuid[])
  );

CREATE POLICY organization_message_texts_owner_insert ON app.organization_message_texts
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = organization_message_texts.organization_id
        AND organization.status = 'active'
    )
  );

CREATE POLICY organization_message_texts_owner_update ON app.organization_message_texts
  FOR UPDATE TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = organization_message_texts.organization_id
        AND organization.status = 'active'
    )
  )
  WITH CHECK (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = organization_message_texts.organization_id
        AND organization.status = 'active'
    )
  );

CREATE POLICY organization_message_texts_owner_delete ON app.organization_message_texts
  FOR DELETE TO gymtrack_runtime
  USING (
    organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = organization_message_texts.organization_id
        AND organization.status = 'active'
    )
  );

COMMIT;
