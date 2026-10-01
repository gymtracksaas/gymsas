# SQL migration history

Create timestamped migrations with `./scripts/db/supabase.sh migration new <description>`. Never rewrite applied SQL.

| Version | Purpose | Evidence / activation state |
| --- | --- | --- |
| 20260928225500 | Create organizations | APPLIED in supplied audit |
| 20260929120000 | Move organizations to app_private, ENABLE/FORCE RLS, revoke broad grants | APPLIED in supplied audit |
| 20260930120000 | Reconcile organizations into app; add sites, memberships and assignments | APPLIED in supplied audit |
| 20261001100914 | Dedicated runtime role and SELECT-only tenant/site RLS on four existing tables | PROPOSED; isolated replay verified, shared DEV not applied by this task |
| 20261001134401 | Admin metadata CRUD: organization status, live Platform Admin eligibility, narrow organization/site writes | PROPOSED; requires real PostgreSQL fresh and upgrade validation before shared DEV activation |

The supplied audit was received on 2026-10-01; its capture timestamp and execution origin are unknown. It is a dated observation, not fresh API runtime evidence. Historical checksums remain unchanged in `scripts/db/verify-state.mjs`; this MR adds the new migration hash for review.

The runtime security foundation migration preserves existing data, owners, constraints and indexes. It creates `gymtrack_runtime` as NOLOGIN with no password or privileged attributes. Login/password provisioning is a separate runtime configuration step.

The Admin metadata migration backfills existing organizations to `active`; new organizations default to `provisioning`. It adds `private.platform_admins` for live authorization and grants the runtime only the organization/site writes required by the CRUD API. It does not provision the first Platform Admin. The migration verifier registers the new hash and checks the added catalog. The migration must not be applied to shared DEV until the hosted security-foundation acceptance and fresh/upgrade migration tests pass.

Use the [governed DEV migration workflow](../../docs/database-migrations.md) and [coordinated activation handoff](../../docs/database-security-foundation.md). Feature/MR pipelines and previews never mutate shared DEV schema.
