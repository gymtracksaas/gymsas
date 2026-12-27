# Sentry guide

Use Sentry to inspect Next.js browser and server errors, release grouping, stack traces (Debug IDs / symbolicated frames), and opt-in browser tracing spans (Web Vitals and route-template timings). Correlate Sentry events with application code, Git SHAs, and [Grafana API telemetry](grafana-agent.md).

Activation and environment variables are in [runtime monitoring](runtime-monitoring.md#telemetry-activation).

## Access Sentry (priority fallback order)

Use live diagnostics only when the owner requests them. Follow [local verification](../../AGENTS.md#local-verification) for code work. Permission to inspect telemetry does not include running the app or benchmarks.

Use the first available path in this order:

1. **Sentry MCP (`sentry` MCP server — preferred when available):**
   If the session exposes `sentry` MCP tools (`find_projects`, `search_issues`, `get_issue_details`, `get_event_stacktrace`, `search_traces`, `find_releases`, etc.), use them directly against organization `gymtrack-y2`.
2. **Local Sentry MCP / CLI (`sentry-mcp`):**
   If `sentry-mcp` is installed and authenticated on the host (`sentry-mcp auth status`), it shares credentials from `~/.config/sentry/cli.db` for organization `gymtrack-y2`.
3. **`SENTRY_API_TOKEN` API fallback (machines without MCP or CLI):**
   When MCP and CLI are unavailable, query the EU Sentry REST API (`https://de.sentry.io/api/0`) with `SENTRY_API_TOKEN`. [`pnpm env:run`](../../README.md#use-a-key-the-apps-do-not-load) takes it from the shell, Infisical DEV or root `.env.dev`. Only for authorized PROD checks, use `node --env-file=.env.prod` in a clean shell, so credentials stay in memory and are never sourced or printed.
   - **Important:** Do **not** use `SENTRY_AUTH_TOKEN` for queries. `SENTRY_AUTH_TOKEN` is a build-only Organization Auth Token (`sntrys_...`, scope `org:ci`) for source-map uploads and returns `403` on issues, events, and traces.
   - Use **`SENTRY_API_TOKEN`** (a User Auth Token `sntryu_...` with `org:read`, `project:read`, `team:read`, `event:read`, plus write scopes only if explicitly authorized for triage).
4. **Graceful fallback when no Sentry access exists:**
   A teammate or fresh checkout may have neither MCP, CLI, nor `SENTRY_API_TOKEN`. If all paths above are unavailable or return auth errors, **do not fail the whole task or invent telemetry**:
   - Report clearly that live Sentry access is unavailable from this environment (mark only the Sentry verification part as `BLOCKED`).
   - Continue tracing the code and reviewing queries or tests. Report unavailable measurements. Do not start a local runtime as a fallback.

## Organization, region, and environments

| Setting | Value |
| --- | --- |
| Organization slug (`SENTRY_ORG`) | `gymtrack-y2` |
| API base URL (EU region) | `https://de.sentry.io/api/0` |
| Web URL | `https://gymtrack-y2.sentry.io` |
| Current project slug | `gymtrack` (discover all projects first via `find_projects` / `/organizations/gymtrack-y2/projects/` so any separate PROD project is picked up automatically) |
| Environments | `development`, `preproduction` (`develop` previews), `production` |

Always confirm the project list and filter queries by `environment` and `release` (40-character Git SHA) when separating DEV (`preproduction`) from PROD (`production`).

## Web error contract (Sentry)

This is what Gymtrack sends. When you read an event, expect the message
`Application error (details withheld)`: diagnose from the exception type, stack
frames, release SHA and tags. Replay, logs, metrics, sessions, breadcrumbs and
server tracing stay disabled.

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
| `route_template` | An App Router template such as `/dashboard/members/[memberId]`, else `unknown_route` (also for a malformed encoding), or `external_request` for cross-origin URLs |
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

## Common queries

### Via Sentry MCP (preferred)

- List projects (DEV + PROD): `find_projects` with `organizationSlug: "gymtrack-y2"`
- Search unresolved issues: `search_issues` with `organizationSlug: "gymtrack-y2"`, `query: "is:unresolved"` (add `environment:preproduction` or `environment:production` as needed)
- Inspect an issue & stacktrace: `get_issue_details` and `get_event_stacktrace`
- Inspect browser traces & Web Vitals: `search_traces` / `get_trace_details`
- Check releases: `find_releases` / `get_release_details`

### Via the REST fallback (no MCP/CLI)

Never source an env file into a shell or print `SENTRY_API_TOKEN`. Run bounded read-only queries via Node:

```bash
pnpm env:run SENTRY_API_TOKEN node --input-type=module -e '
const token = process.env.SENTRY_API_TOKEN;
if (!token) { console.error("SENTRY_API_TOKEN missing"); process.exit(2); }
const org = process.env.SENTRY_ORG || "gymtrack-y2";
const base = "https://de.sentry.io/api/0";
const headers = { Authorization: `Bearer ${token}` };

const projects = await fetch(`${base}/organizations/${org}/projects/`, { headers }).then(r => r.json());
const issues = await fetch(`${base}/organizations/${org}/issues/?query=is:unresolved&limit=10`, { headers }).then(r => r.json());
console.log("projects:", projects.map(p => p.slug));
console.log("issues:", issues.map(i => ({ id: i.shortId, title: i.title, count: i.count, lastSeen: i.lastSeen, project: i.project?.slug })));
'
```

For issue details, latest event stacktrace, or releases, query:

- `GET /organizations/gymtrack-y2/issues/<issueId>/`
- `GET /organizations/gymtrack-y2/issues/<issueId>/events/latest/`
- `GET /organizations/gymtrack-y2/releases/?per_page=10`
- `GET /organizations/gymtrack-y2/events/?dataset=spans&field=span.op&field=span.description&field=span.duration&field=timestamp&statsPeriod=14d&per_page=20`

## Permissions and evidence

Read-only queries (`find_*`, `get_*`, `search_*`, and `GET` REST calls) may run autonomously. Mutating actions (`update_issue`, alert rules, monitors, projects, DSNs, or deleting resources) require explicit task authorization. Never copy secrets, tokens, or raw sensitive values into issues, pull requests, or docs.
