# Gymtrack API

NestJS ESM API for authenticated organization/site operations and customer-business data. Read [API rules](AGENTS.md), [domain context](../../CONTEXT.md) and [database security](../../docs/agents/database-security.md).

From the repository root, run `pnpm install --frozen-lockfile`, populate `apps/api/.env` using approved shared DEV runtime values and `apps/api/.env.example` variable names, then `pnpm dev:api`. The API defaults to `http://localhost:3001`. `SUPABASE_URL` selects the issuer/JWKS for jose JWT verification; `SUPABASE_PUBLISHABLE_KEY` is used by the account/invitation Auth lookup and is not a JWT signature key. `DATABASE_URL` is a server-only restricted `gymtrack_runtime` connection to hosted DEV. Migration credentials, SOPS age identity and deployment token do not belong in this runtime file. Set `CORS_ALLOWED_ORIGINS=http://localhost:3000`. [Local workflow](../../docs/database-migrations.md#local-application-development) explains Auth callback and web setup.

Use [focused local checks](../../docs/agents/testing-debugging.md#focused-checks), relevant lint/types and changed HTTP success/denial cases before handoff. `pnpm check:api` remains the complete lint/type/unit/HTTP/build pipeline used by CI, not a default local prerequisite; `pnpm test:database` exercises separate isolated PostgreSQL/RLS acceptance. `GET /health` checks liveness, while `GET /health/database` verifies database readiness and security prerequisites. A good liveness response does not prove database access. For `401`, inspect issuer/audience/signature and session; for `403`, inspect current membership/site assignment; for missing rows, verify runtime role and transaction-local identity without logging tokens or secrets. See [debugging](../../docs/agents/testing-debugging.md).

The API's `src/auth` verifies identity; `src/me` resolves live access context; `src/platform-admin` guards platform capability; `src/admin-provisioning` and `src/admin-lifecycle` implement the current Admin Lite operations; `src/owner-invitations` handles invitation flows; `src/database` owns the restricted connection, schema mappings and transaction helpers. `src/customer-domain` holds the shared customer scope, validation and persistence contracts plus the error model; `src/members` and `src/membership-plans` implement the Member and Membership Plan operations, and `src/memberships` implements Membership operations under the shared [customer-domain contract](../../docs/customer-domain-api-contract.yaml). Controllers and services in those modules are the current contracts; inspect code/tests before adding endpoints or assuming all Admin journeys are complete.

The current context endpoint is `GET /v1/me/context`. New app routes intend to omit `/v1`; update consumers and tests before changing the existing route. Schema changes go through [versioned SQL](../../docs/database-migrations.md).


## Observe DEV trial

The existing SDK is opt-in. See [the trial checklist](../../docs/observe-dev-trial.md) for hosted acceptance and current limitations.

| Runtime | Enablement and credentials |
| --- | --- |
| Hosted DEV | `VERCEL_ENV=preview`, `VERCEL_GIT_COMMIT_REF=develop`, `OBSERVE_ENABLED=true`, `OBSERVE_APP_KEY`, `OBSERVE_APP_SECRET` |
| Local API | `OBSERVE_ENABLED=true`, `OBSERVE_LOCAL_APP_KEY`, `OBSERVE_LOCAL_APP_SECRET` from a **separate local Observe application** |
| Production, other previews, CI | Disabled regardless of the switch or credentials |
| Disposable E2E | Disabled; the runner removes ambient credentials |

Use the encrypted configuration workflow for hosted values and ignored `apps/api/.env` for local values. Quote values containing shell metacharacters according to the env-file format; do not source the file into a shell. Generic hosted credentials never enable local monitoring. Local releases are labelled `local-dev`; hosted releases use `VERCEL_GIT_COMMIT_SHA`, or `unknown-revision` when unavailable. Ensure Vercel exposes system environment variables to the function. See [Vercel system variables](https://vercel.com/docs/environment-variables/system-environment-variables).

An explicit enablement with missing credentials fails startup in an eligible environment. Excluded environments return disabled before validating the switch. Keep source context, request capture, forwarded logs, outbound tracing and runtime metrics disabled, and trace sampling at 10%. Separate application provisioning and hosted trial evidence remain owner tasks under GYM-49. Production enablement requires the separately approved GYM-50 change.

## OBS-101 OpenTelemetry spike

Grafana OpenTelemetry is opt-in and defaults to off. `GYMTRACK_TELEMETRY_MODE=grafana` requires the matching `GRAFANA_OTLP_*` pair on a `develop` preview, `GRAFANA_PROD_OTLP_*` in Production, or `GRAFANA_LOCAL_OTLP_*` in local development. Missing or invalid settings disable export. Production also requires a full Git SHA from `VERCEL_GIT_COMMIT_SHA` or the per-deployment `GYMTRACK_TELEMETRY_RELEASE`. Export is disabled in CI, in other preview branches, and when `OBSERVE_ENABLED=true`. See [runtime monitoring](../../docs/observability/runtime-monitoring.md) for configuration and verification.

The exporter records bounded request and database metrics, sanitized 5xx events, and sampled spans. When enabled, it emits one `http.server.request.completed` event per completed response with the route template, status class, duration in seconds, and release. Grafana uses those events for API alerting across short-lived instances. Vercel flushes the exporter after requests with `waitUntil(flushTelemetry())`. The [OBS-101 spike report](../../docs/observability/obs-101-spike.md) contains historical DEV evidence.
