# Vercel production controls

Gymtrack has two separate Vercel projects — the **web** app and the **API** — and one PROD Supabase project. Start from the [production rollout runbook](rollout.md) for the end-to-end execution order; this guide owns the Vercel project controls, staging/promotion rules, and rollback limits.

The [automated release](rollout.md#automated-release) stages, promotes and checks both projects itself, and tags last. For it, use this guide for the project settings and rollback limits. The tagging, staging, smoke and promotion steps below belong to the [manual release](rollout.md#manual-release): never run them next to the automated one.

This is a procedure, not hosted evidence. Nothing here proves a live provider setting, a deployment identity or an accepted production journey. Release operators verify and record those facts in the GitHub Release description for each `prod-v*` tag. Provider changes, deployments, promotions and hosted acceptance are manual and owner-controlled by default. An agent may execute the full rollout end-to-end under [explicit authorization for the specific release](../../AGENTS.md#standing-authorization) and after satisfying the applicable release gates.

## Identify the targets before any action

- Verify the actual Vercel team and **both** projects (web and API) plus the PROD Supabase project from live target evidence and the [app environment registry](../environments.json). The app registry records the Supabase database target. Verify the hosted configuration and both deployment targets separately. Never infer a target from a project name, an environment label, an alias or a submitted ID. A client-supplied ID is a requested target, not entitlement.
- Pin the app revision (the merged `main` SHA and its `prod-v*` tag), the config repository SHA and the SQL state **together**. Record them in the issue/MR without credentials or secret values. Branch names, aliases and preview URLs rotate and are not release identity.
- Variable values live in the active GitHub config repository [`trackgym101/-gymsas-config`](https://github.com/trackgym101/-gymsas-config) (**Phase 5** may relocate this repo after owner authorization; until then treat it as the config source of truth), as SOPS ciphertext plus `variables.json`, edited with `config:edit prod web` and `config:edit prod api` under its own reviewed [workflow](https://github.com/trackgym101/-gymsas-config/blob/main/docs/WORKFLOW.md). Pin and record that config SHA. Config validation has no decryption identity and does not deploy the app; a config job is not proof of the running app or its values.
- Runtime database access uses the restricted `gymtrack_runtime` role. `MIGRATION_DATABASE_URL` belongs only to the authorized migration operator process from the approved secret channel; a service-role key or migration credential is never app runtime config. See [delivery](../delivery.md).

## Access and automatic publication

- Before merging, disable automatic production domain assignment on both projects and verify the Git deployment block and all other triggers. Merge and tag must leave deployment activity and both production domain targets unchanged. Use the CLI skip-domain flag for the manual builds as an additional safeguard.
- Inspect **both** projects for competing triggers: Git branch tracking, deploy hooks, CLI/CI scripts and the config repository delivery workflow. Do not add a deploy hook that builds an unspecified branch head — the released SHA must match the validated candidate and stale runs must not replace a newer release. If a competing trigger remains or a status association is ambiguous, stop the release handoff.
- Protect `prod-v*` tag creation to release operators. A tag names the candidate and carries no publish trigger. Tags must never be used to fire a deployment.
- Keep staged candidate URLs protected. Until promotion both production domains (`www.gymtrack.space` and `api.gymtrack.space`) stay on their prior deployment, and unauthenticated requests must be denied on staged candidate URLs. Official production custom domains are intentionally public and enforce application authentication (`401` on protected API routes, `307` redirect to `/login` on `/dashboard/*`).
- Vercel's documented GitHub Deployment Checks integration is not the GitHub Actions validation gate. Do not substitute a green Vercel status for the application evidence below.
- Independent review of the exact SHA is by a non-author reviewer, and the MR/CI evidence contract is defined in [Git/CI shipping](../ci-cd.md). Project-wide approval rules are an owner settings action; documentation does not enable them.

## Exact candidate and release gate

1. Merge to protected `main` only after the MR gate: current source SHA, non-author review of that SHA, and the complete unskipped GitHub Actions full validation gate for it on attempt 1. Keep **Pipelines must succeed** enabled and skipped pipelines disallowed. Missing, failed, skipped, canceled, stale or wrongly associated CI blocks the handoff; a Vercel-only green does not satisfy it.
2. After the merge, require successful protected-branch validation of the **resulting** `main` SHA. MR evidence covers the source revision, not the merge result. A failed or missing protected run stops the release handoff.
3. Tag that exact merged `main` SHA `prod-v*` and record the tag, SHA and operator. Do not tag a source SHA or an assumed merge result, and do not promote an unverified deployment.

## Stage both projects

- Stage **each** project from the validated tagged `main` SHA with Production settings and no domain assignment. The supported flows are the dashboard staged-production path with auto-assign disabled, or `vercel --prod --skip-domain` followed by `vercel promote` ([Vercel promotion](https://vercel.com/docs/deployments/promoting-a-deployment), [CLI staging](https://vercel.com/docs/cli/deploying-from-cli#deploying-a-staged-production-build)). Build web and API from the same SHA; never stage from an arbitrary branch head. Record both staged deployment IDs.
- While the staged pair is protected, verify the deployed identities (SHA, project and config SHA), staged URL protection, candidate web-to-API routing, and one synthetic gym workflow — create and reread one synthetic member using owned fixtures. Anonymous requests must not reach the staged candidate URLs directly. For a release that enables a production telemetry provider, verify its signal from the staged candidate using the [runtime monitoring runbook](../observability/runtime-monitoring.md).
- If SQL is pending, validate the ordered migrations on DEV and disposable PostgreSQL (`pnpm test:database`) first (and take a local `pg_dump` before destructive/high-risk SQL). Apply PROD SQL only under its authorized procedure and verify the live result before dependent smoke; never run destructive suites against PROD ([database migrations](../database-migrations.md), [delivery](../delivery.md)). A staged build is not proof that the schema or data supports it.

## Promote the approved pair

- Promote only the recorded, approved staged IDs, manually, after staged checks pass. Promotion is instant and does not rebuild: the staged deployment becomes **Current** and its production domains move to it. Environment values are those baked into the staged build, not values changed afterwards.
- Coordinate web and API separately. Check the provider job status and served deployment IDs before sending any further command. A promotion request can supersede a promotion already in progress. After recovery from Instant Rollback, recheck auto-assignment on both projects because promoting out of rollback can re-enable it. [Vercel rollback](https://vercel.com/docs/instant-rollback) Repeat public endpoint checks (`/` 200, `/health` 200, `/health/database` 200, `/v1/me/context` 401, `/dashboard/members` 307), owner sign-in, and the synthetic workflow on the real URLs and review web and API errors.
- Partial promotion: pause and reconcile the pair before any further promotion. Use Instant Rollback only for a deployment that previously served production traffic and only if the prior pair still works with current schema, data and credentials. A rollback does not undo SQL and does not rebuild environment values ([delivery](../delivery.md)). Record how access and writes were contained.
- Finish only after both official domains serve the approved pair and live public + authenticated smoke pass.

## Preserving DEV

Production controls must not disturb the shared DEV environment:

- Keep automatic Git deployments for `develop` only, DEV environment variables and DEV aliases working as documented. Feature branches do not create Git deployments; `main` remains suppressed. See [Vercel Git deployments](../ci-cd.md#vercel-git-deployments). Disabling production domain auto-assignment is not a change to DEV branch tracking.
- Keep the gated DEV config-delivery workflow (`CONFIG_DEV_DELIVERY_ENABLED`) unchanged; it is a separate, config-only path and does not deploy the app.
- Keep DEV telemetry settings and credentials scoped to `develop` previews. Configure any PROD telemetry with production-specific credentials through the reviewed production config. See [runtime monitoring](../observability/runtime-monitoring.md).
- Any change to a competing DEV auto-publish route belongs only to a tested, owner-run cutover, never as a side effect of production configuration ([delivery](../delivery.md)).

## Release record

Record the following in the **GitHub Release description** on the `prod-v*` tag (linked from the release PR; do not keep a parallel `.factory/` rollout ledger):

- Approved merged `main` SHA and `prod-v*` tag, release operator and review/owner sign-off.
- App/config/SQL tuple with config SHA and SQL versions/checksums/receipt summary; no credentials or secret values.
- CI workflow/config identity, job links and protected validation for the merged SHA.
- Both project identities with staged and promoted deployment IDs, and before/after domain targets.
- Staged protection checks, live public + authenticated smoke results, partial-failure or incident actions, and final decision.

## API bundle

`apps/api/vercel.json` sets `framework: null` and runs `pnpm run build:vercel`. That command compiles the API, bundles it into one file with `apps/api/bundle.mjs` and writes `apps/api/.vercel/output` in the [Build Output API](https://vercel.com/docs/build-output-api) format. These two settings override the project's NestJS preset, which ignores a bundle. The function settings repeat what the preset writes, so the runtime, fetch instrumentation and source-map support stay the same. The source map sits next to the bundle inside the function and is never served.

`pnpm build:api` writes the same bundle to `apps/api/dist/bundle/main.mjs`, next to the unbundled `dist/main.js`. CI, the browser journeys and `pnpm perf:load` start the bundle, because the API test suites import the source and would miss a bundling error. Keep `splitting: false`: split chunks change the `reflect-metadata` load order and crash the API at startup.

To return to the unbundled build, remove `framework` and `buildCommand` from `apps/api/vercel.json`.

## Route handler cancellation (versioned config)

The versioned Vercel configuration (`apps/web/vercel.json`, `apps/api/vercel.json`) contains region and Git deployment settings, plus the API build described in [API bundle](#api-bundle); it defines no route-cancellation, function-timeout, or request-abort option. Cancelling superseded member-search requests is therefore handled entirely in application code: `apps/web/src/app/dashboard/memberships/member-search/route.ts` forwards `request.signal` through `searchMembers` and the customer/server transport, where it is composed with the existing 10 s upstream timeout.

What remains for owner authorization and preview observation (not done by this MR):

- No provider setting is changed by this MR. Any future change to Vercel function duration or cancellation behavior must be made through the reviewed config/deployment process and recorded in this document and the release record.
- Hosted cancellation is not claimed from local tests. An owner must observe a superseded `/members` (member-search) request on an authorized preview deployment and record the evidence before claiming hosted cancellation.
- Preview observation must use the protected staged/preview URL and verified authenticated session; anonymous requests must not reach the candidate.

## References

- [Simple delivery / active routes](../delivery.md) · [Git/CI shipping](../ci-cd.md) · [Config environment guide](https://github.com/trackgym101/-gymsas-config/blob/main/docs/ENVIRONMENTS.md) · [Database migrations](../database-migrations.md) · [Preproduction monitoring](../observability/monitoring-preproduction.md) · [Supervised agent delivery](../delivery.md)
- [Vercel: promoting deployments](https://vercel.com/docs/deployments/promoting-a-deployment) · [Vercel CLI: staged production builds](https://vercel.com/docs/cli/deploying-from-cli#deploying-a-staged-production-build) · [Vercel for GitHub](https://vercel.com/docs/git/vercel-for-github) · [Deployment Checks](https://vercel.com/docs/deployment-checks)
