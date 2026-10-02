# Gymtrack

The canonical application repository is [GitLab `trackgym101/gymsas`](https://gitlab.com/trackgym101/gymsas). It is one pnpm monorepo with an independently runnable Next.js web app (`apps/web`) and NestJS API (`apps/api`). GitHub is a historical mirror, not an active source of truth.

## Local development

Use the Node.js engine and pnpm package manager pinned in `package.json`. No Docker or local Supabase service is required.

```sh
corepack enable
corepack prepare pnpm@11.15.0 --activate
pnpm install --frozen-lockfile
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
pnpm dev:web
```

In a second terminal, run `pnpm dev:api`. The web app listens on port `3000`; the API listens on port `3001`. The API defaults to allowing only `http://localhost:3000`. Its `CORS_ALLOWED_ORIGINS` setting accepts a comma-separated list of exact origins and rejects `*`.

The web app uses Supabase in the browser for Auth and calls the NestJS API for Gymtrack business data. The API verifies Supabase JWTs and resolves current staff access from PostgreSQL; Supabase identity and client-provided role or tenant data do not grant business access. Local and preview targets use the verified shared DEV project. Do not substitute another project or guess a target. See [the environment register](docs/environments.md).

## Checks

```sh
pnpm check
pnpm check:web
pnpm check:api
```

The web checks are ESLint, TypeScript, and Next.js build; the web scaffold has no behavioral test suite. API checks are Oxlint, TypeScript, Vitest unit tests, Vitest e2e tests, and Nest build. `pnpm install --frozen-lockfile` is the supported install for local and CI.

## Delivery and data safety

Use short-lived feature branches and merge requests into protected `develop`. Keep it synchronized with the reviewed app `main` release baseline. Application CI validates the checked-out MR SHA. Shared DEV is used for development and acceptance and is shared across developers and previews. Feature/MR pipelines must never apply migrations or mutate shared DEV schema.

The app repository owns the coordinated DEV pipeline and its per-environment serialization. It validates the application, applies reviewed SQL, synchronizes reviewed config from `gymsas-config`, builds web and API from the selected app SHA, runs smoke checks, then assigns aliases. A successful `deliver_dev` job with its `delivery.json` artifact is evidence of completed delivery. Config changes are coordinated through the app pipeline. SQL under `supabase/migrations/` is the only schema history; create/register migrations with `pnpm db:new <description>` and `pnpm db:register`. Do not use dashboard schema edits. See the [delivery workflow](docs/simple-delivery.md).

A merge to `develop` integrates DEV; it does not authorize a production release. PROD is independently gated by verified targets, exact app/config SHAs, the reviewed migration range and recorded release agreements. Keep API runtime `DATABASE_URL` separate from migration `MIGRATION_DATABASE_URL`; do not put either in browser configuration. Never copy DEV records or Auth users into PROD. Use synthetic fixtures only.

See [root agent guidance](AGENTS.md), [domain/context contract](CONTEXT.md), [environment register](docs/environments.md), [migration workflow](docs/database-migrations.md), [production release runbook](docs/releases/production.md), and the [Wave 0 implementation checklist/evidence](docs/wave-0/implementation-checklist.md). [Team onboarding](https://app.notion.com/p/3e96fb0cea4b81f297b4db35a00fb514) covers GitLab access and current config-repo status. The separate [config repository](https://gitlab.com/trackgym101/gymsas-config) owns encrypted configuration only.
