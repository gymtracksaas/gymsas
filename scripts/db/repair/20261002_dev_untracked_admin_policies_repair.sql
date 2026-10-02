-- One-time, idempotent DEV repair for six untracked RLS policies that were
-- created outside the migration history on app.organizations and app.sites.
-- Run this as the authorized DEV migration owner BEFORE the migration pipeline,
-- then confirm the live catalog matches the four reviewed context_* policies.
-- DROP POLICY IF EXISTS makes re-runs safe.
DROP POLICY IF EXISTS admin_organizations_insert ON app.organizations;
DROP POLICY IF EXISTS admin_organizations_select ON app.organizations;
DROP POLICY IF EXISTS admin_organizations_update ON app.organizations;
DROP POLICY IF EXISTS admin_sites_insert ON app.sites;
DROP POLICY IF EXISTS admin_sites_select ON app.sites;
DROP POLICY IF EXISTS admin_sites_update ON app.sites;
