BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.customers
  ADD CONSTRAINT customers_organization_id_id_key UNIQUE (organization_id, id);

ALTER TABLE private.audit_events
  ADD COLUMN history_category text,
  ADD COLUMN site_id uuid,
  ADD COLUMN member_id uuid,
  ADD COLUMN member_code integer,
  ADD CONSTRAINT audit_events_organization_id_id_key UNIQUE (organization_id, id),
  ADD CONSTRAINT audit_events_history_category_check CHECK (
    history_category IN ('member', 'membership', 'payment', 'staff', 'role', 'plan', 'site', 'settings')
  ),
  ADD CONSTRAINT audit_events_history_organization_check CHECK (
    history_category IS NULL OR organization_id IS NOT NULL
  ),
  ADD CONSTRAINT audit_events_member_code_check CHECK (
    member_code IS NULL OR member_id IS NOT NULL
  ),
  ADD CONSTRAINT audit_events_site_fkey
    FOREIGN KEY (organization_id, site_id)
    REFERENCES app.sites (organization_id, id)
    ON DELETE RESTRICT;

CREATE TABLE private.audit_event_personal_values (
  event_id uuid NOT NULL,
  organization_id uuid NOT NULL,
  member_id uuid NOT NULL,
  personal_values jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audit_event_personal_values_pkey PRIMARY KEY (event_id),
  CONSTRAINT audit_event_personal_values_event_fkey
    FOREIGN KEY (organization_id, event_id)
    REFERENCES private.audit_events (organization_id, id)
    ON DELETE CASCADE,
  CONSTRAINT audit_event_personal_values_member_fkey
    FOREIGN KEY (organization_id, member_id)
    REFERENCES app.customers (organization_id, id)
    ON DELETE CASCADE,
  CONSTRAINT audit_event_personal_values_object_check
    CHECK (jsonb_typeof(personal_values) = 'object')
);

ALTER TABLE private.audit_event_personal_values OWNER TO postgres;
ALTER TABLE private.audit_event_personal_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.audit_event_personal_values FORCE ROW LEVEL SECURITY;

REVOKE ALL ON private.audit_event_personal_values
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

UPDATE private.audit_events AS event
SET history_category = 'payment',
  site_id = payment.collected_site_id,
  member_id = period.customer_id,
  metadata = event.metadata || jsonb_build_object(
    'amountMinor', payment.amount_minor::text,
    'membershipId', period.membership_id,
    'fields', jsonb_build_array('reason')
  )
FROM app.payments AS payment
JOIN app.membership_periods AS period
  ON period.organization_id = payment.organization_id
  AND period.id = payment.membership_period_id
JOIN app.payment_reversals AS reversal
  ON reversal.organization_id = payment.organization_id
  AND reversal.payment_id = payment.id
WHERE event.event_type = 'payment.reverse'
  AND event.resource_type = 'payment'
  AND payment.organization_id = event.organization_id
  AND payment.id = event.resource_id
  AND EXISTS (
    SELECT 1 FROM app.staff_memberships AS membership
    WHERE membership.organization_id = event.organization_id
      AND membership.auth_user_id = event.actor_auth_user_id
  );

INSERT INTO private.audit_event_personal_values (event_id, organization_id, member_id, personal_values)
SELECT event.id, event.organization_id, event.member_id, jsonb_build_object('reason', reversal.reason)
FROM private.audit_events AS event
JOIN app.payment_reversals AS reversal
  ON reversal.organization_id = event.organization_id
  AND reversal.payment_id = event.resource_id
WHERE event.history_category = 'payment';

UPDATE private.audit_events AS event
SET history_category = CASE
  WHEN event.resource_type = 'staff_role' THEN 'role'
  ELSE 'staff'
END
WHERE event.organization_id IS NOT NULL
  AND (
    (event.resource_type = 'staff_membership' AND event.event_type IN (
      'staff.created', 'staff_membership.deactivated', 'staff.assignment_changed'
    ))
    OR (event.resource_type = 'staff_role' AND event.event_type IN (
      'staff_role.created', 'staff_role.permissions_updated'
    ))
  )
  AND EXISTS (
    SELECT 1 FROM app.staff_memberships AS membership
    WHERE membership.organization_id = event.organization_id
      AND membership.auth_user_id = event.actor_auth_user_id
  );

