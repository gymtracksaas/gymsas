# Gymtrack

The application repository is [GitHub `gymtracksaas/gymsas`](https://github.com/gymtracksaas/gymsas), with `develop` as its development target. It contains a Next.js web app and NestJS API in one pnpm workspace. The API uses Supabase Auth identities and PostgreSQL/Drizzle with restricted runtime access and RLS; the web app manages sessions and calls the API. SQL migrations live here. Local development reads Infisical when the machine has it, and local env files otherwise. Hosted configuration and sync tooling live in the active [GitHub `trackgym101/-gymsas-config`](https://github.com/trackgym101/-gymsas-config) repository, targeting `main`.

## Develop locally

DEV settings live in one Infisical project, **GymTrack**. The apps read them each time they start, so there is no `.env` file to copy, share or commit.

**No Infisical on this machine?** Keep the env files you already have. `pnpm dev:api` and `pnpm dev:web` use them and say so. They look in the app folder first (`apps/api/.env`, `apps/web/.env.local`), then in the root `.env.dev`. A linked worktree uses the `.env.dev` of its main checkout. Infisical wins when both exist. Local apps refuse to start with PROD settings.

Pick your path:

| You are | Sign in with | Then run |
|---|---|---|
| A person on your own computer | `infisical login` | [First-time setup](#first-time-setup) |
| An agent, or anyone on a shared machine | A machine identity | [Agent setup](#run-from-an-agents-own-machine) |
| Already working with local env files | Nothing | `pnpm dev:api` and `pnpm dev:web` |
| Testing without shared DEV | Nothing | `pnpm qa:journeys` ([guide](docs/agents/testing.md#choose-your-verification-path)) |

### First-time setup

1. Ask the project owner to invite you to GymTrack in Infisical.
2. Install Node `24.24.0`, pnpm `11.15.0` and the [Infisical CLI](https://infisical.com/docs/cli/install) (tested with 0.46.4). On Windows use `winget install infisical` instead of the npm command below.
3. Copy the project ID from **GymTrack → Settings** in Infisical, then run:

```sh
corepack enable
corepack prepare pnpm@11.15.0 --activate
pnpm install --frozen-lockfile
npm install -g @infisical/cli@0.46.4
infisical login
export INFISICAL_PROJECT_ID='<GymTrack project ID>'
pnpm env:check
```

`INFISICAL_PROJECT_ID` is not a secret. Add it to your shell profile so you set it once. After `env:check` passes with Infisical, you can move old env files out of `apps/api` and `apps/web`. Until then their extra names still load.

**Every day:** run `pnpm dev:api` and `pnpm dev:web` in two terminals. Open [the app](http://localhost:3000/login) and check [API health](http://localhost:3001/health) and [the database](http://localhost:3001/health/database).

### Run from an agent's own machine

The owner creates one machine identity per agent in **GymTrack → Access control → Machine identities**, with the **Viewer** role and Universal Auth. Set both access token TTLs to `3600`, and give the client secret an expiry and unlimited uses. Store these in the agent's private environment settings, never in Git, a prompt or an issue:

| Variable | Value |
|---|---|
| `INFISICAL_PROJECT_ID` | GymTrack project ID |
| `INFISICAL_UNIVERSAL_AUTH_CLIENT_ID` | The identity's client ID |
| `INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET` | The identity's client secret |
| `E2E_OWNER_EMAIL`, `E2E_OWNER_PASSWORD` | A dedicated DEV test account, only for signing in to the app |

```sh
npm install -g @infisical/cli@0.46.4
pnpm agent:setup
```

`agent:setup` installs dependencies and Chromium, then checks the DEV settings this machine can use. If that last check finds neither Infisical nor local env files, the installation is still complete; use `pnpm qa:journeys`. On a fresh Linux machine also run `pnpm exec playwright install-deps chromium`. Then start `pnpm dev:api` and `pnpm dev:web`. The apps never receive the Infisical credentials.

- **Default to `pnpm qa:journeys`.** It uses a disposable database and synthetic accounts and needs PostgreSQL 17. Use shared DEV only when the change needs real Supabase Auth or DEV data.
- **Viewer can read every folder and environment in the project**, including migration, CI and operations keys, because [custom roles need a paid plan](https://infisical.com/docs/documentation/platform/access-controls/role-based-access-controls). Holding a key is not permission to use it: [standing authorization](AGENTS.md#standing-authorization) still applies. Keep production values out of this project.
- To remove an agent, delete its machine identity and rotate the values it could read.

### Use a key the apps do not load

The apps load only their own settings. For an authorized task that needs another DEV key, ask for it by name:

```sh
pnpm env:run MIGRATION_DATABASE_URL pnpm db:plan:dev
pnpm env:run GRAFANA_TOKEN,SENTRY_API_TOKEN node my-script.mjs
```

`env:run` uses a value already in your shell, then Infisical, then the root `.env.dev`. Only the command you run receives the keys you name, and their values are never printed. If a key is missing everywhere, it names the key; skip that step and continue. It reads DEV only, never PROD.

### Pull and push

`pnpm install` turns on a small check after `git pull` and before `git push`. It says whether this machine uses Infisical or local env files, and names any new variable. It works offline, never signs in, never changes or uploads an env file, and never stops the pull or push. It stays off in CI and when you already have your own Git hooks. Like `pnpm install`, it runs code from the branch you have checked out, so review an outside contributor's branch first. Turn it off with `git config core.hooksPath /dev/null`.

### Add or change a variable

1. **Change a value:** edit it in Infisical, then restart the app. Everyone gets it on their next start.
2. **Add a variable:** add its name to `apps/api/.env.example` or `apps/web/.env.example` in your PR, and its value to `/api` or `/web` in Infisical. Viewer access cannot add values, so ask the owner. If you use local env files, add the value there too. Branches without the name skip it with a warning.
3. Hosted DEV and PROD do not read Infisical. Update them through the [config repository](https://github.com/trackgym101/-gymsas-config/blob/main/docs/WORKFLOW.md).

### If startup fails

| Message | Meaning |
|---|---|
| `Using your local … for apps/…` | Nothing is broken. The text before it says why Infisical was not used. |
| `Infisical is not set up on this machine` | Export `INFISICAL_PROJECT_ID` to use Infisical. |
| `Infisical machine sign-in failed` | The client secret is wrong or expired, or the CLI is missing. Create a new secret and update the agent's settings. |
| `Cannot read DEV` | Install the CLI, run `infisical login` again, and check your access to GymTrack. |
| `Missing or unsafe DEV … settings` | Fix the value in Infisical or `.env.dev`. See the rules below. |
| `… points to PROD` | Replace the PROD values in that file with DEV values. |
| `No local env file was found` | This machine has neither source. Set up Infisical, or use `pnpm qa:journeys`. |
| `… also exists. Infisical values win` | Nothing is broken. Move that file away when you no longer need it. |
| `Skipped DEV … names` | Nothing is broken. Update your branch if you need that variable. |
| `Observe disabled for local DEV` | Nothing is broken. Local Observe needs its own `OBSERVE_LOCAL_APP_KEY` and `OBSERVE_LOCAL_APP_SECRET`. |

`/api` must hold the DEV `gymtrack_runtime` pooler on port 6543 with `?sslmode=require`, `PORT=3001` and `http://localhost:3000` in `CORS_ALLOWED_ORIGINS`. `/web` must hold `NEXT_PUBLIC_API_URL=http://localhost:3001`. Both use the same DEV Auth project and publishable key. See [local setup and migration workflow](docs/database-migrations.md#local-application-development).

DEV is shared by local development, previews and acceptance; PROD has separate targets. Find target mappings in the [app environment registry](docs/environments.json) and the [config environment guide](https://github.com/trackgym101/-gymsas-config/blob/main/docs/ENVIRONMENTS.md).

## Validate and ship

Use [focused local checks](docs/agents/testing.md#changed-test-runner-and-focused-checks) before pushing. GitHub Actions runs the full validation suite.

`pnpm check` covers web lint/types/tests/build, API lint/types/unit/HTTP tests/build and delivery tests. `pnpm test:database` runs separate disposable PostgreSQL 17/RLS acceptance in CI (or optionally on a workstation with its binaries); it is not required for app startup. `pnpm db:new <name>` and `pnpm db:register` manage append-only SQL; the [migration workflow](docs/database-migrations.md) explains authorized local DEV application. Application changes branch from and target `develop`; config changes target that repo's `main`. Use the [agent delivery runbook](docs/delivery.md) for the supervised SQL, merge, config and owner-delivery sequence. [Delivery status](docs/delivery.md) owns active and disabled publishing routes.

GitHub Actions validates pull requests and pushes to develop and main. Require the validation-gate check and one review. See [CI and shipping](docs/ci-cd.md).

Start with [domain context](CONTEXT.md) and [engineering guidance](AGENTS.md), then [API](apps/api/AGENTS.md) or [web](apps/web/AGENTS.md).
