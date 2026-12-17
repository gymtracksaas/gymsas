BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER POLICY announcement_sites_publish ON app.announcement_sites
  WITH CHECK ((( SELECT private.credential_gate_allows_business_access() AS credential_gate_allows_business_access) AND (EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = m.organization_id)))
  WHERE ((m.organization_id = announcement_sites.organization_id) AND ((o.status)::text = 'active'::text) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NULL) AND (m.role = 'owner'::text))))));

ALTER POLICY announcement_sites_read ON app.announcement_sites
  USING ((( SELECT private.credential_gate_allows_business_access() AS credential_gate_allows_business_access) AND (EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = m.organization_id)))
  WHERE ((m.organization_id = announcement_sites.organization_id) AND ((o.status)::text = 'active'::text) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NULL) AND ((m.role = 'owner'::text) OR ((m.role = 'manager'::text) AND (EXISTS ( SELECT 1
           FROM app.site_assignments sa
          WHERE ((sa.organization_id = m.organization_id) AND (sa.staff_membership_id = m.id) AND (sa.site_id = announcement_sites.site_id) AND (sa.revoked_at IS NULL)))))))))));

ALTER POLICY announcements_owner_history ON app.announcements
  USING ((( SELECT private.credential_gate_allows_business_access() AS credential_gate_allows_business_access) AND (EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = m.organization_id)))
  WHERE ((m.organization_id = announcements.organization_id) AND ((o.status)::text = 'active'::text) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NULL) AND (m.role = 'owner'::text))))));

ALTER POLICY announcements_owner_publish ON app.announcements
  WITH CHECK (((publication_key IS NOT NULL) AND ( SELECT private.credential_gate_allows_business_access() AS credential_gate_allows_business_access) AND (EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = m.organization_id)))
  WHERE ((m.organization_id = announcements.organization_id) AND ((o.status)::text = 'active'::text) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NULL) AND (m.role = 'owner'::text) AND (m.id = announcements.created_by))))));

ALTER POLICY announcements_owner_withdraw ON app.announcements
  USING (((withdrawn_at IS NULL) AND ( SELECT private.credential_gate_allows_business_access() AS credential_gate_allows_business_access) AND (EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = m.organization_id)))
  WHERE ((m.organization_id = announcements.organization_id) AND ((o.status)::text = 'active'::text) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NULL) AND (m.role = 'owner'::text))))))
  WITH CHECK (((withdrawn_at = now()) AND ( SELECT private.credential_gate_allows_business_access() AS credential_gate_allows_business_access) AND (EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = m.organization_id)))
  WHERE ((m.organization_id = announcements.organization_id) AND ((o.status)::text = 'active'::text) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NULL) AND (m.role = 'owner'::text))))));

ALTER POLICY announcements_staff_read ON app.announcements
  USING (((withdrawn_at IS NULL) AND (published_at <= now()) AND ((expires_at IS NULL) OR (expires_at > now())) AND ( SELECT private.credential_gate_allows_business_access() AS credential_gate_allows_business_access) AND (EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = m.organization_id)))
  WHERE ((m.organization_id = announcements.organization_id) AND ((o.status)::text = 'active'::text) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NULL) AND (m.role = ANY (ARRAY['owner'::text, 'manager'::text]))))) AND ((NOT targeted) OR (EXISTS ( SELECT 1
   FROM app.announcement_sites s
  WHERE ((s.organization_id = announcements.organization_id) AND (s.announcement_id = announcements.id)))))));

ALTER POLICY customers_staff_insert ON app.customers
  WITH CHECK ((((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = customers.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((m.role = 'owner'::text) OR ((m.role = 'manager'::text) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = customers.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = customers.site_id) AND (a.revoked_at IS NULL))))))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = customers.organization_id) AND ((o.status)::text = 'active'::text))))) OR ((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = customers.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NOT NULL) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = customers.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = customers.site_id) AND (a.revoked_at IS NULL)))) AND (EXISTS ( SELECT 1
           FROM app.staff_role_permissions p
          WHERE ((p.staff_role_id = m.custom_role_id) AND (p.permission_key = 'members.create'::text))))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = customers.organization_id) AND ((o.status)::text = 'active'::text)))))));

ALTER POLICY customers_staff_select ON app.customers
  USING ((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = customers.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((m.role = 'owner'::text) OR ((m.role = 'manager'::text) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = customers.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = customers.site_id) AND (a.revoked_at IS NULL))))) OR ((m.custom_role_id IS NOT NULL) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = customers.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = customers.site_id) AND (a.revoked_at IS NULL)))) AND (EXISTS ( SELECT 1
           FROM app.staff_role_permissions p
          WHERE ((p.staff_role_id = m.custom_role_id) AND (p.permission_key = 'members.read'::text))))))))));

