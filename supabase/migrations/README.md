# SQL migration history

Create timestamped migrations with `./scripts/db/supabase.sh migration new <description>`. Never rewrite applied SQL.

| Version | Purpose | Evidence / activation state |
| --- | --- | --- |
| 20260928225500 | Create organizations | APPLIED in supplied audit |
| 20260929120000 | Move organizations to app_private, ENABLE/FORCE RLS, revoke broad grants | APPLIED in supplied audit |
| 20260930120000 | Reconcile organizations into app; add sites, memberships and assignments | APPLIED in supplied audit |
| 20261001100914 | Dedicated runtime role and SELECT-only tenant/site RLS on four existing tables | PROPOSED; isolated replay verified, shared DEV not applied by this task |

The supplied audit was received on 2026-10-01; its capture timestamp and execution origin are unknown. It is a dated observation, not fresh API runtime evidence. Historical checksums remain unchanged in `scripts/db/verify-state.mjs`; this MR adds the new migration hash for review.

The new migration preserves existing data, owners, constraints and indexes. It creates `gymtrack_runtime` as NOLOGIN with no password or privileged attributes. Login/password provisioning is a separate runtime configuration step. No future write policies or privileged helpers are added. Unexpected existing runtime role/policies fail rather than being adopted.

Use the [governed DEV migration workflow](../../docs/database-migrations.md) and [coordinated activation handoff](../../docs/database-security-foundation.md). Feature/MR pipelines and previews never mutate shared DEV schema.
