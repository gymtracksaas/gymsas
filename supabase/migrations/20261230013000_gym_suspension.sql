BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE INDEX audit_events_lifecycle_idx
  ON private.audit_events (organization_id, created_at DESC, id DESC)
  WHERE event_type = 'organization.suspended';

CREATE FUNCTION private.admin_gym_suspension(p_organization_id uuid)
RETURNS TABLE (
  reason text,
  suspended_at timestamptz,
  suspended_by text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT
    event.metadata->>'reason',
    event.created_at,
    CASE
      WHEN char_length(labeled.email) BETWEEN 1 AND 255 THEN labeled.email
      ELSE event.actor_auth_user_id::text
    END
  FROM app.organizations organization
  JOIN LATERAL (
    SELECT audit.metadata, audit.created_at, audit.actor_auth_user_id
    FROM private.audit_events audit
    WHERE audit.organization_id = organization.id
      AND audit.event_type = 'organization.suspended'
    ORDER BY audit.created_at DESC, audit.id DESC
    LIMIT 1
  ) event ON true
  LEFT JOIN LATERAL (
    SELECT NULLIF(btrim(to_jsonb(actor)->>'email'), '') AS email
    FROM auth.users actor
    WHERE actor.id = event.actor_auth_user_id
  ) labeled ON true
  WHERE organization.id = p_organization_id
    AND organization.status = 'suspended'
    AND (SELECT private.actor_is_platform_admin())
    AND (SELECT private.credential_gate_allows_business_access())
$$;

REVOKE ALL ON FUNCTION private.admin_gym_suspension(uuid)
  FROM PUBLIC, anon, authenticated, service_role, gymtrack_runtime;
GRANT EXECUTE ON FUNCTION private.admin_gym_suspension(uuid)
  TO gymtrack_runtime;

ALTER POLICY announcements_owner_history ON app.announcements
  USING (
    (SELECT private.credential_gate_allows_business_access())
    AND organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcements.organization_id AND o.status IN ('active', 'suspended')
    )
  );

ALTER POLICY announcement_sites_read ON app.announcement_sites
  USING (
    (SELECT private.credential_gate_allows_business_access())
    AND (
      organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR site_id = ANY ((SELECT private.actor_manager_site_ids())::uuid[])
      OR (
        site_id = ANY ((SELECT private.actor_visible_assigned_site_ids())::uuid[])
        AND organization_id IS DISTINCT FROM NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id', true)), '')::uuid
      )
    )
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcement_sites.organization_id
        AND (
          o.status = 'active'
          OR (o.status = 'suspended' AND announcement_sites.organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[]))
        )
    )
  );

ALTER POLICY announcement_roles_read ON app.announcement_roles
  USING (
    (SELECT private.credential_gate_allows_business_access())
    AND (
      organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR role_id = ANY ((SELECT private.actor_custom_role_ids())::uuid[])
    )
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcement_roles.organization_id
        AND (
          o.status = 'active'
          OR (o.status = 'suspended' AND announcement_roles.organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[]))
        )
    )
  );

ALTER POLICY announcement_people_read ON app.announcement_people
  USING (
    (SELECT private.credential_gate_allows_business_access())
    AND (
      organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR staff_membership_id = ANY ((SELECT private.actor_staff_membership_ids())::uuid[])
    )
    AND EXISTS (
      SELECT 1 FROM app.organizations o
      WHERE o.id = announcement_people.organization_id
        AND (
          o.status = 'active'
          OR (o.status = 'suspended' AND announcement_people.organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[]))
        )
    )
  );

ALTER POLICY staff_notifications_own_read ON app.staff_notifications
  USING (
    staff_membership_id = ANY ((SELECT private.actor_staff_membership_ids())::uuid[])
    AND (
      site_id IS NULL
      OR organization_id = ANY ((SELECT private.actor_owner_organization_ids())::uuid[])
      OR EXISTS (
        SELECT 1 FROM app.site_assignments assignment
        WHERE assignment.organization_id = staff_notifications.organization_id
          AND assignment.staff_membership_id = staff_notifications.staff_membership_id
          AND assignment.site_id = staff_notifications.site_id
          AND assignment.revoked_at IS NULL
      )
    )
    AND EXISTS (
      SELECT 1 FROM app.organizations organization
      WHERE organization.id = staff_notifications.organization_id
        AND organization.status IN ('active', 'suspended')
    )
  );

COMMIT;
