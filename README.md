# Gymtrack

The application repository is [GitLab `trackgym101/gymsas`](https://gitlab.com/trackgym101/gymsas), with `develop` as its development target. It contains a Next.js web app and NestJS API in one pnpm workspace. The API uses Supabase Auth identities and PostgreSQL/Drizzle with restricted runtime access and RLS; the web app manages sessions and calls the API. SQL migrations live here. Encrypted environment values and sync tooling live in the active [GitHub `trackgym101/-gymsas-config`](https://github.com/trackgym101/-gymsas-config) repository, targeting `main`; the GitLab config repository is historical.

## Develop locally

Use Node `24.18.0` and pnpm `11.15.0` as declared by the repository. Install and consult `apps/api/.env.example` and `apps/web/.env.example` for variable names. Put approved DEV runtime values in ignored `apps/api/.env` and `apps/web/.env.local`, using the config team's [SOPS local process recipe](https://github.com/trackgym101/-gymsas-config/blob/main/docs/WORKFLOW.md) or approved secret channel. The ordinary API runtime file contains only restricted `gymtrack_runtime` `DATABASE_URL` and Auth settings; migration credentials are separate and never belong in runtime env. Never commit populated env files.

```sh
corepack enable
corepack prepare pnpm@11.15.0 --activate
pnpm install --frozen-lockfile
```

Start `pnpm dev:api` and `pnpm dev:web` in separate terminals. API is `http://localhost:3001`; web is `http://localhost:3000`. Set web `NEXT_PUBLIC_API_URL` to the local API URL, API `CORS_ALLOWED_ORIGINS` to the local web origin, and allow `http://localhost:3000/auth/callback` in the existing DEV Supabase Auth redirect configuration. Both apps use shared Supabase DEV Auth; API uses shared DEV PostgreSQL through `gymtrack_runtime`. No local PostgreSQL, local Supabase or Docker is required. Coordinate shared data changes and use owned synthetic fixtures. See [local setup and migration workflow](docs/database-migrations.md#local-application-development). Get the DEV publishable Auth key through the approved configuration process.

DEV is shared by local development, previews and acceptance; PROD has separate targets. Find target mappings in the [app environment registry](docs/environments.json) and the [config environment guide](https://github.com/trackgym101/-gymsas-config/blob/main/docs/ENVIRONMENTS.md).

## Validate and ship

Use [focused local checks](docs/agents/testing.md#changed-test-runner-and-focused-checks) during editing and before handoff. Full app/repository suites are not local defaults; required final-SHA CI runs the complete application/database gates before merge via GitHub Actions + Blacksmith (`pnpm ci:run`). Active CI runs four Member Playwright shards (`member-browser-validation`) plus the 63-ID Auth/API smoke; keep other local browser/DEV acceptance for changed journeys, and do not read a green workflow as proof of the journeys it does not run.

`pnpm check` covers web lint/types/tests/build, API lint/types/unit/HTTP tests/build and delivery tests. `pnpm test:database` runs separate disposable PostgreSQL 17/RLS acceptance in CI (or optionally on a workstation with its binaries); it is not required for app startup. `pnpm db:new <name>` and `pnpm db:register` manage append-only SQL; the [migration workflow](docs/database-migrations.md) explains authorized local DEV application. Application changes branch from and target `develop`; config changes target that repo's `main`. Use the [agent delivery runbook](docs/delivery.md) for the supervised SQL, merge, config and owner-delivery sequence. [Delivery status](docs/delivery.md) owns active and disabled publishing routes.

GitHub Actions + Blacksmith (`EGA-BUILDS/gymtrack-ci-cd`) validates the application, disposable database, browser journeys, and migration history when dispatched via `pnpm ci:run` on MR readiness (0 CI minutes on drafts; CircleCI is paused as a rollback net). Native GitLab runner jobs are suppressed. Independent review of the final SHA is a manual team requirement, and automatic approval enforcement is deferred. GitLab “Pipelines must succeed” remains enabled, so verify the `Blacksmith / Gymtrack validation` status is associated with the MR candidate. GitHub Actions also owns config-repository CI/CD; its DEV config-delivery workflow runs only when the repository variable `CONFIG_DEV_DELIVERY_ENABLED` is exactly `true` and remains separate from app migration/coordinated delivery. Verify the current gate and delivery evidence in the config repository. App migration/coordinated delivery remains disabled. See [CI and shipping](docs/ci-cd.md) and the config team's [canonical workflow](https://github.com/trackgym101/-gymsas-config/blob/main/docs/WORKFLOW.md).

Start with [domain context](CONTEXT.md) and [engineering guidance](AGENTS.md), then [API](apps/api/AGENTS.md) or [web](apps/web/AGENTS.md).
