# Gymtrack

The canonical application repository is [GitLab `trackgym101/gymsas`](https://gitlab.com/trackgym101/gymsas). It is one pnpm monorepo with an independently runnable Next.js web app (`apps/web`) and NestJS API (`apps/api`). GitHub is a historical mirror, not an active source of truth.

## Local development

Use Node.js `24.18.0` and pnpm `11.15.0`. No Docker or local Supabase service is required.

```sh
corepack enable
corepack prepare pnpm@11.15.0 --activate
pnpm install --frozen-lockfile
cp apps/api/.env.example apps/api/.env
cp apps/web/.env.example apps/web/.env.local
pnpm dev:web
```

In a second terminal, run `pnpm dev:api`. The web app listens on port `3000`; the API listens on port `3001`. The API defaults to allowing only `http://localhost:3000`. Its `CORS_ALLOWED_ORIGINS` setting accepts a comma-separated list of exact origins and rejects `*`.

The web scaffold currently does not call the API or Supabase, and the API scaffold has no Supabase integration. Once the Gymtrack shared DEV project is verified, local environment configuration will point both apps to DEV. Do not substitute a project from another account or guess a project ref. Current hosted target status is in [the environment register](docs/environments.md).

## Checks

```sh
pnpm check
pnpm check:web
pnpm check:api
```

The web checks are ESLint, TypeScript, and Next.js build; the web scaffold has no behavioral test suite. API checks are Oxlint, TypeScript, Vitest unit tests, Vitest e2e tests, and Nest build. `pnpm install --frozen-lockfile` is the supported install for local and CI.

## Delivery and data safety

Use short-lived feature branches and merge requests into `develop`. Keep `develop` synchronized with the reviewed `main` baseline; `main` remains the production release baseline. Application CI validates the checked-out MR SHA. The MR pipeline includes a fail-closed `check_approval` job requiring one approval from a developer other than the author on the current MR head. GitLab Free has no native required-approval rule here. Once a reviewer approves, retry the failed approval job and confirm the entire current-head pipeline passes before a maintainer merges. A project administrator must verify that `GITLAB_API_TOKEN` has minimal read-only API scope, is masked, and is not exposed to untrusted MR code. Shared DEV is intended for nonproduction development and acceptance; it is shared by every developer and preview, not isolated per branch or person. Feature branches and MR previews must never apply migrations. SQL under `supabase/migrations/` is the only schema history, and shared schema changes are intended to be applied only by an authorized serialized integration workflow—not by dashboard edits or local commands. That DEV workflow is not active until Gymtrack targets, credentials and deploy runtimes are verified.

A merge to `develop` supports integration against shared DEV; it does not authorize a production release. Production release requires an exact app SHA, config-repository SHA, migration list, target checks, and recorded agreement from all three developers, with `main` as the production release baseline. GitLab Free does not technically enforce that three-person agreement. Never copy DEV records or Auth users into PROD. Use synthetic fixtures only.

See [root agent guidance](AGENTS.md), [domain/context contract](CONTEXT.md), [environment register](docs/environments.md), [migration workflow](docs/database-migrations.md), [production release runbook](docs/releases/production.md), and the [Wave 0 implementation checklist/evidence](docs/wave-0/implementation-checklist.md). [Team onboarding](https://app.notion.com/p/3e96fb0cea4b81f297b4db35a00fb514) covers GitLab access and current config-repo status. The separate [config repository](https://gitlab.com/trackgym101/gymsas-config) owns encrypted configuration only.
