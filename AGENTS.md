# Gymtrack repository guidance

- The canonical application repository is GitLab `trackgym101/gymsas`; GitHub mirrors are historical. Feature branches use merge requests into protected `develop`. App `main` is the production release boundary. Keep `develop` synchronized with the reviewed `main` baseline.
- This pnpm monorepo contains the Next.js web app in `apps/web` and NestJS API in `apps/api`. Read the Node engine and pnpm version from `package.json`; use frozen installs and the root scripts.
- Use the verified shared DEV project for local development. DEV is shared across developers and previews. See [environment identity](docs/environments.md) and its machine-readable register, `docs/environments.json`. Do not require Docker or local Supabase.
- `gymsas-config` stores reviewed encrypted application configuration. `gymsas` owns coordinated DEV delivery: the protected app pipeline serializes migration, config sync, exact-SHA web/API builds, smoke checks and alias updates. Config changes request that app-owned delivery. A successful `deliver_dev` and its `delivery.json` artifact are delivery evidence; a green pipeline alone is not.
- Keep API runtime `DATABASE_URL` separate from migration-only `MIGRATION_DATABASE_URL`. Never use migration credentials as API credentials. Real secrets, credential-bearing URLs, private SSH keys and private age identities stay out of Git, logs and examples.
- `supabase/migrations/` is the sole schema history. Use `pnpm db:new <description>` and `pnpm db:register` to add reviewed SQL migrations. Never edit applied SQL or use dashboard edits as schema history. Feature/MR pipelines and previews must not mutate shared DEV schema; the serialized app-owned coordinator handles DEV delivery.
- Supabase Auth establishes identity only. The API verifies the JWT; business authorization is resolved server-side on each request. Browser Supabase use is for Auth. Browser-facing Supabase roles do not receive direct access to Gymtrack business tables; trusted business operations go through Next.js and NestJS to PostgreSQL.
- PostgreSQL uses transaction-local verified request identity and RLS. Keep `gymtrack_runtime` non-superuser, non-`BYPASSRLS`, non-owner of business tables, and without `CREATEDB`, `CREATEROLE` or replication. Keep `app` and `private` outside browser-facing Supabase Data API schemas.
- The canonical Admin Lite database foundation, including `app.organizations.status` and reviewed `private` metadata tables/policies, is migration `20261002114404`. Application-side Platform Admin API and UI work is still in progress. Do not recreate the foundation or edit its applied migration.
- A merge to app `develop` integrates DEV only. PROD remains independently gated by verified targets, exact app/config SHAs, reviewed migrations, and the required release evidence. Never infer production authorization from a DEV merge.

## Source contracts

- [Domain and context contract](CONTEXT.md)
- [Environment identity register](docs/environments.md) and [machine-readable targets](docs/environments.json)
- [SQL migration workflow](docs/database-migrations.md)
- [Coordinated delivery workflow](docs/simple-delivery.md)
- [Controlled production release](docs/releases/production.md)
- [Wave 0 spec](https://app.notion.com/p/3e86fb0cea4b8122b417ce3ecb318715)
- [Wave 1 spec](https://app.notion.com/p/3e86fb0cea4b81e89691ea496f578ed3)
- [Separate config repository](https://gitlab.com/trackgym101/gymsas-config)
- [Generated web guidance](apps/web/AGENTS.md)

Run `pnpm check` before requesting review. Keep app validation separate from reviewer approval. Update supporting docs when a workflow or verified environment changes.
