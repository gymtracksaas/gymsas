# SQL migration history

This directory contains append-only ordered SQL and `manifest.json` checksums. Create with `pnpm db:new <name>`; review SQL/grants/policies and register with `pnpm db:register`. Review expected catalogs in `scripts/db/catalogs`; neither registration nor an isolated replay proves hosted target readiness.

`20261002114404` is the canonical Admin Lite foundation/reconciliation migration, already in registered history. Do not recreate it from the older foundation report. Confirm the target's applied history and catalog using the authorized runner or a delivery receipt before making a fresh hosted-state claim.

Use the [migration workflow](../../docs/database-migrations.md) for checks, authorized DEV application, drift and recovery. The [database security guide](../../docs/agents/database-security.md) explains runtime role/RLS; [delivery](../../docs/simple-delivery.md) explains coordinated and legacy jobs. Applied SQL is never renamed or rewritten: add a forward migration. Feature/MR pipelines and previews never mutate shared DEV. Historical reconciliation evidence is in the [archive](../../docs/archive/README.md).
