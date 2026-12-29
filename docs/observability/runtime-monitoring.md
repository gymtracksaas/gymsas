# DEV and PROD runtime monitoring

For owner-requested telemetry checks, open [DEV operations](https://mintkitchen2093.grafana.net/d/gymtrack-operations?var-environment=development) or [PROD operations](https://mintkitchen2093.grafana.net/d/gymtrack-operations?var-environment=production) for API traffic, errors, latency, database transactions and external checks.

This guide owns telemetry configuration, activation, privacy rules, dashboards, alerts and external checks. For access and queries use the [Grafana](grafana-agent.md), [Sentry](sentry-agent.md) or [Supabase](supabase-agent.md) guide.

| Signal | Source |
| --- | --- |
| API metrics, logs and traces | Grafana, `service_name="gymtrack-api"`, separated by `deployment_environment_name`. Throughput, p50/p95 and route rankings use one Loki event per completed request |
| Database and pooler | The Supabase Project dashboard, one feed per project. Use the [Supabase guide](supabase-agent.md) for `pg_stat_statements`, Advisors and logs. The API's `/health/database` checks that the API can use the database with its runtime role |
| Automatic member archive | [Operations runbook](../production/member-auto-archive.md) for its daily job, logs, platform notifications and external missed-run alert |
| External traffic | [Synthetic checks](#schedule-and-verify-external-checks) for the homepage, API health, database readiness, the signed-out redirect and API auth rejection, plus an optional browser sign-in |
| App usage | [PostHog](#web-analytics-contract-posthog), consented events only |
| Browser and web server errors | [Sentry](sentry-agent.md#web-error-contract-sentry), sanitized |

## Investigate slow or frequent calls

1. Select the environment and time range. Check API p50 for typical duration and p95 for slower requests. Compare periods with similar traffic before and after a change.
2. Use **Most called API routes** to find high-volume routes. **API time spent by route** sums elapsed request times and highlights where a speedup could affect the most traffic. The slowest routes panel ranks p95 once a route has at least five completed requests in the selected range.
3. Compare database p50/p95 by transaction operation and outcome. **Requests with repeated DB operations** counts requests that entered the same instrumented transaction type more than once. Review the sampled traces before optimizing because separate transactions of the same type can be intentional. The transaction metrics cover pool acquisition and application transaction time. Sampled transaction spans show time until the transaction callback starts and time from callback exit until commit or rollback settles. Named operation spans show identity binding and selected SQL operations without recording statement text, parameters, or identities. For pool capacity, review the project's Supabase evidence.
4. Open **Slow completed API requests** for the route, method, release and transaction counts of calls taking at least one second. When an entry has a trace ID, look it up in Tempo to see the timed database spans. Match trace and release when checking whether a fix helped.

5. Use the application panels `31`–`35` for traffic without health probes, exact `unmatched` routes or the synthetic auth probe. The generator excludes `/health`, `/health/database` and their `/v1` and trailing-slash variants, plus completions marked `probe: "auth-api"`, from every application selector, while panel `30` keeps all completions to count cold starts. **Application requests by caller** attributes signed web reads and allowlisted actions by `web.*` caller, **Trace coverage of application requests** shows the share with a sampled trace ID (`0%` when application requests exist but none are sampled, and `No application requests` when the denominator is empty), **Application requests by route** ranks application volume, **Application p95 latency by release** compares releases, and **Application throughput by status class** shows response classes over time. Caller attribution stays empty until `GYMTRACK_TRACE_SIGNING_KEY` is set on both web and API. Trace coverage reflects the serving release's sampling settings.

The Members journey measures a scheduled test account. Real-user page latency and duplicate calls within a real browser session require browser timing instrumentation. PostHog screen events and Sentry errors cover usage and failures today.

DEV latency is not PROD latency: the DEV database (`eu-west-1`) and the API run in different regions, so each statement pays more network time. Compare DEV with DEV.

### Compare hosting options

Hosted comparisons need DEV or isolated preview access and are owner-run. Vary one factor at a time, keep Vercel as the control, and record UTC windows, revision and sample counts. `node scripts/observability/hosting-cost-model.mjs <inputs.json>` compares monthly cost from measured `workload` values (`monthlyInvocations`, `cpuMsPerInvocation`, `memoryGb`, `wallMsPerInvocation`, `transferGbPerMonth`) and published `prices`. It rejects a missing measurement or price and never estimates one.

## Telemetry activation

Every integration is off by default. Manage hosted settings through the reviewed config repository and CLI workflow in [Vercel production controls](../production/vercel-controls.md#identify-the-targets-before-any-action). Keep credentials separate per environment and out of the repository.

| Integration | Local | `develop` preview | Production | CI and other previews |
| --- | --- | --- | --- | --- |
| Grafana OTLP (API) | Opt-in | Opt-in | Opt-in | Off |
| NestJS Observe (API) | Opt-in | Opt-in | Off, whatever the settings | Off |
| PostHog and Sentry (web) | Opt-in | Opt-in | Opt-in, with `GYMTRACK_WEB_TELEMETRY_PRODUCTION=true` | Off |

Grafana export and Observe exclude each other: `OBSERVE_ENABLED=true` turns Grafana export off. Neither changes database pooling, RLS or authentication.

### API

Set `GYMTRACK_TELEMETRY_MODE=grafana` and the pair for the environment:

| Environment | Endpoint and headers |
| --- | --- |
| Local | `GRAFANA_LOCAL_OTLP_ENDPOINT`, `GRAFANA_LOCAL_OTLP_HEADERS` |
| DEV (`develop` preview) | `GRAFANA_OTLP_ENDPOINT`, `GRAFANA_OTLP_HEADERS` |
| Production | `GRAFANA_PROD_OTLP_ENDPOINT`, `GRAFANA_PROD_OTLP_HEADERS` |

- Missing or invalid settings disable export. Production also needs the exact 40-character build SHA from `VERCEL_GIT_COMMIT_SHA`, or from `GYMTRACK_TELEMETRY_RELEASE` for a CLI build.
- Set a server-only `GYMTRACK_AUTH_PROBE_SECRET` of at least 32 characters in each environment and store the same value as the corresponding Synthetic Monitoring secret `gymtrack-<environment>-auth-probe`. Only a matching `GET /v1/me/context` 401 `missing_bearer` request carrying that secret in `x-gymtrack-auth-probe` is marked `probe: "auth-api"`. An unset, short or mismatched secret leaves missing-bearer failures in application traffic and alerts.
- Application requests are traced at 100% by default (`GYMTRACK_TELEMETRY_TRACE_SAMPLE_RATIO=1`); `GET /health` and `GET /health/database` probes are traced at 0% by default (`GYMTRACK_TELEMETRY_HEALTH_TRACE_SAMPLE_RATIO=0`). Both ratios accept `0`–`1` and decide deterministically from the trace ID. See the [API env template](../../apps/api/.env.example).
- **Free-plan trace budget and measurement (2026-12-29 read-only baseline).** The Grafana Cloud Free plan includes 50 GB of traces (`grafanacloud_org_traces_included_usage=50`). A read-only account metric reported `grafanacloud_org_traces_usage=0.0304`; the metric is org-wide, may include other services or workloads, and must be read with its confirmed unit and coverage period. A separate 23-hour completion-log query showed 112 DEV and 11 PROD application requests after excluding health probes, unmatched routes and the synthetic auth probe (116 DEV and 567 PROD completions before exclusions), and Tempo showed 767 `gymtrack-api` spans (712 DEV and 55 PROD). Those observations were not proven to cover the same interval, services or sampling ratio, and the average ingested bytes per span at full sampling is unknown, so they do not establish a span cap or capacity estimate. Measure before changing the sampling ratio: freeze one UTC window and deployed releases; record the trace-usage metric delta for the same scope (including any other account workloads) and the Tempo span count for the same window and scope; compute `bytes_per_span = ingested_trace_bytes / spans` and `projected_spans = 50 GB / bytes_per_span`; then compare `projected_spans` with expected application requests × spans per request × the chosen ratio. Keep the default ratios and monitor usage until that measurement is recorded.
- **Overhead and latency.** The sampling decision runs in-process from the trace ID. Export is asynchronous through `BatchSpanProcessor` (256-span queue, 64-span batches, 2-second scheduled delay), so no exporter round trip runs on the request path. A hosted 100% versus lower-ratio endpoint latency comparison has not been measured yet; panels `7` and `34` provide the before/after baseline.
- **Hosted verification and rollback.** After an approved rollout, send safe requests and confirm application completions carry `trace_id` while health completions do not, check panel `32` and Tempo spans, then compare panels `7`/`34` latency and trace usage across a sustained window. Hosted DEV/PROD sampling configuration and the Vercel environment names remain unverified as of 2026-12-29 because the available CLI token could not access the projects; do not record them as active until the owner verifies them. If usage approaches the allowance or export queueing appears, lower `GYMTRACK_TELEMETRY_TRACE_SAMPLE_RATIO` to `0.25` (or lower) through the reviewed configuration workflow and redeploy; no code rollback is needed. Keep the health ratio at `0` except during a short probe investigation.
- Requests trigger a background flush at most once every 15 seconds per instance. Server errors, aborted requests and late database work flush at once. A short-lived instance may still lose buffered telemetry.
- Database URLs with `sslmode=require` use `verify-full`. For `*.pooler.supabase.com`, the API uses the [Supabase Root 2021 CA](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt) bundled in `supabase-root.ts` and verifies the hostname. Refresh it before the provider rotates its CA. Other hosts use the runtime trust store.

### Web

Set these on the **web project**, scoped to Preview / `develop` or to Production:

| Variable | Source / purpose |
| --- | --- |
| `GYMTRACK_WEB_TELEMETRY_PRODUCTION` | Private build switch set to `true` only in Production |
| `NEXT_PUBLIC_POSTHOG_ENABLED` | Set `true` only after the [analytics checks](#owner-pre-production-acceptance) |
| `NEXT_PUBLIC_POSTHOG_KEY` | PostHog EU project token; public SDK credential |
| `NEXT_PUBLIC_POSTHOG_HOST` | `https://eu.i.posthog.com` |
| `NEXT_PUBLIC_SENTRY_ENABLED` | Set `true` only after the [Sentry checks](#owner-pre-production-acceptance) |
| `NEXT_PUBLIC_SENTRY_DSN` | Sentry project client key, EU ingest DSN |
| `NEXT_PUBLIC_SENTRY_TRACING_ENABLED` | Browser tracing switch, default `false`; requires Sentry enabled in an approved environment |
| `NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE` | Optional override, a decimal in `(0, 1]` such as `0.05`; leave empty for the [defaults](sentry-agent.md#browser-tracing-opt-in) |
| `SENTRY_AUTH_TOKEN` | Private build credential with source-map upload permissions |
| `SENTRY_ORG`, `SENTRY_PROJECT` | Sentry organization and project slugs |

Do not add a permanent release SHA to Vercel. The build uses
`VERCEL_GIT_COMMIT_SHA` and labels allowed previews `preproduction`
automatically. `NEXT_PUBLIC_TELEMETRY_ALLOWED` is computed by the build, never
manually enabled. Browser variables are embedded at build time; flag changes
require a rebuild. Hosted builds need Vercel system environment variables and a
full lowercase 40-character release SHA. A CLI build without the Vercel Git SHA
needs a per-deployment `NEXT_PUBLIC_TELEMETRY_RELEASE`. Runtime config validates the SHA, the exact PostHog
EU host and the German Sentry ingest DSN pattern. Source-map uploads run only for an allowed Sentry-enabled
build with the private auth token, delete maps after upload, and require both a
valid SHA and the upload credential.

Locally, the web app reads these from [Infisical DEV `/web` or local env files](../../README.md#develop-locally).
Use a current full `git rev-parse HEAD` for `NEXT_PUBLIC_TELEMETRY_RELEASE` when
explicitly testing local telemetry. Keep the enable switches false otherwise.
Do not commit env values or expose `SENTRY_AUTH_TOKEN` through browser
variables. Replay is hard-disabled.

## Web analytics contract (PostHog)

Replay, autocapture, feature flags, surveys and PostHog error capture stay
disabled. The web app uses no PostHog SDK: after opt-in on an approved, successfully
loaded screen, `apps/web/src/lib/telemetry/analytics.ts` posts each approved
event straight to the EU capture endpoint.
Allow and Disable controls remain available there. Consent is a browser/device
choice; Do Not Track and Global Privacy Control override it. No consent means
no analytics delivery. Blocked storage or a failed request cannot block a
business action; a failed event is dropped, not retried.

| Event | Approved fields / trigger |
| --- | --- |
| `screen_viewed` | `screen`: `dashboard`, `members_list`, `memberships_list`, `plans_list`, or `first_site` |
| `first_site_submit_attempted` | First-site form submission |
| `first_site_completion_observed` | Existing action returns completed, including recovered existing setup |
| `first_site_submit_failed` | `reason`: `invalid`, `denied`, `blocked`, or `uncertain` |

Every event is reconstructed with only its approved fields, schema version,
environment, release, public project token, a random in-memory distinct ID, and
flags disabling person profiles and geolocation. No raw URLs, query strings,
referrers, names, email, tenant IDs, member data, payments, or form values are
sent. A no-referrer policy protects outgoing monitoring requests.

PostHog receives the sender's IP address with every request, and the request
body cannot prevent that. Whether it is stored is a project setting: set **IP
data capture configuration** (Settings > Project > General) to discard client IP
data. The per-event geolocation flag only skips GeoIP enrichment.

Consent keys are the only analytics browser storage. IDs reset on verified
workspace/account changes, route/query selection changes, screen unmount, hiding
the page, and withdrawal. Each grant stores a fresh random consent revision;
queued consent transitions invalidate pending outcomes. Auth removal, account
replacement, storage clearing, and Supabase sign-in/sign-out broadcasts
invalidate the scope until a successful screen establishes it again (token
refreshes do not). Auth callbacks and logout handlers rotate a shared
browser-readable session revision cookie containing only a random invalidation
marker, checked before capture/dispatch.

Consequently v1 supports aggregate screen usage and within-screen setup
outcomes; it does **not** establish cross-screen funnels, persistent retention,
or unique owner counts. There is no batching, queue or beacon; withdrawal,
hiding the page and identity changes abort the in-flight request.

## Owner pre-production acceptance

### Web (PostHog and Sentry)

1. Keep both flags false for the first preview. Confirm navigation and
   first-site setup work without monitoring requests, consent UI, or SDK
   delivery.
2. Enable PostHog on a `develop` preview. With owned synthetic fixtures, inspect
   network traffic before opt-in, after Allow, after Disable, during
   account/org changes, and on direct detail/auth/invitation routes. Verify
   planted private values never appear in bodies, headers, storage, or the
   PostHog inspector, and confirm DNT/GPC blocks delivery.
3. Enable Sentry separately. In an isolated preview, trigger controlled browser
   and Next.js server failures with planted private fields. Confirm redaction,
   the four tags, symbolication to an original source line, and issue grouping
   for the exact deployed SHA.
4. Enable tracing separately on a `develop` preview: set
   `NEXT_PUBLIC_SENTRY_TRACING_ENABLED=true` and rebuild. Confirm pageload and
   navigation spans named by route template, Web Vitals values, sanitized
   attributes, and no trace headers on API requests.
5. After the first production deployment that enables analytics, confirm that an
   opted-in browser sends an allowlisted event to the production PostHog
   project, and that declining consent sends none.
6. Set vendor usage alerts/limits before sustained traffic; code does not impose
   a billing cap.

Rollback: set the affected enable switch (`NEXT_PUBLIC_SENTRY_TRACING_ENABLED`,
`NEXT_PUBLIC_SENTRY_ENABLED`, or `NEXT_PUBLIC_POSTHOG_ENABLED`) false and
rebuild. Browser values are inlined at build time, so an env change without a
rebuild changes nothing. Do not rotate public SDK credentials as a substitute
for disabling the integration.

### API (Grafana)

After an authorized [rollout](../production/rollout.md), send one safe request to
each API. Check that recent series appear under the correct environment and that
a completion log carries the approved release SHA. For Supabase, use the
[Grafana Cloud integration](https://supabase.com/docs/guides/observability/metrics/grafana-cloud)
with a project-scoped metrics credential, and confirm each environment by its
exact project feed.

### API Observe hosted trial evidence

Provision distinct local and hosted DEV Observe applications with separate
credentials. The SDK is opt-in:

| Runtime | Enablement and credentials |
| --- | --- |
| Hosted DEV | `VERCEL_ENV=preview`, `VERCEL_GIT_COMMIT_REF=develop`, `OBSERVE_ENABLED=true`, `OBSERVE_APP_KEY`, `OBSERVE_APP_SECRET` |
| Local API | `OBSERVE_ENABLED=true`, `OBSERVE_LOCAL_APP_KEY`, `OBSERVE_LOCAL_APP_SECRET` from a separate local Observe application |
| Production, other previews, CI | Disabled regardless of the switch or credentials |
| Disposable E2E | Disabled; the runner removes ambient credentials |

Hosted values use the encrypted configuration workflow; local values go in
[Infisical DEV `/api`](../../README.md#develop-locally). With any local DEV source, `pnpm dev:api` turns Observe off when the local pair is missing. Elsewhere, an explicit enablement with missing
credentials fails startup in an eligible environment.
Trace sampling stays at 10%. Observe excludes health paths, redacts query strings
and keeps HTTP capture, outgoing tracing, runtime metrics and log forwarding
disabled. A hosted build without a SHA reports `unknown-revision`. Production enablement requires a separately
approved change.
Disposable local E2E proves application behavior, not hosted telemetry delivery.
Freeze a deployed revision and UTC window and record:

| Evidence | Record |
| --- | --- |
| Target | Observe app, local/hosted origin, API host, deployed SHA, region, UTC start/end |
| Traffic | Route templates, synthetic scenario, request and status counts from Vercel (`200`, `401`, `403`, `400`/`404`) |
| Trace usefulness | Controller/service waterfall and matching release revision (note missing Postgres.js spans without changing the DB client) |
| Privacy | Inspect exported paths, headers, errors, stack traces, and attributes for tokens, emails, phones, and identifiers |
| Delivery | Compare Vercel counts with Observe aggregate counts and retained traces separately (10% retained traces are not total requests) |
| Latency & budget | Cold/warm server duration vs end-to-end, sample counts, and measured events before/after |
| Disablement | Observe off leaves API behavior/auth unchanged with zero SDK initialization and no further telemetry |

### Focused local checks

```sh
pnpm checks:changed --test apps/web/src/lib/telemetry/policy.test.mjs --test apps/web/src/lib/telemetry/sentry.test.mjs --test apps/web/src/lib/telemetry/analytics.test.mjs
node --test apps/web/test-support/telemetry-browser.mjs
node --test apps/web/test-support/telemetry-lifecycle-browser.mjs
TEST_TELEMETRY_ENVIRONMENT=production node --test apps/web/test-support/telemetry-browser.mjs
pnpm --filter web typecheck
```

The browser checks use real Chromium with the direct PostHog capture and the
installed Sentry SDK, and intercepted synthetic requests. The Sentry harness bundles the real
`instrumentation-client.ts` and parses every envelope for planted private
values, item types, tags, Debug IDs, spans, and Web Vitals across the toggle
matrix. They do not contact provider projects or prove hosted delivery,
symbolication, or grouping.

## API events

### Completed requests

Each finished response or observed connection close writes one `http.server.request.completed` record with the route template, method, response class, duration, release, database counters and a trace ID when sampled. No field carries SQL text, parameters, identities or tokens.

| `outcome` | Meaning |
| --- | --- |
| `success` | 2xx or 3xx. A partial dashboard is also `success`, with a non-zero section counter |
| `denied` | 4xx except 408 |
| `timeout` | 408, 504, or a 5xx after an observed database timeout |
| `aborted` | The connection closed before the response finished |
| `error` | Anything else |

| Field | Meaning |
| --- | --- |
| `probe` | `auth-api` on the completion for an unauthenticated `GET /v1/me/context` returning 401 `missing_bearer` when the request also presents the configured `x-gymtrack-auth-probe` secret. Application panels and alerts exclude it; unidentified missing-bearer failures, authenticated context calls and other failures remain application traffic |
| `instance_first_request`, `instance_startup_ms` | First request of an API process, and its start time (at most ten minutes). Count cold starts from these |
| `db_transactions`, `db_repeated_transactions` | Transaction attempts by response close, and repeated ones of the same type |
| `db_transactions_completed`, `db_transaction_failures` | Settled attempts by close, including failed or rolled back, and failed ones |
| `db_statements` | Application SQL statements, without transaction control and savepoints |
| `db_admission_ms` | Wait for bounded read admission |
| `db_acquire_ms` | Time until each transaction callback starts. It already includes admission, pool checkout and `BEGIN`, so never add the two. A failed attempt counts the time until it failed |
| `db_connect_ms`, `db_connections_opened` | TCP connects seen during checkout, without TLS and database authentication. Can miss sockets opened elsewhere |
| `db_pool_in_use_max`, `db_pool_waiting_max` | Application estimates of active transactions and of demand above the four slots, not driver statistics |
| `auth_jwt_ms` | JWT verification time |
| `auth_jwks_refreshes`, `auth_jwks_fetch_errors`, `auth_jwks_fetch_ms` | Successful key fetches, failed ones, and time to headers or failure |

**Read failures** are counted by phase, before the credential gate turns them into a `503`:

| Field | Meaning |
| --- | --- |
| `db_admission_rejections` | Never admitted: full queue, expiry or abort |
| `read_connect_timeouts` | Admitted, but checkout or connect did not finish in time |
| `read_lock_timeouts`, `read_statement_timeouts` | PostgreSQL lock or statement timeout |
| `read_budget_exhausted` | No useful budget left for the next statement |
| `read_deadline_exceeded`, `read_cancelled` | The 8-second deadline of a [bounded read](../api-notes.md#bounded-reads) fired, or the client closed first |
| `read_overshoot_ms` | Longest time a bounded read finished past its budget |

**Dashboard sections** returned as `null` while the request is live are counted by cause:

| Field | Meaning |
| --- | --- |
| `dashboard_section_timeouts` | PostgreSQL statement or lock timeout. A user-requested `57014` cancel is not a timeout |
| `dashboard_section_failures` | Any other section error |
| `dashboard_sections_skipped` | No request budget left before the next statement |
| `dashboard_sections_cancelled` | The request was cancelled, with no database error of its own |
| `dashboard_deadline_exceeded` | `1` when the 8-second request deadline fired. This separates a deadline from a client disconnect |
| `dashboard_section_recoveries` | Kept for older releases. Current code has no reader that increments it |

### Work after the response

`http.server.request.db_transaction.settled_after_close` records each transaction that settles after close while the process still runs. `db_post_close_settlement_ms` is the delay. `db_started_after_close` means the attempt began after the completion record. `db_timed_out` means a transaction of the request has failed with a database timeout so far.

It repeats the request's route, method, status class and outcome with cumulative counters: read the latest event and do not sum them. Keep these events out of request counts. A missing event leaves the final state unknown, and a platform timeout can stop the runtime before it exports anything.

### Log levels

| Level | Used for |
| --- | --- |
| `ERROR` | An unexpected 5xx (`http.server.error`). Its completion line follows separately |
| `WARN` | A completion line for a rejected sign-in (401 with an `auth_failure`, including an ended session), an unavailable sign-in check (503 with an `auth_failure`, except `read_cancelled`), outcome `timeout`, or a duration of at least one second. Also `mail.delivery.failed` |
| `INFO` | Every other line, including 403 refusals, missing routes, validation errors, a 5xx without one of the conditions above and a client that leaves within one second |

A request writes one completion line, whatever its level. Event names and fields do not depend on the level, so panels and alerts must keep filtering on them. The scheduled API authentication check sends no bearer token on purpose but presents its probe secret header: when the API has the matching `GYMTRACK_AUTH_PROBE_SECRET`, expect its `WARN` lines with `missing_bearer` and `probe: "auth-api"`; the completion stays in raw Loki logs for diagnosis but is excluded from application traffic and API alerts. Without a matching probe secret, the same missing-bearer completion stays application traffic.

An email that is not sent adds one `mail.delivery.failed` line with only the release and the outcome: `rejected`, `unknown` or `unavailable` (not configured). It never contains an address, a name, a password, message content or a provider answer. A sent email adds no line. A failed password-recovery email also keeps its own `ERROR` event with its failure code. Every email goes through `ResendCredentialMailService`, so a new account email follows the same rule.

### Web server timings

These events measure the Next.js server, not browser rendering. Their intervals overlap, so do not add them.

| Event | Measures |
| --- | --- |
| `gymtrack.web.api.headers` | Time from dispatch to API response headers |
| `gymtrack.web.api.body`, `gymtrack.web.api.stream` | Time from dispatch until the JSON is read or the dashboard stream ends. Subtract the headers time to isolate reading |
| `gymtrack.web.render` | Dashboard page component time, including awaited data. Child widgets can continue after it |
| `gymtrack.web.response` | Node request start to response finish |
| `gymtrack.web.dashboard.section` | Time until a granted section (`upcoming`, `expired`, `summary`) was available. `outcome`: `ok`, `degraded` (API sent `null`), `invalid` (rejected by the web validator) or `missing` (failed, interrupted or ended without it). Refused overviews and sections the role cannot see report nothing |
| `gymtrack.web.auth.jwks` | One Supabase signing-key read: issuer, `shared` (joined a fetch already in progress), outcome, time and process ID |

They carry no token, subject, email, tenant, member or amount data. Match the opaque `x-gymtrack-web-id` response header to `requestId`.

The web joins simultaneous reads of the same key set into one request and caches nothing beyond it, so freshness, expiry and signature checks stay with Supabase Auth. The API verifier is separate and still enforces issuer, audience and role.

**Optional web-to-API correlation:** set the same random `GYMTRACK_TRACE_SIGNING_KEY` (at least 32 random bytes as hex) on the web and API servers of one environment. Use different keys for DEV and PROD, and never expose one to the browser. The API accepts a signature for 60 seconds. A missing, invalid or expired one gives an independent trace. The trace and caller are diagnostic only. Authenticated web reads map to `web.<resource>` and non-GET requests map by method and path to allowlisted action callers such as `web.members.register`, `web.deadlines.renew`, `web.payments.collect` and `web.staff.create`. The web signs these names in `apps/web/src/lib/api/server-api.ts` and the API accepts them through the allowlist in `apps/api/src/telemetry/telemetry.request.ts`; add both sides together for a new read or action path. Unmapped mutations stay under `web.action`.

## Update the dashboard and alert rules

Fetch the current dashboard to preserve its resource version and any unrelated edits. Generate and review the local manifests before applying an authorized update.

```bash
output="$(mktemp -d)"
gcx --context gymtrack dashboards get gymtrack-operations --api-version dashboard.grafana.app/v1 -o json > "$output/current.json"
node scripts/observability/grafana-operations.mjs "$output/current.json" "$output"
gcx --context gymtrack resources validate dashboards -p "$output/dashboard.json"
gcx --context gymtrack dashboards update gymtrack-operations --api-version dashboard.grafana.app/v1 -f "$output/dashboard.json"
```

Deploy the API completion event before switching its alert rules. After a safe `/health` request to the candidate deployment, set `RELEASE_SHA` to the approved full SHA and confirm the event arrived in the matching environment. Event ingestion volume grows with API traffic.

```bash
deployment_environment=development # Use production for PROD.
gcx --context gymtrack logs query -d grafanacloud-logs --since 10m --limit 5 \
  "{service_name=\"gymtrack-api\",deployment_environment_name=\"$deployment_environment\"} |= \"http.server.request.completed\" | json | event=\"http.server.request.completed\" | release=\"$RELEASE_SHA\" | route=\"/health\""
```

Keep the existing rules, including their response filters, until the matching environment reports completion events from the approved deployment. Review the queries in both matching manifests, then apply each file with `gcx --context gymtrack resources push alertrules -p <file>`. Read back the dashboard and confirm `health=ok` after the rules evaluate. DEV rules use the existing `gymtrack-dev-email` contact point.

Generated PROD rules intentionally omit `notificationSettings`, but that omission alone does not prove silent routing: Grafana routes an alert with no explicit receiver through the default notification policy. Verify effective routing read-only before trusting it and after any rule or notification-policy change:

```bash
gcx --context gymtrack alert routing-trees get user-defined -o json
gcx --context gymtrack alert rules list -o json
```

On 2026-12-29 the read-only read-back showed the default `user-defined` routing tree has `spec.defaults.receiver: "empty"` and `spec.routes: []`, the PROD rules have no `notificationSettings`, and the contact-point list contains no `gymtrack-prod-email`. That makes the effective PROD receiver the built-in empty receiver, not an active destination. Do not create or change a notification destination, assign a PROD receiver, or send a test notification without explicit owner approval naming the recipient. The unauthorized `gymtrack-prod-email` contact point and its five PROD receiver assignments were removed on 2026-12-29. If the default policy later gains an active receiver or non-empty routes, omitted PROD rules will route there. When an owner approves a PROD recipient, configure that recipient in Grafana, keep its address out of the repository, and apply the receiver assignment in a reviewed change. This Grafana plan sends alert email only to members of the Grafana organization, so an approved recipient must be a member first.

As of 2026-12-29, the generated dashboard and updated Loki alert expressions from PR #928 had not been applied to hosted Grafana; live rules still used the earlier Prometheus expressions. Applying them is a hosted write that needs owner authorization. Local generator tests and read-only notification-policy checks do not demonstrate that hosted dashboard or rule changes are active.

### Alert rules

The generator writes one rule per environment for each row. Every condition must hold for five minutes.

| Rule `gymtrack-<env>-…` | Fires when |
| --- | --- |
| `api-5xx` | 5xx above 5% of completed application requests in 10 minutes, with at least 20 requests; health probes, `unmatched` routes and the synthetic auth probe are excluded |
| `api-5xx-low-volume` | At least one completed application request returned 5xx in 10 minutes for 5 minutes, only when fewer than 20 completed application requests are in the 10-minute window; health probes, `unmatched` routes and the synthetic auth probe are excluded. The `api-5xx` percentage rule covers traffic at or above 20 requests |
| `api-latency` | Application p95 above one second in 10 minutes, with at least 20 requests; health probes, `unmatched` routes and the synthetic auth probe are excluded |
| `api-latency-low-volume` | Application p95 above one second over 10 minutes for 5 minutes, only when fewer than 20 completed application requests are in the 10-minute window; a single slow request is enough to set the p95; health probes, `unmatched` routes and the synthetic auth probe are excluded. The `api-latency` rule covers traffic at or above 20 requests |
| `auth-dependency-outage` | More than 2 [dependency failures](#diagnose-api-authentication-failures) in 10 minutes among application requests. One burst of three is enough; health probes, `unmatched` routes and the synthetic auth probe are excluded |
| `auth-rejection-spike` | Authentication or authorization rejections (including `missing_bearer`, `malformed_bearer`, `invalid_token`, `expired_token` and authorization denials) above 25% of application requests in 10 minutes, with at least 20 requests. Health probes, `unmatched` routes and the synthetic auth probe are excluded, so the probe does not trigger it |
| `db-swap-pressure` | Swap-in above 200 pages/s or major page faults above 500/s. The value is the ratio to the exceeded limit |
| `synthetic` | At least two probes of a check failed every run in 15 minutes, no reporting probe passed, or a check stopped reporting for 20 minutes |
| `members` | No browser check passed in 25 minutes, or it stopped reporting for 30 minutes |

- **No data is `Ok` and a query error is `Error`,** so lost telemetry never fires an API rule. Only the [synthetic checks](#schedule-and-verify-external-checks) catch an API that stops answering, once they are scheduled.
- **A wrong selector never fires.** Supabase host metrics carry `supabase_project_ref`, not `deployment_environment_name`. Verify the labels for both projects and run the generated expression in Grafana before you apply `db-swap-pressure`.
- **Host pressure and cold starts:** panel `29` shows database memory, swap, swap-in and connections. Panel `30` counts cold starts and shows startup time; it stays empty for releases without those fields.
- **Low traffic still has failure alerts without overlapping high traffic.** The percentage and latency rules require at least 20 application requests in 10 minutes; the companion `api-5xx-low-volume` and `api-latency-low-volume` rules apply only when fewer than 20 completed application requests are in the window, so a single customer-facing failure or slow request can alert at low traffic without duplicating the high-traffic rules.
- **Recheck thresholds as traffic grows.** The auth and host limits were last checked against the 7 days ending 2026-12-21, when traffic was low.

## Schedule and verify external checks

The repository defines the checks. Run `sm checks list` below to see which are really scheduled; never assume it from the manifests.

Put `GRAFANA_PROVIDER_SYNTH_SM_URL` and `GRAFANA_PROVIDER_SYNTH_SM_TOKEN` in an ignored, private `.env.grafana-sm` file. The token comes from the [Synthetic Monitoring API](https://grafana.com/docs/grafana-cloud/observe-and-act/testing/synthetic-monitoring/api-reference/). Load only this env file for Synthetic Monitoring commands.

```bash
sm() {
  node --env-file=.env.grafana-sm --input-type=module -e '
    import { spawnSync } from "node:child_process";
    const result = spawnSync("gcx", ["--context", "gymtrack", "sm", ...process.argv.slice(1)], { stdio: "inherit" });
    process.exitCode = result.status ?? 1;
  ' -- "$@"
}
sm probes list
sm checks list
```

Create the scoped secret references in [Synthetic Monitoring's secret store](https://grafana.com/docs/grafana-cloud/observe-and-act/testing/synthetic-monitoring/create-checks/manage-secrets/). DEV requires `gymtrack-development-web-bypass` and `gymtrack-development-api-bypass` from the corresponding Vercel projects. Those checks send the bypass in a header to the matching host. Each environment also needs `gymtrack-<environment>-auth-probe`, matching that API deployment's `GYMTRACK_AUTH_PROBE_SECRET`; the `auth-api` check runs scripted to read it and sends `x-gymtrack-auth-probe`. For browser checks, use a dedicated test account with only the permissions needed to open Members in a single synthetic organization. Store its sign-in values as `gymtrack-<environment>-members-email` and `gymtrack-<environment>-members-password`, with a different account for each environment.

```bash
node scripts/observability/grafana-probes.mjs manifests "$output/checks" "$HTTP_PROBES" "${BROWSER_PROBE:-}"
check="$output/checks/gymtrack-production-web.json"
sm checks create -f "$check" --dry-run
sm checks test -f "$check"
sm checks create -f "$check"
```

Set `HTTP_PROBES` to two distinct probe names separated by commas. Omit the optional `BROWSER_PROBE` until a browser-capable probe and credentials are available. Review the [billable check executions](https://grafana.com/docs/grafana-cloud/platform/pricing-and-usage/synthetic-monitoring/) before scheduling. The defaults are five minutes for endpoint checks and ten minutes for browser checks. Match existing jobs before creating a new check. If a job already exists, use its resource name with `sm checks update`.

Before scheduling, test a passing scripted check and a temporary copy with an intentionally wrong response expectation. Verify failure in the test result. After scheduling, read back `probe_success` and confirm each job reports healthy from its configured probes. Verify the provider records `probe_success=0` for a failing scripted run before relying on its alerts. Apply only the matching alert manifests from `"$output/synthetic-rules"` after every job referenced by that rule is emitting data.

For a one-time CLI smoke, run `node scripts/observability/grafana-probes.mjs smoke production`. For DEV, run `node --env-file=.env.grafana-dev scripts/observability/grafana-probes.mjs smoke development` with `GYMTRACK_DEV_WEB_BYPASS` and `GYMTRACK_DEV_API_BYPASS` in that private file.

## Diagnose API authentication failures

Filter Loki by service and environment, then use the completion event for release and sampled trace correlation. Example for DEV (counts over ten minutes)

```logql
sum by (auth_failure, status, route, release) (count_over_time({service_name="gymtrack-api",deployment_environment_name="development"} |= "http.server.request.completed" | json | event="http.server.request.completed" | auth_failure!="" | __error__="" [10m]))
```

The OTLP counter `gymtrack.auth.failure.count` counts the same finished responses. Do not add the two totals. The environment and revision are resource attributes. These signals exclude direct Supabase sign-in attempts, and missing data does not establish healthy authentication.

| Category | Status | Meaning |
| --- | --- | --- |
| `missing_bearer`, `malformed_bearer` | 401 | No usable authorization header. The scheduled auth probe sends no bearer token on purpose and its `GET /v1/me/context` 401 completion carries `probe: "auth-api"` only when the request presents the configured `x-gymtrack-auth-probe` secret; application panels and alerts exclude that completion, while unidentified missing-bearer failures stay visible |
| `invalid_token` | 401 | Rejected JWT, including an unknown key |
| `expired_token` | 401 | Verified expiration |
| `jwks_unavailable` | 503 | Signing keys could not be fetched or read |
| `verification_unavailable` | 503 | Verifier configuration or unclassified failure |
| `read_timeout` | 503 | The credential and session gate hit a statement, lock, connection or acquisition timeout |
| `read_deadline_exceeded` | 503 | The request's read budget expired in the gate |
| `credential_gate_unavailable` | 503 | Any other gate failure |
| `read_cancelled` | 503 | The client left during the gate read. Not an outage |

The 503 categories except `read_cancelled` are the dependency failures. They return 503 so that an outage does not sign users out. The response code is `AUTH_SERVICE_UNAVAILABLE` for the two verifier failures, which customer-domain routes report as `SERVICE_UNAVAILABLE`.

**When an alert fires:** use panel `26` to separate a provider or database outage from client rejections. Then use panel `27`, or the query above, to find the route and release. Panel `25` shows the categories over time and panel `28` lists recent events with a sampled trace ID. Older releases report gate timeouts as `credential_gate_unavailable`.

### Authorization denials

Use the same query and counter above. Filter by `auth_failure` before calculating authentication rates because the counter now also covers authorization. Each finished request contributes at most one category.

| Category | Status | Decision |
| --- | --- | --- |
| `credential_gate_denied` | 401 or 403 | An [ended session](../agents/architecture.md#session-expiry) (`401` `SESSION_INVALIDATED`: logged out, revoked, idle or past the 8-hour limit) or a credential restriction, at the JWT guard, the customer exception filter or the in-transaction checks on context, customer and Platform Admin routes |
| `organization_denied` | 403 | No matching live staff membership in customer scope |
| `permission_denied` | 403 | Role or action rejected by the shared customer permission checks |
| `site_denied` | 403 | Explicit site outside the assigned scope |
| `platform_admin_denied` | 403 | Platform admin eligibility check returned false |

Keep the 503 categories (`jwks_unavailable`, `verification_unavailable`, `credential_gate_unavailable`, `read_timeout`, `read_deadline_exceeded`) and `read_cancelled` separate from these refusals. Compare by route and release. Idle and 8-hour session limits produce ordinary `credential_gate_denied` responses, so some are expected. A denial alone does not identify a regression. Optional field suppression, filtered rows, unrelated 403/503 responses and lifecycle conflicts are outside this breakdown. No identity or scope IDs are exported.

For hosted DEV acceptance, record the deployed SHA and UTC interval. With approved fixtures compare an allowed request, an unassigned site and a denied action. Verify the category and status once per rejected response. Check a controlled gate failure in an isolated environment or use existing DEV failure evidence without interrupting the shared database.