ALTER POLICY customers_staff_update ON app.customers
  USING ((((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = customers.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((m.role = 'owner'::text) OR ((m.role = 'manager'::text) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = customers.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = customers.site_id) AND (a.revoked_at IS NULL))))))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = customers.organization_id) AND ((o.status)::text = 'active'::text))))) OR ((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = customers.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NOT NULL) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = customers.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = customers.site_id) AND (a.revoked_at IS NULL)))) AND (EXISTS ( SELECT 1
           FROM app.staff_role_permissions p
          WHERE ((p.staff_role_id = m.custom_role_id) AND (p.permission_key = 'members.update'::text))))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = customers.organization_id) AND ((o.status)::text = 'active'::text)))))))
  WITH CHECK ((((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = customers.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((m.role = 'owner'::text) OR ((m.role = 'manager'::text) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = customers.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = customers.site_id) AND (a.revoked_at IS NULL))))))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = customers.organization_id) AND ((o.status)::text = 'active'::text))))) OR ((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = customers.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NOT NULL) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = customers.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = customers.site_id) AND (a.revoked_at IS NULL)))) AND (EXISTS ( SELECT 1
           FROM app.staff_role_permissions p
          WHERE ((p.staff_role_id = m.custom_role_id) AND (p.permission_key = 'members.update'::text))))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = customers.organization_id) AND ((o.status)::text = 'active'::text)))))));

ALTER POLICY membership_periods_staff_insert ON app.membership_periods
  WITH CHECK (((EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = membership_periods.organization_id)))
  WHERE ((m.organization_id = membership_periods.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((o.status)::text = 'active'::text) AND ((m.role = 'owner'::text) OR ((m.role = 'manager'::text) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = membership_periods.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = membership_periods.site_id) AND (a.revoked_at IS NULL))))))))) OR (EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = membership_periods.organization_id)))
  WHERE ((m.organization_id = membership_periods.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NOT NULL) AND ((o.status)::text = 'active'::text) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = membership_periods.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = membership_periods.site_id) AND (a.revoked_at IS NULL)))) AND (EXISTS ( SELECT 1
           FROM app.staff_role_permissions p
          WHERE ((p.staff_role_id = m.custom_role_id) AND (p.permission_key = 'periods.generate'::text)))))))));

ALTER POLICY membership_periods_staff_select ON app.membership_periods
  USING ((EXISTS ( SELECT 1
   FROM ( VALUES (1)) gate(present)
  WHERE ((membership_periods.organization_id IN ( SELECT m.organization_id
           FROM app.staff_memberships m
          WHERE ((m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.role = 'owner'::text)))) OR ((membership_periods.organization_id, membership_periods.site_id) IN ( SELECT a.organization_id,
            a.site_id
           FROM (app.staff_memberships m
             JOIN app.site_assignments a ON (((a.organization_id = m.organization_id) AND (a.staff_membership_id = m.id))))
          WHERE ((m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.role = 'manager'::text) AND (a.revoked_at IS NULL)))) OR ((membership_periods.organization_id, membership_periods.site_id) IN ( SELECT a.organization_id,
            a.site_id
           FROM ((app.staff_memberships m
             JOIN app.site_assignments a ON (((a.organization_id = m.organization_id) AND (a.staff_membership_id = m.id))))
             JOIN app.staff_role_permissions p ON ((p.staff_role_id = m.custom_role_id)))
          WHERE ((m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NOT NULL) AND (p.permission_key = ANY (ARRAY['periods.read'::text, 'payments.collect'::text])) AND (a.revoked_at IS NULL))))))));

ALTER POLICY membership_plans_staff_insert ON app.membership_plans
  WITH CHECK (((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = membership_plans.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((m.role = 'owner'::text) OR (m.role = 'manager'::text))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = membership_plans.organization_id) AND ((o.status)::text = 'active'::text)))) AND (EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = membership_plans.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.role = 'owner'::text) AND (m.revoked_at IS NULL))))));

ALTER POLICY membership_plans_staff_select ON app.membership_plans
  USING ((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = membership_plans.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((m.role = 'owner'::text) OR (m.role = 'manager'::text) OR ((m.custom_role_id IS NOT NULL) AND (EXISTS ( SELECT 1
           FROM app.staff_role_permissions p
          WHERE ((p.staff_role_id = m.custom_role_id) AND (p.permission_key = 'plans.read'::text))))))))));

