# SQL migration history

Create timestamped migrations with `./scripts/db/supabase.sh migration new <description>`. Never rewrite applied SQL.

| Version | Purpose | Evidence / activation state |
| --- | --- | --- |
| 20260928225500 | Create organizations | APPLIED in supplied audit |
| 20260929120000 | Move organizations to app_private, ENABLE/FORCE RLS, revoke broad grants | APPLIED in supplied audit |
| 20260930120000 | Reconcile organizations into app; add sites, memberships and assignments | APPLIED in supplied audit |
| 20261001100914 | Dedicated runtime role and SELECT-only tenant/site RLS on four existing tables | PROPOSED; isolated replay verified, shared DEV not applied by this task |
| 20261002111219 | Drop six untracked `admin_*` RLS policies on `app.organizations`/`app.sites`; restore the four `context_*` policy source of truth | PROPOSED; forward cleanup, no catalog change |

The supplied audit was received on 2026-10-01; its capture timestamp and execution origin are unknown. It is a dated observation, not fresh API runtime evidence. Historical checksums remain unchanged in `scripts/db/verify-state.mjs`; this MR adds the new migration hash for review.

`20261002111219` contains only `DROP POLICY IF EXISTS` for `admin_organizations_insert`, `admin_organizations_select`, `admin_organizations_update`, `admin_sites_insert`, `admin_sites_select` and `admin_sites_update`. Those policies were created directly in live DEV outside the migration history. The post-migration policy catalog is unchanged because the reviewed set remains the four `context_*` policies. The matching one-time DEV repair SQL is `scripts/db/repair/20261002_dev_untracked_admin_policies_repair.sql`; run it manually before the migration pipeline so the live catalog matches the pre-apply expectation.

The new migration preserves existing data, owners, constraints and indexes. It creates `gymtrack_runtime` as NOLOGIN with no password or privileged attributes. Login/password provisioning is a separate runtime configuration step. No future write policies or privileged helpers are added. Unexpected existing runtime role/policies fail rather than being adopted.

Use the [governed DEV migration workflow](../../docs/database-migrations.md) and [coordinated activation handoff](../../docs/database-security-foundation.md). Feature/MR pipelines and previews never mutate shared DEV schema.
