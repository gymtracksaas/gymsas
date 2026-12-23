# Pre-production monitoring

Web pre-production telemetry uses **PostHog** (explicit product interactions)
and **Sentry** (Next.js browser and server errors, plus opt-in browser tracing).
PostHog replay, autocapture, feature flags, surveys, and errors, as well as
Sentry replay, logs, metrics, sessions, breadcrumbs, and server tracing, remain
disabled.

API pre-production telemetry supports two mutually exclusive opt-in paths:
**NestJS Observe** (`OBSERVE_ENABLED=true`) and an opt-in **Grafana OTLP** path
(`GYMTRACK_TELEMETRY_MODE=grafana`, which disables itself while
`OBSERVE_ENABLED=true`). Neither changes database pooling, RLS, or
authentication. See [Grafana agent operations](grafana-agent.md) and
[Sentry agent operations](sentry-agent.md) for agent queries and workflows.

## Activation boundary

All telemetry integrations default to disabled.

- **Web (`apps/web`):** Allowed in local development, Vercel Preview
  deployments built from `develop`, and approved Vercel Production builds with
  `GYMTRACK_WEB_TELEMETRY_PRODUCTION=true` (see
  [runtime monitoring](runtime-monitoring.md)). Other preview branches and
  ordinary CI cannot enable delivery. Hosted builds require Vercel system
  environment variables and a full lowercase 40-character release SHA; runtime
  config validates the SHA, the exact PostHog EU host
  (`https://eu.i.posthog.com`), and the German Sentry ingest DSN pattern.
- **API (`apps/api`):** Checks CI first and blocks production, CI, and
  non-`develop` previews. Observe uses separate local and hosted credentials,
  10% trace sampling, excludes health paths, obfuscates query strings, and
  disables HTTP capture, outgoing tracing, runtime metrics, and log forwarding
  (hosted Observe labels a missing SHA `unknown-revision`). Grafana OTLP exports
  sanitized logs, metrics, traces, and named DB transaction spans.

Set the following on the **web project**, scoped to Preview / `develop`:

| Variable | Source / purpose |
| --- | --- |
| `GYMTRACK_WEB_TELEMETRY_PRODUCTION` | Private build switch set to `true` only in Production |
| `NEXT_PUBLIC_POSTHOG_ENABLED` | Set `true` only after the analytics checks below |
| `NEXT_PUBLIC_POSTHOG_KEY` | PostHog EU project token; public SDK credential |
| `NEXT_PUBLIC_POSTHOG_HOST` | `https://eu.i.posthog.com` |
| `NEXT_PUBLIC_SENTRY_ENABLED` | Set `true` only after the Sentry checks below |
| `NEXT_PUBLIC_SENTRY_DSN` | Sentry project client key, EU ingest DSN |
| `NEXT_PUBLIC_SENTRY_TRACING_ENABLED` | Browser tracing switch, default `false`; requires Sentry enabled in an approved environment |
| `NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE` | Optional override, a decimal in `(0, 1]` such as `0.05`; leave empty for the defaults below |
| `SENTRY_AUTH_TOKEN` | Private build credential with source-map upload permissions |
| `SENTRY_ORG`, `SENTRY_PROJECT` | Sentry organization and project slugs |

Do not add a permanent release SHA to Vercel. The build uses
`VERCEL_GIT_COMMIT_SHA` and labels allowed previews `preproduction`
automatically. `NEXT_PUBLIC_TELEMETRY_ALLOWED` is computed by the build, never
manually enabled. Browser variables are embedded at build time; flag changes
require a rebuild. Source-map uploads run only for an allowed Sentry-enabled
build with the private auth token, delete maps after upload, and require both a
valid SHA and the upload credential.