ALTER POLICY membership_plans_staff_update ON app.membership_plans
  USING (((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = membership_plans.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((m.role = 'owner'::text) OR (m.role = 'manager'::text))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = membership_plans.organization_id) AND ((o.status)::text = 'active'::text)))) AND (EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = membership_plans.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.role = 'owner'::text) AND (m.revoked_at IS NULL))))))
  WITH CHECK (((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = membership_plans.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((m.role = 'owner'::text) OR (m.role = 'manager'::text))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = membership_plans.organization_id) AND ((o.status)::text = 'active'::text)))) AND (EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = membership_plans.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.role = 'owner'::text) AND (m.revoked_at IS NULL))))));

ALTER POLICY memberships_staff_insert ON app.memberships
  WITH CHECK ((((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = memberships.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((m.role = 'owner'::text) OR ((m.role = 'manager'::text) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = memberships.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = memberships.site_id) AND (a.revoked_at IS NULL))))))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = memberships.organization_id) AND ((o.status)::text = 'active'::text))))) OR ((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = memberships.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NOT NULL) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = memberships.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = memberships.site_id) AND (a.revoked_at IS NULL)))) AND (EXISTS ( SELECT 1
           FROM app.staff_role_permissions p
          WHERE ((p.staff_role_id = m.custom_role_id) AND (p.permission_key = 'memberships.create'::text))))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = memberships.organization_id) AND ((o.status)::text = 'active'::text)))))));

ALTER POLICY memberships_staff_select ON app.memberships
  USING (((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = memberships.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((m.role = 'owner'::text) OR ((m.role = 'manager'::text) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = memberships.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = memberships.site_id) AND (a.revoked_at IS NULL))))))))) OR (EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = memberships.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NOT NULL) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = memberships.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = memberships.site_id) AND (a.revoked_at IS NULL)))) AND (EXISTS ( SELECT 1
           FROM app.staff_role_permissions p
          WHERE ((p.staff_role_id = m.custom_role_id) AND (p.permission_key = 'memberships.read'::text)))))))));

ALTER POLICY memberships_staff_update ON app.memberships
  USING ((((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = memberships.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((m.role = 'owner'::text) OR ((m.role = 'manager'::text) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = memberships.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = memberships.site_id) AND (a.revoked_at IS NULL))))))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = memberships.organization_id) AND ((o.status)::text = 'active'::text))))) OR ((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = memberships.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NOT NULL) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = memberships.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = memberships.site_id) AND (a.revoked_at IS NULL)))) AND (EXISTS ( SELECT 1
           FROM app.staff_role_permissions p
          WHERE ((p.staff_role_id = m.custom_role_id) AND (p.permission_key = 'memberships.update'::text))))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = memberships.organization_id) AND ((o.status)::text = 'active'::text)))))))
  WITH CHECK ((((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = memberships.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((m.role = 'owner'::text) OR ((m.role = 'manager'::text) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = memberships.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = memberships.site_id) AND (a.revoked_at IS NULL))))))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = memberships.organization_id) AND ((o.status)::text = 'active'::text))))) OR ((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = memberships.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NOT NULL) AND (EXISTS ( SELECT 1
           FROM app.site_assignments a
          WHERE ((a.organization_id = memberships.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = memberships.site_id) AND (a.revoked_at IS NULL)))) AND (EXISTS ( SELECT 1
           FROM app.staff_role_permissions p
          WHERE ((p.staff_role_id = m.custom_role_id) AND (p.permission_key = 'memberships.update'::text))))))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = memberships.organization_id) AND ((o.status)::text = 'active'::text)))))));

ALTER POLICY organization_cash_settings_owner_insert ON app.organization_cash_settings
  WITH CHECK ((EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = organization_cash_settings.organization_id)))
  WHERE ((m.organization_id = organization_cash_settings.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.role = 'owner'::text) AND (m.revoked_at IS NULL) AND ((o.status)::text = 'active'::text)))));

ALTER POLICY organization_cash_settings_owner_update ON app.organization_cash_settings
  USING ((EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = organization_cash_settings.organization_id)))
  WHERE ((m.organization_id = organization_cash_settings.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.role = 'owner'::text) AND (m.revoked_at IS NULL) AND ((o.status)::text = 'active'::text)))))
  WITH CHECK ((EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = organization_cash_settings.organization_id)))
  WHERE ((m.organization_id = organization_cash_settings.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.role = 'owner'::text) AND (m.revoked_at IS NULL) AND ((o.status)::text = 'active'::text)))));