UPDATE private.audit_events AS event
SET history_category = 'site',
  site_id = site.id
FROM app.sites AS site
WHERE event.event_type IN ('site.created', 'site.updated')
  AND event.resource_type = 'site'
  AND event.metadata = '{}'::jsonb
  AND site.organization_id = event.organization_id
  AND site.id = event.resource_id
  AND EXISTS (
    SELECT 1 FROM app.staff_memberships AS membership
    WHERE membership.organization_id = event.organization_id
      AND membership.auth_user_id = event.actor_auth_user_id
      AND membership.role = 'owner'
  )
  AND NOT EXISTS (
    SELECT 1 FROM private.platform_admins AS platform_admin
    WHERE platform_admin.auth_user_id = event.actor_auth_user_id
  )
  AND NOT (event.event_type = 'site.created' AND EXISTS (
    SELECT 1 FROM private.owner_first_sites AS first_site
    WHERE first_site.site_id = event.resource_id
  ));

CREATE INDEX audit_events_history_idx
  ON private.audit_events (organization_id, created_at DESC, id DESC)
  WHERE history_category IS NOT NULL;
CREATE INDEX audit_events_history_actor_idx
  ON private.audit_events (organization_id, actor_auth_user_id, created_at DESC, id DESC)
  WHERE history_category IS NOT NULL;
CREATE INDEX audit_events_history_site_idx
  ON private.audit_events (organization_id, site_id, created_at DESC, id DESC)
  WHERE history_category IS NOT NULL;
CREATE INDEX audit_events_history_category_idx
  ON private.audit_events (organization_id, history_category, created_at DESC, id DESC)
  WHERE history_category IS NOT NULL;
CREATE INDEX audit_events_history_member_idx
  ON private.audit_events (organization_id, member_id, created_at DESC, id DESC)
  WHERE history_category IS NOT NULL;
CREATE INDEX audit_events_history_member_code_idx
  ON private.audit_events (organization_id, member_code)
  WHERE history_category IS NOT NULL AND member_code IS NOT NULL;
CREATE INDEX audit_event_personal_values_member_idx
  ON private.audit_event_personal_values (organization_id, member_id);

CREATE FUNCTION private.assign_audit_member_code()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  SELECT customer.member_code INTO NEW.member_code
  FROM app.customers AS customer
  WHERE customer.organization_id = NEW.organization_id
    AND customer.id = NEW.member_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Audit member does not belong to the organization'
      USING ERRCODE = '23503';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.assign_audit_member_code()
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

CREATE TRIGGER audit_events_assign_member_code
BEFORE INSERT ON private.audit_events
FOR EACH ROW
WHEN (NEW.member_id IS NOT NULL)
EXECUTE FUNCTION private.assign_audit_member_code();

CREATE FUNCTION private.erase_member_history_values(p_organization_id uuid, p_member_id uuid)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  erased integer;
BEGIN
  DELETE FROM private.audit_event_personal_values
  WHERE organization_id = p_organization_id
    AND member_id = p_member_id;
  GET DIAGNOSTICS erased = ROW_COUNT;
  RETURN erased;
END;
$$;