Locally, the web app reads these from [Infisical DEV `/web` or local env files](../../README.md#develop-locally).
Use a current full `git rev-parse HEAD` for `NEXT_PUBLIC_TELEMETRY_RELEASE` when
explicitly testing local telemetry. Keep the enable switches false otherwise.
Do not commit env values or expose `SENTRY_AUTH_TOKEN` through browser
variables. Replay is hard-disabled.

## Web analytics contract (PostHog)

The web app uses no PostHog SDK: after opt-in on an approved, successfully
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

## Web error contract (Sentry)

Sentry covers browser handlers, React error boundaries, and Next.js
request-error hooks. Default integrations are disabled; only explicit browser
error integrations are installed. Node/edge request failures use Next.js
instrumentation, not NestJS. The browser's final SDK filter drops
digest-bearing Next.js server error copies so only the server hook captures
them. Error boundaries initialize the SDK before capture, so a boundary that
fires before `instrumentation-client` finishes loading still reports.

Every runtime uses the SDK v11 `dataCollection` baseline: `userInfo`,
`cookies`, `httpHeaders`, `urlQueryParams`, `databaseQueryData`, `queues`, and
`stackFrameVariables` are `false`. `httpBodies` is `[]`, and
`frameContextLines` is `0`. `graphQL`, `genAI`, and `mcp` inputs and outputs are
`false`. `beforeSendLog`, `beforeSendMetric`, and `beforeBreadcrumb` drop
everything, and `tracePropagationTargets` is empty, so no `sentry-trace`,
`baggage`, or `traceparent` header leaves the browser. With `userInfo: false`,
span envelopes ask Sentry not to infer IP or user agent. Error-event IP storage
is a project setting: enable **Prevent Storing of IP Addresses** in the Sentry
project.

Outgoing events are reconstructed from exception type, safe source locations,
release/environment, trace and span IDs, source-map Debug IDs, and four
allowlisted tags. Exception messages become a generic placeholder. Requests,
users, cookies, headers, breadcrumbs, other tags, contexts, extras, frame
variables, and function names are excluded. Frames with a matching Debug ID use
`app:///sentry/<debug-id>.js`; frames without one keep only numeric positions.
Filename-based source-map fallback is unavailable. Handled business failures
are not exceptions, and there is no test-error route or UI control.

| Tag | Values |
| --- | --- |
| `error_class` | `hydration` (React `#418`/`#419`/`#422`/`#423`/`#425` or hydration text), `chunk_load`, `network` (exact fetch-failure messages), `render`, `runtime`, `unknown` |
| `route_template` | An App Router template such as `/dashboard/members/[memberId]`, else `unknown_route`, or `external_request` for cross-origin URLs |
| `error_boundary` | `global`, `root`, `dashboard`, `admin`, `unhandled` |
| `viewport_bucket` | Browser only: `mobile` (< 768 px) or `desktop` |

The normalizer's route table must equal the real `page.tsx`/`route.ts`
inventory. `sentry.test.mjs` fails when a route is added without updating it.
Query strings and fragments, including `/invite#token=…`, never leave the
browser.

### Browser tracing (opt-in)

Tracing runs only in the browser when Sentry is enabled, the environment is
approved, and `NEXT_PUBLIC_SENTRY_TRACING_ENABLED=true`. Default sample rates
are `0.2` for preproduction (`develop` previews), `0.1` for production, and `0`
for development. Development traces only with an explicit override; CI and
other previews never trace. An invalid override fails closed and disables
tracing. While tracing is off, `tracesSampleRate` and `tracesSampler` are
omitted entirely. Node/edge never trace: server init also clears an ambient
`SENTRY_TRACES_SAMPLE_RATE`, which the SDK would otherwise read.

The browser adds `browserTracingIntegration()` with long-task and
long-animation-frame spans disabled. `onRouterTransitionStart` names navigation
spans from route templates. `ignoreSpans` drops health and `__nextjs_` requests.
SDK v11 streams spans, and the streamed-span `beforeSendSpan` contract is
fail-closed:

- Pageload and navigation names must be known route templates; `http.client`
  spans become `<METHOD> <route_template>`; every other span is named by its op.
- Kept attributes are SDK op, origin, source, release, environment, segment and
  trace IDs; Web Vitals values (LCP, INP, CLS, FCP, FP, TTFB);
  navigation/resource/HTTP timings and sizes; status codes; protocol; and
  connection type. String values must be short tokens. `navigation.type` and
  `sentry.status.message` must be fixed SDK values, and `sentry.previous_trace`
  must be `<trace-id>-<span-id>-<0|1>`.
- Every other attribute, including `url.*`, `user*`, `user_agent.original`,
  `device.*`, `server.address`, LCP/CLS/INP element selectors, IDs, and
  component names, is dropped, as are span links.
- The SDK sends a span unmodified when `beforeSendSpan` throws, so the scrubber
  never throws. On unexpected input it returns only IDs, timestamps, status,
  and `unknown_span` with no attributes. An opaque or invalid app origin
  normalizes every URL to `unknown_route`.

Custom business spans, Replay, logs, metrics, sessions, and backend Sentry
tracing are out of scope. The free plan's quotas (5k errors and 5M spans per
month) are shared by DEV and PROD, so set usage alerts before raising sample
rates.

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
5. Set vendor usage alerts/limits before sustained traffic; code does not impose
   a billing cap.

Rollback: set the affected enable switch (`NEXT_PUBLIC_SENTRY_TRACING_ENABLED`,
`NEXT_PUBLIC_SENTRY_ENABLED`, or `NEXT_PUBLIC_POSTHOG_ENABLED`) false and
rebuild. Browser values are inlined at build time, so an env change without a
rebuild changes nothing. Do not rotate public SDK credentials as a substitute
for disabling the integration.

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
[Infisical DEV `/api`](../../README.md#develop-locally). With Infisical or the root
`.env.dev`, `pnpm dev:api` turns Observe off when the local pair is missing. Elsewhere, an explicit enablement with missing
credentials fails startup in an eligible environment.
Trace sampling stays at 10%. Production enablement requires a separately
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

## Focused local checks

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
