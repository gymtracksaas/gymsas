# Gymtrack

The [canonical application repository](https://gitlab.com/trackgym101/gymsas) contains a Next.js web app and NestJS API in one pnpm workspace. The API uses Supabase Auth identities and PostgreSQL/Drizzle with restricted runtime access and RLS; the web app manages sessions and calls the API. SQL migrations live here. Encrypted environment values and sync tooling live in [gymsas-config](https://gitlab.com/trackgym101/gymsas-config).

## Develop locally

Use Node `24.18.0` and pnpm `11.15.0` as declared by the repository. Install and consult the example files for variable **names**. For actual DEV values, clone the [config repository](https://gitlab.com/trackgym101/gymsas-config) as a sibling and follow its [SOPS local process recipe](https://gitlab.com/trackgym101/gymsas-config/-/blob/main/docs/WORKFLOW.md#developer-changes). Never commit populated env files.

```sh
corepack enable
corepack prepare pnpm@11.15.0 --activate
pnpm install --frozen-lockfile
```

Start `pnpm dev:api` and `pnpm dev:web` through the config recipe, each in its own terminal with its own encrypted DEV file. Default local ports are API `3001` and web `3000`. Local development targets the verified shared Supabase DEV project; coordinate data changes, use synthetic fixtures and keep runtime/migration credentials separate. Consult the [environment index](docs/environments.md) before any hosted operation.

## Validate and ship

`pnpm check` covers web lint/types/tests/build, API lint/types/unit/HTTP tests/build and delivery tests. `pnpm test:database` runs the separate isolated PostgreSQL/RLS gate. `pnpm db:new <name>` and `pnpm db:register` manage append-only SQL; [migration workflow](docs/database-migrations.md) explains authorized application. Application changes branch from and target `develop`; config changes target that repo's `main`. Delivery modes, activation gates and production approvals are in [delivery](docs/simple-delivery.md).

CircleCI runs application, isolated database, and migration-history validation on branch pushes. GitLab MR runner jobs and develop-push jobs are suppressed; main-push validators remain unchanged. Independent review of the final SHA is a manual team requirement, and automatic approval enforcement is deferred. GitLab “Pipelines must succeed” remains enabled, so verify the CircleCI status is associated with the MR candidate. App migration/coordinated delivery remains disabled; the separate GitHub config DEV delivery is unchanged. See [CI and shipping](docs/agents/git-ci-shipping.md).

Start with [domain context](CONTEXT.md) and [engineering guidance](AGENTS.md), then [API](apps/api/README.md) or [web](apps/web/README.md). The [archive](docs/archive/README.md) contains historical evidence, not current status.
