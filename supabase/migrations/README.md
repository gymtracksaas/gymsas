# SQL migration history

Create reviewed, timestamped migrations here with `./scripts/db/supabase.sh migration new <description>`. Never rewrite applied SQL.

| Version | Purpose | Last read-only DEV evidence |
| --- | --- | --- |
| 20260928225500 | Create organizations | APPLIED |
| 20260929120000 | Move organizations to app_private, enable/FORCE RLS, revoke broad direct grants | NOT APPLIED |
| 20260930120000 | Auth access foundation: reconcile organizations into app, add sites/staff_memberships/site_assignments | NOT APPLIED |

These observations are not proof of future application. The security migration creates no runtime role, grants, or policies. See [the governed DEV workflow](../../docs/database-migrations.md) for serialized execution and live catalog verification.
