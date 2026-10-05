# Historical incident record; verify current database state before acting

> Preserved from `docs/incidents/2026-10-02-dev-admin-schema-drift.md` at the reviewed develop baseline. Its observations and statuses are dated; use [current guidance](../../../AGENTS.md) and [delivery](../../simple-delivery.md) for present operations.

# DEV admin schema drift — 2026-10-02

## Summary

The shared DEV Supabase project (`hlycqcypnlycidpgkkyb`) received a partial,
out-of-band application of the Admin Lite database foundation that belongs to
the unmerged feature MR !41 (`feat_wave0`, migration
`20261001134401_admin_metadata_crud.sql`). The objects were created directly in
DEV while the migration version was never recorded in
`supabase_migrations.schema_migrations`. DEV migration history therefore
remained at four versions:

```
20260928225500
20260929120000
20260930120000
20261001100914
```

This document records the incident and the governed reconciliation that
supersedes it. It contains no credentials, connection strings, tokens or
Auth user identifiers.

## Observed DEV state

Canonical business tables (owned by `postgres`, RLS/FORCE RLS enforced):

- `app.organizations`
- `app.sites`
- `app.staff_memberships`
- `app.site_assignments`

Pre-applied Admin Lite footprint not present in migration history:

- `app.organizations.status` with `organizations_status_check`
- `private.platform_admins`, `private.staff_invitations`, `private.audit_events`
- private indexes and private RLS/FORCE RLS
- `private.platform_admins.platform_admins_self_select`
- `private.audit_events.audit_events_insert`
- narrow runtime grants (organization/site `INSERT`, column-level `UPDATE`,
  `SELECT` on the four business tables, `private` schema `USAGE`,
  `INSERT` on `private.audit_events`, `SELECT` on `private.platform_admins`)

Live data that had to be preserved:

- organization lifecycle values (`active`, `provisioning`)
- one `private.platform_admins` row
- zero `private.staff_invitations` rows
- zero `private.audit_events` rows

## Diagnostic action

During diagnosis, six `admin_*` RLS policies on `app.organizations` and
`app.sites` were created outside migration history and were manually removed
from DEV with a temporary, idempotent repair SQL
(`DROP POLICY IF EXISTS` only):

```
admin_organizations_insert
admin_organizations_select
admin_organizations_update
admin_sites_insert
admin_sites_select
admin_sites_update
```

The temporary repair removed no tables and no rows, and it did not modify
`supabase_migrations.schema_migrations`. It was a diagnosis aid only. Its file
was intentionally deleted from the repository because rerunning it after the
canonical reconciliation would remove valid, now-canonical policies.

## What was NOT done

- No `DROP TABLE`, `TRUNCATE`, `DELETE` or data rewrite on shared DEV.
- No `supabase migration repair`.
- No manual insert into `supabase_migrations.schema_migrations`.
- No `db reset`.
- No production action.

## Resolution

The canonical fix is a single forward reconciliation migration created with
`pnpm db:new reconcile_admin_metadata_schema`. It adopts the intended Admin Lite
foundation into migration history and works from both starting states:

- a clean database upgraded through `20261001100914` with no Admin Lite
  objects, and
- the documented DEV transitional state above.

It is data-preserving and fail-closed on incompatible object shapes. After the
reconciliation migration is applied through the protected DEV migration
coordinator, the database returns to strict migration governance: shared DEV
schema changes happen only through the protected, serialized `develop`
migration workflow.

## Status

Repository work is complete pending human review and the governed DEV
activation. No shared DEV write was performed while preparing this change.
