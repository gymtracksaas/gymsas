# Environment identity and delivery

`docs/environments.json` is the machine-readable Supabase target register. It marks DEV as verified for application integration and keeps PROD unverified. Confirm the target register and credentials through the authorized operator workflow before any external write. A project identity is not a database credential or permission to mutate it.

DEV is shared development and preproduction acceptance. The verified DEV project and the Vercel web/API Preview mappings are recorded in `gymsas-config/targets.json`. The app-owned protected `develop` coordinator serializes DEV migration, config synchronization, exact-SHA builds, runtime readiness, smoke checks and stable alias updates. Feature/MR pipelines and previews do not apply migrations or mutate shared schema. A successful `deliver_dev` job and its `delivery.json` artifact are the evidence of completed delivery.

Configuration values belong in reviewed encrypted files in `trackgym101/gymsas-config`; the application repository owns the delivery coordinator and SQL history. Local processes may use authorized local secrets, but never copy secret values into docs, Git, command arguments or logs. The API runtime `DATABASE_URL` must identify restricted `gymtrack_runtime`; migration-only `MIGRATION_DATABASE_URL` is separate and must not be used by the API or web app. Supabase Auth keys do not replace PostgreSQL business authorization.

## Production boundary

`main` is the application production release boundary. PROD remains independently gated while `docs/environments.json` reports it unverified. A release requires verified target identity, exact application and config commits, an approved migration range and recorded release agreements. A merge to `develop` or successful DEV delivery does not authorize PROD. Do not copy DEV records or Auth users into PROD.

See [coordinated delivery](simple-delivery.md), [SQL migrations](database-migrations.md), [the release runbook](releases/production.md), and the separate [configuration repository](https://gitlab.com/trackgym101/gymsas-config).
