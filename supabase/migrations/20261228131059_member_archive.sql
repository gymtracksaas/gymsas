BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

LOCK TABLE app.staff_role_permissions, app.customers IN ACCESS EXCLUSIVE MODE;

ALTER TABLE app.customers ADD COLUMN archived_at timestamptz;

CREATE INDEX customers_archived_idx ON app.customers (organization_id, id)
  WHERE archived_at IS NOT NULL;

CREATE TABLE app.member_archive_events (
  id bigint GENERATED ALWAYS AS IDENTITY,
  organization_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  action text NOT NULL,
  origin text NOT NULL,
  occurred_at timestamptz NOT NULL,
  actor_auth_user_id uuid,
  CONSTRAINT member_archive_events_pkey PRIMARY KEY (id),
  CONSTRAINT member_archive_events_action_check CHECK (action IN ('archived', 'returned')),
  CONSTRAINT member_archive_events_origin_check CHECK (origin IN ('manual', 'automatic')),
  CONSTRAINT member_archive_events_actor_check CHECK ((origin = 'manual') = (actor_auth_user_id IS NOT NULL)),
  CONSTRAINT member_archive_events_customer_fkey FOREIGN KEY (organization_id, customer_id)
    REFERENCES app.customers (organization_id, id) ON DELETE RESTRICT,
  CONSTRAINT member_archive_events_actor_fkey FOREIGN KEY (actor_auth_user_id)
    REFERENCES auth.users (id) ON DELETE RESTRICT
);

CREATE INDEX member_archive_events_customer_idx
  ON app.member_archive_events (organization_id, customer_id, id);

ALTER TABLE app.member_archive_events OWNER TO postgres;
ALTER TABLE app.member_archive_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.member_archive_events FORCE ROW LEVEL SECURITY;

CREATE TRIGGER member_archive_events_append_only_trigger
BEFORE UPDATE OR DELETE ON app.member_archive_events
FOR EACH ROW EXECUTE FUNCTION private.reject_financial_history_mutation();

REVOKE ALL ON app.member_archive_events
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT SELECT ON app.member_archive_events TO gymtrack_runtime;

CREATE POLICY credential_gate_business_access ON app.member_archive_events
  AS RESTRICTIVE FOR ALL TO gymtrack_runtime
  USING ((SELECT private.credential_gate_allows_business_access()))
  WITH CHECK ((SELECT private.credential_gate_allows_business_access()));

CREATE POLICY member_archive_events_staff_select ON app.member_archive_events
  FOR SELECT TO gymtrack_runtime
  USING (
    EXISTS (
      SELECT 1 FROM app.customers customer
      WHERE customer.organization_id = member_archive_events.organization_id
        AND customer.id = member_archive_events.customer_id
    )
  );

CREATE FUNCTION private.set_member_archived(
  p_organization_id uuid, p_member_id uuid, p_archived boolean, p_confirms_running_membership boolean
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  staff app.staff_memberships%ROWTYPE;
  organization_status text;
  member app.customers%ROWTYPE;
  changed timestamptz;
BEGIN
  IF actor IS NULL OR NOT private.credential_gate_allows_business_access() THEN
    RETURN 'denied';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));

  SELECT * INTO staff FROM app.staff_memberships m
    WHERE m.organization_id = p_organization_id AND m.auth_user_id = actor
      AND m.revoked_at IS NULL
    FOR SHARE;
  IF NOT FOUND THEN RETURN 'denied'; END IF;

  IF staff.role IS DISTINCT FROM 'owner' AND (
    staff.custom_role_id IS NULL
    OR (SELECT count(*) FROM app.staff_role_permissions p
      WHERE p.staff_role_id = staff.custom_role_id
        AND p.permission_key IN ('members.archive', 'members.read')) <> 2
  ) THEN RETURN 'denied'; END IF;

  SELECT o.status INTO organization_status FROM app.organizations o
    WHERE o.id = p_organization_id FOR SHARE;
  IF organization_status IS DISTINCT FROM 'active' THEN RETURN 'inactive'; END IF;

  IF p_member_id IS NULL OR p_archived IS NULL OR p_confirms_running_membership IS NULL THEN
    RETURN 'invalid';
  END IF;

  SELECT * INTO member FROM app.customers c
    WHERE c.organization_id = p_organization_id AND c.id = p_member_id
    FOR UPDATE;
  IF NOT FOUND OR (
    staff.role IS DISTINCT FROM 'owner' AND NOT EXISTS (
      SELECT 1 FROM app.site_assignments a
      WHERE a.organization_id = p_organization_id AND a.staff_membership_id = staff.id
        AND a.revoked_at IS NULL AND a.site_id = member.site_id
    )
  ) THEN RETURN 'not_found'; END IF;

  IF (member.archived_at IS NOT NULL) = p_archived THEN RETURN 'unchanged'; END IF;

  IF p_archived AND NOT p_confirms_running_membership AND EXISTS (
    SELECT 1 FROM app.memberships m
    JOIN app.sites s ON s.organization_id = m.organization_id AND s.id = m.site_id
    WHERE m.organization_id = p_organization_id AND m.customer_id = p_member_id
      AND m.status = 'active' AND m.end_date >= (statement_timestamp() AT TIME ZONE s.timezone)::date
  ) THEN RETURN 'running_membership'; END IF;

  changed := clock_timestamp();

  UPDATE app.customers
    SET archived_at = CASE WHEN p_archived THEN changed END, updated_at = changed
    WHERE organization_id = p_organization_id AND id = p_member_id;

  INSERT INTO app.member_archive_events(
      organization_id, customer_id, action, origin, occurred_at, actor_auth_user_id)
    VALUES (p_organization_id, p_member_id,
      CASE WHEN p_archived THEN 'archived' ELSE 'returned' END, 'manual', changed, actor);

  RETURN 'changed';
END;
$$;

REVOKE EXECUTE ON FUNCTION private.set_member_archived(uuid, uuid, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.set_member_archived(uuid, uuid, boolean, boolean)
  TO gymtrack_runtime;

ALTER TABLE app.staff_role_permissions DROP CONSTRAINT staff_role_permissions_key_check;
ALTER TABLE app.staff_role_permissions
  ADD CONSTRAINT staff_role_permissions_key_check CHECK (permission_key IN (
    'members.read', 'members.create', 'members.update', 'members.move', 'members.archive',
    'plans.read',
    'memberships.read', 'memberships.create', 'memberships.update',
    'periods.read', 'periods.generate',
    'payments.read', 'payments.collect', 'payments.summary.read'
  ));

COMMIT;