ALTER POLICY organization_cash_settings_staff_select ON app.organization_cash_settings
  USING ((EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = organization_cash_settings.organization_id)))
  WHERE ((m.organization_id = organization_cash_settings.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND ((o.status)::text = ANY ((ARRAY['active'::character varying, 'suspended'::character varying])::text[]))))));

ALTER POLICY admin_organizations_insert ON app.organizations
  WITH CHECK ((((status)::text = 'provisioning'::text) AND (EXISTS ( SELECT 1
   FROM private.platform_admins pa
  WHERE ((pa.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (pa.revoked_at IS NULL))))));

ALTER POLICY admin_organizations_select ON app.organizations
  USING ((EXISTS ( SELECT 1
   FROM private.platform_admins pa
  WHERE ((pa.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (pa.revoked_at IS NULL)))));

ALTER POLICY admin_organizations_update ON app.organizations
  USING ((EXISTS ( SELECT 1
   FROM private.platform_admins pa
  WHERE ((pa.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (pa.revoked_at IS NULL)))))
  WITH CHECK ((EXISTS ( SELECT 1
   FROM private.platform_admins pa
  WHERE ((pa.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (pa.revoked_at IS NULL)))));

ALTER POLICY invitation_recipient_organization_select ON app.organizations
  USING (((id = (NULLIF((SELECT current_setting('gymtrack.invitation_organization_id'::text, true)), ''::text))::uuid) AND (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text) IS NOT NULL) AND (NULLIF((SELECT current_setting('gymtrack.auth_email'::text, true)), ''::text) IS NOT NULL) AND (NULLIF((SELECT current_setting('gymtrack.invitation_token_hash'::text, true)), ''::text) IS NOT NULL)));

ALTER POLICY payment_reversals_owner_insert ON app.payment_reversals
  WITH CHECK (((reversed_by_auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM ((app.payments payment
     JOIN app.organizations o ON ((o.id = payment.organization_id)))
     JOIN app.staff_memberships m ON ((m.organization_id = payment.organization_id)))
  WHERE ((payment.organization_id = payment_reversals.organization_id) AND (payment.id = payment_reversals.payment_id) AND ((o.status)::text = 'active'::text) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.role = 'owner'::text) AND (m.revoked_at IS NULL))))));

ALTER POLICY payments_staff_select ON app.payments
  USING ((((EXISTS ( SELECT 1
   FROM app.membership_periods period
  WHERE ((period.organization_id = payments.organization_id) AND (period.id = payments.membership_period_id)))) AND ((organization_id IN ( SELECT m.organization_id
   FROM app.staff_memberships m
  WHERE ((m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.role = ANY (ARRAY['owner'::text, 'manager'::text]))))) OR (organization_id IN ( SELECT m.organization_id
   FROM (app.staff_memberships m
     JOIN app.staff_role_permissions p ON ((p.staff_role_id = m.custom_role_id)))
  WHERE ((m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NOT NULL) AND (p.permission_key = ANY (ARRAY['payments.read'::text, 'payments.collect'::text]))))))) OR ((organization_id, collected_site_id) IN ( SELECT a.organization_id,
    a.site_id
   FROM ((app.staff_memberships m
     JOIN app.staff_role_permissions p ON ((p.staff_role_id = m.custom_role_id)))
     JOIN app.site_assignments a ON (((a.organization_id = m.organization_id) AND (a.staff_membership_id = m.id))))
  WHERE ((m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.custom_role_id IS NOT NULL) AND (p.permission_key = 'payments.summary.read'::text) AND (a.revoked_at IS NULL))))));

ALTER POLICY owner_staff_assignment_site_revoke ON app.site_assignments
  USING (((organization_id = (NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id'::text, true)), ''::text))::uuid) AND (revoked_at IS NULL) AND (EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = site_assignments.organization_id) AND (m.id = site_assignments.staff_membership_id) AND (m.revoked_at IS NULL))))))
  WITH CHECK (((organization_id = (NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id'::text, true)), ''::text))::uuid) AND (revoked_at IS NOT NULL)));

ALTER POLICY owner_staff_assignment_site_select ON app.site_assignments
  USING (((organization_id = (NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id'::text, true)), ''::text))::uuid) AND (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text) IS NOT NULL)));

ALTER POLICY owner_staff_create_site_assignment ON app.site_assignments
  WITH CHECK (((organization_id = (NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id'::text, true)), ''::text))::uuid) AND (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text) IS NOT NULL) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = site_assignments.organization_id) AND ((o.status)::text = 'active'::text))))));

ALTER POLICY admin_sites_insert ON app.sites
  WITH CHECK ((EXISTS ( SELECT 1
   FROM private.platform_admins pa
  WHERE ((pa.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (pa.revoked_at IS NULL)))));

ALTER POLICY admin_sites_select ON app.sites
  USING ((EXISTS ( SELECT 1
   FROM private.platform_admins pa
  WHERE ((pa.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (pa.revoked_at IS NULL)))));

ALTER POLICY admin_sites_update ON app.sites
  USING ((EXISTS ( SELECT 1
   FROM private.platform_admins pa
  WHERE ((pa.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (pa.revoked_at IS NULL)))))
  WITH CHECK ((EXISTS ( SELECT 1
   FROM private.platform_admins pa
  WHERE ((pa.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (pa.revoked_at IS NULL)))));

ALTER POLICY admin_active_owner_readiness_select ON app.staff_memberships
  USING (((role = 'owner'::text) AND (revoked_at IS NULL) AND (organization_id = (NULLIF((SELECT current_setting('gymtrack.admin_readiness_organization_id'::text, true)), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM private.platform_admins pa
  WHERE ((pa.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (pa.revoked_at IS NULL))))));

ALTER POLICY admin_directory_owner_readiness_select ON app.staff_memberships
  USING (((role = 'owner'::text) AND (revoked_at IS NULL) AND (jsonb_typeof((NULLIF((SELECT current_setting('gymtrack.admin_directory_organization_ids'::text, true)), ''::text))::jsonb) = 'array'::text) AND (jsonb_array_length((NULLIF((SELECT current_setting('gymtrack.admin_directory_organization_ids'::text, true)), ''::text))::jsonb) <= 100) AND ((NULLIF((SELECT current_setting('gymtrack.admin_directory_organization_ids'::text, true)), ''::text))::jsonb ? (organization_id)::text) AND (EXISTS ( SELECT 1
   FROM private.platform_admins pa
  WHERE ((pa.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (pa.revoked_at IS NULL))))));

ALTER POLICY admin_staff_operation_membership_select ON app.staff_memberships
  USING (((organization_id = (NULLIF((SELECT current_setting('gymtrack.admin_readiness_organization_id'::text, true)), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM private.platform_admins pa
  WHERE ((pa.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (pa.revoked_at IS NULL))))));

ALTER POLICY context_memberships_select ON app.staff_memberships
  USING (((auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (revoked_at IS NULL)));

ALTER POLICY invitation_recipient_active_owner_select ON app.staff_memberships
  USING (((role = 'owner'::text) AND (revoked_at IS NULL) AND (organization_id = (NULLIF((SELECT current_setting('gymtrack.invitation_organization_id'::text, true)), ''::text))::uuid) AND (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text) IS NOT NULL) AND (NULLIF((SELECT current_setting('gymtrack.auth_email'::text, true)), ''::text) IS NOT NULL) AND (NULLIF((SELECT current_setting('gymtrack.invitation_token_hash'::text, true)), ''::text) IS NOT NULL)));

ALTER POLICY invitation_recipient_owner_insert ON app.staff_memberships
  WITH CHECK (((role = 'owner'::text) AND (revoked_at IS NULL) AND (auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (EXISTS ( SELECT 1
   FROM private.staff_invitations invitation
  WHERE ((invitation.organization_id = staff_memberships.organization_id) AND (invitation.target_role = 'owner'::text) AND ((invitation.target_email)::text = lower(NULLIF((SELECT current_setting('gymtrack.auth_email'::text, true)), ''::text))) AND (invitation.token_hash = NULLIF((SELECT current_setting('gymtrack.invitation_token_hash'::text, true)), ''::text)) AND (invitation.consumed_at IS NULL) AND (invitation.revoked_at IS NULL) AND (invitation.expires_at > now())))) AND (organization_id = (NULLIF((SELECT current_setting('gymtrack.invitation_organization_id'::text, true)), ''::text))::uuid)));

ALTER POLICY owner_staff_assignment_update ON app.staff_memberships
  USING (((organization_id = (NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id'::text, true)), ''::text))::uuid) AND (role IS DISTINCT FROM 'owner'::text) AND (revoked_at IS NULL) AND (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text) IS NOT NULL)))
  WITH CHECK (((organization_id = (NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id'::text, true)), ''::text))::uuid) AND (role IS DISTINCT FROM 'owner'::text) AND (revoked_at IS NULL)));

ALTER POLICY owner_staff_create_membership ON app.staff_memberships
  WITH CHECK (((organization_id = (NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id'::text, true)), ''::text))::uuid) AND (auth_user_id IS NOT NULL) AND (role IS NULL) AND (custom_role_id IS NOT NULL) AND (revoked_at IS NULL) AND (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text) IS NOT NULL)));

ALTER POLICY owner_staff_deactivate_update ON app.staff_memberships
  USING (((organization_id = (NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id'::text, true)), ''::text))::uuid) AND (role IS DISTINCT FROM 'owner'::text) AND (revoked_at IS NULL)))
  WITH CHECK (((organization_id = (NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id'::text, true)), ''::text))::uuid) AND (role IS DISTINCT FROM 'owner'::text) AND (revoked_at IS NOT NULL)));

ALTER POLICY owner_staff_directory_select ON app.staff_memberships
  USING (((organization_id = (NULLIF((SELECT current_setting('gymtrack.staff_admin_organization_id'::text, true)), ''::text))::uuid) AND (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text) IS NOT NULL)));

ALTER POLICY staff_role_permissions_member_select ON app.staff_role_permissions
  USING ((EXISTS ( SELECT 1
   FROM (app.staff_roles r
     JOIN app.staff_memberships m ON ((m.organization_id = r.organization_id)))
  WHERE ((r.id = staff_role_permissions.staff_role_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL)))));

ALTER POLICY staff_role_permissions_owner_edit_delete ON app.staff_role_permissions
  USING ((EXISTS ( SELECT 1
   FROM (app.staff_roles r
     JOIN app.staff_memberships m ON ((m.organization_id = r.organization_id)))
  WHERE ((r.id = staff_role_permissions.staff_role_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.role = 'owner'::text) AND (EXISTS ( SELECT 1
           FROM app.organizations o
          WHERE ((o.id = r.organization_id) AND ((o.status)::text = 'active'::text))))))));

ALTER POLICY staff_role_permissions_owner_edit_insert ON app.staff_role_permissions
  WITH CHECK ((EXISTS ( SELECT 1
   FROM (app.staff_roles r
     JOIN app.staff_memberships m ON ((m.organization_id = r.organization_id)))
  WHERE ((r.id = staff_role_permissions.staff_role_id) AND (r.created_at <> transaction_timestamp()) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.role = 'owner'::text) AND (EXISTS ( SELECT 1
           FROM app.organizations o
          WHERE ((o.id = r.organization_id) AND ((o.status)::text = 'active'::text))))))));

ALTER POLICY staff_role_permissions_owner_insert ON app.staff_role_permissions
  WITH CHECK ((EXISTS ( SELECT 1
   FROM app.staff_roles r
  WHERE ((r.id = staff_role_permissions.staff_role_id) AND (r.created_at = transaction_timestamp()) AND (EXISTS ( SELECT 1
           FROM app.staff_memberships m
          WHERE ((m.organization_id = r.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.role = 'owner'::text)))) AND (EXISTS ( SELECT 1
           FROM app.organizations o
          WHERE ((o.id = r.organization_id) AND ((o.status)::text = 'active'::text))))))));

ALTER POLICY staff_roles_member_select ON app.staff_roles
  USING ((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = staff_roles.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL)))));

ALTER POLICY staff_roles_owner_insert ON app.staff_roles
  WITH CHECK (((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = staff_roles.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.role = 'owner'::text)))) AND (EXISTS ( SELECT 1
   FROM app.organizations o
  WHERE ((o.id = staff_roles.organization_id) AND ((o.status)::text = 'active'::text))))));

ALTER POLICY staff_roles_owner_revision_update ON app.staff_roles
  USING ((EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = m.organization_id)))
  WHERE ((m.organization_id = staff_roles.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.role = 'owner'::text) AND ((o.status)::text = 'active'::text)))))
  WITH CHECK ((EXISTS ( SELECT 1
   FROM (app.staff_memberships m
     JOIN app.organizations o ON ((o.id = m.organization_id)))
  WHERE ((m.organization_id = staff_roles.organization_id) AND (m.auth_user_id = (NULLIF((SELECT current_setting('gymtrack.auth_user_id'::text, true)), ''::text))::uuid) AND (m.revoked_at IS NULL) AND (m.role = 'owner'::text) AND ((o.status)::text = 'active'::text)))));

COMMIT;
