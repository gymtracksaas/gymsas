# SQL migration history

Create and register timestamped migrations with `pnpm db:new <description>` and `pnpm db:register`. Never rewrite applied SQL.

| Version | Purpose | Evidence / activation state |
| --- | --- | --- |
| 20260928225500 | Create organizations | APPLIED in supplied audit |
| 20260929120000 | Move organizations to app_private, ENABLE/FORCE RLS, revoke broad grants | APPLIED in supplied audit |
| 20260930120000 | Reconcile organizations into app; add sites, memberships and assignments | APPLIED in supplied audit |
| 20261001100914 | Dedicated runtime role and SELECT-only tenant/site RLS on four existing tables | APPLIED in supplied audit |
| 20261002114404 | Reconcile/adopt the Admin Lite foundation: `organizations.status`, `private` tables, reviewed policies and narrow runtime privileges | Canonical and applied in shared DEV |

Earlier migration status observations are historical evidence, not fresh API runtime evidence. Historical checksums remain unchanged in `scripts/db/verify-state.mjs`; new migrations require their reviewed registration and catalog expectations.

`20261002114404` adopts the Admin Lite database foundation that was applied to DEV out of band under unmerged MR !41. It is idempotent and data-preserving: it adds `app.organizations.status` (existing rows backfilled to `active`, default `provisioning`, `NOT NULL` with accepted values `provisioning`/`active`/`suspended`), the `private` schema and its three tables, their RLS/FORCE RLS, the `platform_admins_self_select` and `audit_events_insert` private policies, the six `admin_*` organization/site policies, and the canonical narrow runtime grants. It recreates the six `admin_*` policies that a diagnostic step had removed from DEV. It performs no data-destructive table/column/schema operation and no row deletion or truncation; its only drops are `DROP POLICY IF EXISTS`, the `organizations_status_check` constraint recreate, and temporary helper functions. No table is recreated and incompatible existing shapes fail closed. See [the incident record](../../docs/incidents/2026-10-02-dev-admin-schema-drift.md).

Application-side Platform Admin authorization and UI are still in progress. `gymtrack_runtime` remains restricted: non-superuser, non-`BYPASSRLS`, not an owner of business tables, and without `CREATEDB`, `CREATEROLE` or replication. Runtime and migration credentials remain separate.

Use the current [governed DEV migration workflow](../../docs/database-migrations.md). The [database security foundation](../../docs/database-security-foundation.md) is historical activation evidence; it is not current delivery guidance. Feature/MR pipelines and previews never mutate shared DEV schema.
