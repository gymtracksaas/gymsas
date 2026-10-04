# SQL migration history

Create timestamped migrations with `./scripts/db/supabase.sh migration new <description>`. Never rewrite applied SQL.

| Version | Purpose | Evidence / activation state |
| --- | --- | --- |
| 20260928225500 | Create organizations | APPLIED in supplied audit |
| 20260929120000 | Move organizations to app_private, ENABLE/FORCE RLS, revoke broad grants | APPLIED in supplied audit |
| 20260930120000 | Reconcile organizations into app; add sites, memberships and assignments | APPLIED in supplied audit |
| 20261001100914 | Dedicated runtime role and SELECT-only tenant/site RLS on four existing tables | APPLIED in supplied audit |
| 20261002114404 | Reconcile/adopt the pre-applied Admin Lite foundation: `organizations.status`, `private` schema and tables, private and admin policies, narrow runtime writes | PROPOSED; clean and transitional replay verified, shared DEV not applied by this task |
| 20261004120849 | Customers, membership plans and customer memberships; composite tenant/site FKs and staff RLS | PREPARED ONLY; no DEV/PROD application |

The supplied audit was received on 2026-10-01; its capture timestamp and execution origin are unknown. It is a dated observation, not fresh API runtime evidence. Historical checksums remain unchanged in `scripts/db/verify-state.mjs`; this MR adds the new migration hash for review.

`20261002114404` adopts the Admin Lite database foundation that was applied to DEV out of band under unmerged MR !41. It is idempotent and data-preserving: it adds `app.organizations.status` (existing rows backfilled to `active`, default `provisioning`, `NOT NULL` with accepted values `provisioning`/`active`/`suspended`), the `private` schema and its three tables, their RLS/FORCE RLS, the `platform_admins_self_select` and `audit_events_insert` private policies, the six `admin_*` organization/site policies, and the canonical narrow runtime grants. It recreates the six `admin_*` policies that a diagnostic step had removed from DEV. It performs no data-destructive table/column/schema operation and no row deletion or truncation; its only drops are `DROP POLICY IF EXISTS`, the `organizations_status_check` constraint recreate, and temporary helper functions. No table is recreated and incompatible existing shapes fail closed. See [the incident record](../../docs/incidents/2026-10-02-dev-admin-schema-drift.md).

`gymtrack_runtime` remains NOLOGIN with no password or privileged attributes; login/password provisioning is a separate runtime configuration step. The old `20261002111219` cleanup migration and its repair script were removed before merge because they are superseded by this reconciliation.

Use the [governed DEV migration workflow](../../docs/database-migrations.md) and [coordinated activation handoff](../../docs/database-security-foundation.md). Feature/MR pipelines and previews never mutate shared DEV schema.