REVOKE ALL ON FUNCTION private.erase_member_history_values(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;

GRANT SELECT (
  id, event_type, actor_auth_user_id, organization_id, resource_type, resource_id,
  metadata, created_at, history_category, site_id, member_id, member_code
) ON private.audit_events TO gymtrack_runtime;

GRANT SELECT (event_id, organization_id, member_id, personal_values)
  ON private.audit_event_personal_values TO gymtrack_runtime;
GRANT INSERT (event_id, organization_id, member_id, personal_values)
  ON private.audit_event_personal_values TO gymtrack_runtime;

CREATE POLICY audit_events_owner_history_select ON private.audit_events
  FOR SELECT TO gymtrack_runtime
  USING (
    history_category IS NOT NULL
    AND (SELECT private.credential_gate_allows_business_access())
    AND organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
  );

ALTER POLICY audit_events_insert ON private.audit_events
  WITH CHECK (
    actor_auth_user_id = NULLIF((SELECT current_setting('gymtrack.auth_user_id', true)), '')::uuid
    AND (
      history_category IS NULL
      OR organization_id = ANY ((SELECT private.actor_member_organization_ids())::uuid[])
    )
  );

CREATE POLICY audit_event_personal_values_owner_select ON private.audit_event_personal_values
  FOR SELECT TO gymtrack_runtime
  USING (
    (SELECT private.credential_gate_allows_business_access())
    AND organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
  );

CREATE POLICY audit_event_personal_values_insert ON private.audit_event_personal_values
  FOR INSERT TO gymtrack_runtime
  WITH CHECK (
    organization_id = ANY ((SELECT private.actor_member_organization_ids())::uuid[])
  );

CREATE OR REPLACE FUNCTION private.owner_save_site(
  p_organization_id uuid, p_site_id uuid, p_name text, p_timezone text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  actor uuid := NULLIF(current_setting('gymtrack.auth_user_id', true), '')::uuid;
  organization app.organizations%ROWTYPE;
  previous_site app.sites%ROWTYPE;
  saved_site app.sites%ROWTYPE;
  zone text;
  changes jsonb := '{}'::jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_organization_id::text, 230026));
  PERFORM 1 FROM app.staff_memberships
    WHERE organization_id = p_organization_id AND auth_user_id = actor
      AND role = 'owner' AND revoked_at IS NULL
    FOR SHARE;
  IF NOT FOUND OR NOT private.credential_gate_allows_business_access() THEN
    RETURN jsonb_build_object('state', 'denied');
  END IF;

  SELECT * INTO organization FROM app.organizations
    WHERE id = p_organization_id FOR SHARE;
  IF NOT FOUND OR organization.status <> 'active' THEN
    RETURN jsonb_build_object('state', 'inactive');
  END IF;

  IF p_site_id IS NOT NULL THEN
    SELECT * INTO previous_site FROM app.sites
      WHERE id = p_site_id AND organization_id = p_organization_id;
    IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;
  END IF;

  zone := COALESCE(p_timezone, previous_site.timezone, organization.timezone);
  IF p_name IS NULL OR btrim(p_name) = '' OR length(p_name) > 150
    OR length(zone) > 50 OR NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = zone)
  THEN RETURN jsonb_build_object('state', 'invalid'); END IF;

  IF p_site_id IS NULL THEN
    IF (SELECT count(*) FROM app.sites WHERE organization_id = p_organization_id) >= 2 THEN
      RETURN jsonb_build_object('state', 'limit');
    END IF;
    INSERT INTO app.sites(organization_id, name, timezone)
      VALUES (p_organization_id, btrim(p_name), zone) RETURNING * INTO saved_site;
  ELSE
    UPDATE app.sites SET name = btrim(p_name), timezone = zone, updated_at = now()
      WHERE id = p_site_id AND organization_id = p_organization_id RETURNING * INTO saved_site;
    IF NOT FOUND THEN RETURN jsonb_build_object('state', 'not_found'); END IF;
  END IF;

  IF previous_site.name IS DISTINCT FROM saved_site.name THEN
    changes := changes || jsonb_build_object(
      'name', jsonb_build_object('from', previous_site.name, 'to', saved_site.name));
  END IF;
  IF previous_site.timezone IS DISTINCT FROM saved_site.timezone THEN
    changes := changes || jsonb_build_object(
      'timezone', jsonb_build_object('from', previous_site.timezone, 'to', saved_site.timezone));
  END IF;

  IF changes <> '{}'::jsonb THEN
    INSERT INTO private.audit_events(actor_auth_user_id, event_type, organization_id, resource_type,
        resource_id, metadata, history_category, site_id)
      VALUES (actor, CASE WHEN p_site_id IS NULL THEN 'site.created' ELSE 'site.updated' END,
        p_organization_id, 'site', saved_site.id,
        jsonb_build_object('name', saved_site.name, 'changes', changes), 'site', saved_site.id);
  END IF;

  RETURN jsonb_build_object('state', 'saved', 'site', jsonb_build_object(
    'id', saved_site.id, 'organizationId', saved_site.organization_id,
    'name', saved_site.name, 'timezone', saved_site.timezone
  ));
END;
$$;

REVOKE EXECUTE ON FUNCTION private.owner_save_site(uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.owner_save_site(uuid, uuid, text, text) TO gymtrack_runtime;

COMMIT;
