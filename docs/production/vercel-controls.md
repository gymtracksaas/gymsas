# Vercel production controls

Gymtrack has two Vercel projects, the **web** app and the **API**, and one PROD Supabase project. This guide owns their identity, settings and access. The [automated release](rollout.md#automated-release) stages, promotes and checks both projects itself. Never stage or promote by hand next to it: that belongs to the [manual release](emergency-recovery.md#manual-release).

This is a procedure, not hosted evidence. Read the live settings. Changing one needs the owner's [authorization](../../AGENTS.md#standing-authorization).

## Identify the targets before any action

- Verify the actual Vercel team and **both** projects (web and API) plus the PROD Supabase project from live target evidence and the [app environment registry](../environments.json). The app registry records the Supabase database target. Verify the hosted configuration and both deployment targets separately. Never infer a target from a project name, an environment label, an alias or a submitted ID. A client-supplied ID is a requested target, not entitlement.
- Pin the app revision (the merged `main` SHA and its `prod-v*` tag), the config repository SHA and the SQL state **together**. Record them in the release pull request without credentials or secret values. Branch names, aliases and preview URLs rotate and are not release identity.
- Variable values live in the active GitHub config repository [`trackgym101/-gymsas-config`](https://github.com/trackgym101/-gymsas-config), as SOPS ciphertext plus `variables.json`, edited with `config:edit prod web` and `config:edit prod api` under its own reviewed [workflow](https://github.com/trackgym101/-gymsas-config/blob/main/docs/WORKFLOW.md). It is a private repository: if the link fails, ask the owner for access or its current location, and record the config SHA as not verified. Pin and record that config SHA. Config validation has no decryption identity and does not deploy the app; a config job is not proof of the running app or its values.
- Runtime database access uses the restricted `gymtrack_runtime` role. `MIGRATION_DATABASE_URL` belongs only to the authorized migration operator process from the approved secret channel; a service-role key or migration credential is never app runtime config. See [delivery](../delivery.md).

## Access and automatic publication

- Before merging, disable automatic production domain assignment on both projects and verify the Git deployment block and all other triggers. Vercel itself must do nothing on a merge into `main` or on a tag. Only the `production` job, or an authorized manual release, may build and promote. The job checks both settings before it changes anything.
- Inspect **both** projects for competing triggers: Git branch tracking, deploy hooks, CLI/CI scripts and the config repository delivery workflow. Do not add a deploy hook that builds an unspecified branch head — the released SHA must match the validated candidate and stale runs must not replace a newer release. If a competing trigger remains or a status association is ambiguous, stop the release handoff.
- Only an authorized release creates a `prod-v*` tag ([what GitHub enforces](main-release-gate.md#4-protected-tags-and-release-evidence)). A tag must never fire a deployment.
- Keep staged candidate URLs protected. Until promotion both production domains (`www.gymtrack.space` and `api.gymtrack.space`) stay on their prior deployment, and unauthenticated requests must be denied on staged candidate URLs. Official production custom domains are intentionally public and enforce application authentication (`401` on protected API routes, `307` redirect to `/login` on `/dashboard/*`).
- Vercel's documented GitHub Deployment Checks integration is not the GitHub Actions validation gate. Do not substitute a green Vercel status for the application evidence below.

## Exact candidate and release gate

See the [main release gate](main-release-gate.md). A green Vercel status never replaces it.

## Stage both projects

Automated: the [`stage` step](rollout.md#what-each-step-does). Manual only: [Phase 4](emergency-recovery.md#phase-4--stage-and-verify-the-webapi-pair).

## Promote the approved pair

Automated: the [`promote` step](rollout.md#what-each-step-does). Manual only: [Phase 5](emergency-recovery.md#phase-5--promote-and-run-live-smoke). To go back: [bring back the previous pair](rollout.md#bring-back-the-previous-pair).

## Preserving DEV

Production controls must not disturb the shared DEV environment:

- Keep automatic Git deployments for `develop` only, DEV environment variables and DEV aliases working as documented. Feature branches do not create Git deployments; `main` remains suppressed. See [Vercel Git deployments](../ci-cd.md#vercel-git-deployments). Disabling production domain auto-assignment is not a change to DEV branch tracking.
- Keep the gated DEV config-delivery workflow (`CONFIG_DEV_DELIVERY_ENABLED`) unchanged; it is a separate, config-only path and does not deploy the app.
- Keep DEV telemetry settings and credentials scoped to `develop` previews. Configure any PROD telemetry with production-specific credentials through the reviewed production config. See [runtime monitoring](../observability/runtime-monitoring.md).
- Any change to a competing DEV auto-publish route belongs only to a tested, owner-run cutover, never as a side effect of production configuration ([delivery](../delivery.md)).

## Release record

See the [production release record](release-record.md).

## API bundle

`apps/api/vercel.json` sets `framework: null` and runs `pnpm run build:vercel`. That command compiles the API, bundles it into one file with `apps/api/bundle.mjs` and writes `apps/api/.vercel/output` in the [Build Output API](https://vercel.com/docs/build-output-api) format. These two settings override the project's NestJS preset, which ignores a bundle. The function settings repeat what the preset writes, so the runtime, fetch instrumentation and source-map support stay the same. The source map sits next to the bundle inside the function and is never served.

`pnpm build:api` writes the same bundle to `apps/api/dist/bundle/main.mjs`, next to the unbundled `dist/main.js`. CI, the browser journeys and `pnpm perf:load` start the bundle, because the API test suites import the source and would miss a bundling error. Keep `splitting: false`: split chunks change the `reflect-metadata` load order and crash the API at startup.

To return to the unbundled build, remove `framework` and `buildCommand` from `apps/api/vercel.json`.

## Route handler cancellation (versioned config)

Neither `vercel.json` sets a function timeout or a cancellation option. `apps/web/src/app/dashboard/memberships/member-search/route.ts` forwards `request.signal` in application code, next to the 10 s upstream timeout. Local tests do not prove hosted cancellation: claim it only after the owner observes a superseded request on an authorized preview.

## References

- [Delivery and coordination](../delivery.md) · [CI and merge rules](../ci-cd.md) · [Database migrations](../database-migrations.md) · [Runtime monitoring](../observability/runtime-monitoring.md)
- [Vercel: promoting deployments](https://vercel.com/docs/deployments/promoting-a-deployment) · [Vercel CLI: staged production builds](https://vercel.com/docs/cli/deploying-from-cli#deploying-a-staged-production-build) · [Vercel for GitHub](https://vercel.com/docs/git/vercel-for-github) · [Deployment Checks](https://vercel.com/docs/deployment-checks)
