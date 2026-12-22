# Gymtrack

The application repository is [GitHub `gymtracksaas/gymsas`](https://github.com/gymtracksaas/gymsas), with `develop` as its development target. It contains a Next.js web app and NestJS API in one pnpm workspace. The API uses Supabase Auth identities and PostgreSQL/Drizzle with restricted runtime access and RLS; the web app manages sessions and calls the API. SQL migrations live here. Local development reads Infisical. Hosted configuration and sync tooling live in the active [GitHub `trackgym101/-gymsas-config`](https://github.com/trackgym101/-gymsas-config) repository, targeting `main`.

## Develop locally

Use Node `24.18.0`, pnpm `11.15.0` and the [Infisical CLI](https://infisical.com/docs/cli/reference) (tested with 0.46.4). On a personal machine, run `infisical login` and select the GymTrack organization. Copy the **project ID** from GymTrack project settings. The project ID can be reused across worktrees. On a shared machine use a short-lived `INFISICAL_TOKEN` from a scoped machine identity in the current session. Keep credentials out of Git, shell history and profiles.

```sh
corepack enable
corepack prepare pnpm@11.15.0 --activate
pnpm install --frozen-lockfile
export INFISICAL_PROJECT_ID='<GymTrack project ID>'
pnpm env:check
```

Run `pnpm dev:api` and `pnpm dev:web` in separate terminals with the same project ID and authentication. Open [web](http://localhost:3000/login) and check [API health](http://localhost:3001/health) and [database readiness](http://localhost:3001/health/database).

- Each start fetches only its own GymTrack Development folder (`/api` or `/web`) from US Cloud. Edit values in Infisical and restart the affected app. No Git hooks, uploads, generated env files or offline fallback. `pnpm env:check` validates both folders and compares the publishable keys without printing values.
- Use a clean worktree or move existing app-level `.env`, `.env.local`, `.env.development` and `.env.development.local` files or symlinks outside the checkout first. Preserve their targets. [Next.js loads local files automatically](https://nextjs.org/docs/app/guides/environment-variables). The launcher refuses to mix sources.
- Keep keys aligned with each app’s `.env.example`. Web accepts public settings and the server-only demo relay and trace settings. API requires the DEV `gymtrack_runtime` pooler on port 6543 with `?sslmode=require`. Hosted Observe keys are dropped. Local Observe needs both `OBSERVE_LOCAL_APP_KEY` and `OBSERVE_LOCAL_APP_SECRET`, otherwise it stays off. Keep migration, CI and operations credentials separate.
- Set `NEXT_PUBLIC_API_URL=http://localhost:3001`, include `http://localhost:3000` in `CORS_ALLOWED_ORIGINS` and allow `http://localhost:3000/auth/callback` in DEV Auth. Both apps use shared Supabase DEV. Coordinate changes and use owned synthetic fixtures. See [local setup and migration workflow](docs/database-migrations.md#local-application-development).

### Run from an agent's own machine

A cloud agent such as Grok gets no `.env` file. Store these in the agent's private environment settings, never in Git, a prompt or an issue:

| Setting | Value |
|---|---|
| `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID` | Client ID of the agent's own machine identity |
| `INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET` | Client secret of that identity |
| `INFISICAL_PROJECT_ID` | GymTrack project ID |

```sh
npm install -g @infisical/cli@0.46.4
pnpm agent:setup
```

`agent:setup` installs dependencies and Chromium, signs in and validates DEV. On a fresh Linux machine also run `pnpm exec playwright install-deps chromium`. Then start `pnpm dev:api` and `pnpm dev:web`. Each start signs in for a new short-lived token, and neither app receives the Infisical credentials.

- **Default to `pnpm qa:journeys`.** It uses a disposable database and synthetic accounts, needs no Infisical access and requires [PostgreSQL 17 binaries](docs/agents/testing.md#choose-your-verification-path). Use shared DEV only when the change needs real Supabase Auth or DEV data, with a dedicated test account.
- Agents use the same GymTrack project as developers. Give each agent its own machine identity with the project **Viewer** role, never Admin.
- Viewer can read every folder and environment in the project, including migration, CI and operations values, because [custom roles need a paid plan](https://infisical.com/docs/documentation/platform/access-controls/role-based-access-controls). The launcher loads only DEV `/api` and `/web`, but that does not restrict the identity itself. Keep production values out of this project while agents have access.
- To remove an agent, delete its machine identity and rotate the values it could read.

DEV is shared by local development, previews and acceptance; PROD has separate targets. Find target mappings in the [app environment registry](docs/environments.json) and the [config environment guide](https://github.com/trackgym101/-gymsas-config/blob/main/docs/ENVIRONMENTS.md).

## Validate and ship

Use [focused local checks](docs/agents/testing.md#changed-test-runner-and-focused-checks) before pushing. GitHub Actions runs the full validation suite.

`pnpm check` covers web lint/types/tests/build, API lint/types/unit/HTTP tests/build and delivery tests. `pnpm test:database` runs separate disposable PostgreSQL 17/RLS acceptance in CI (or optionally on a workstation with its binaries); it is not required for app startup. `pnpm db:new <name>` and `pnpm db:register` manage append-only SQL; the [migration workflow](docs/database-migrations.md) explains authorized local DEV application. Application changes branch from and target `develop`; config changes target that repo's `main`. Use the [agent delivery runbook](docs/delivery.md) for the supervised SQL, merge, config and owner-delivery sequence. [Delivery status](docs/delivery.md) owns active and disabled publishing routes.

GitHub Actions validates pull requests and pushes to develop and main. Require the validation-gate check and one review. See [CI and shipping](docs/ci-cd.md).

Start with [domain context](CONTEXT.md) and [engineering guidance](AGENTS.md), then [API](apps/api/AGENTS.md) or [web](apps/web/AGENTS.md).
