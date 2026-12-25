# Gymtrack — Sentry Agent Operations Guide

Use Sentry to inspect Next.js browser and server errors, release grouping, stack traces (Debug IDs / symbolicated frames), and opt-in browser tracing spans (Web Vitals and route-template timings). Correlate Sentry events with application code, Git SHAs, and [Grafana API telemetry](grafana-agent.md).

See [pre-production monitoring](monitoring-preproduction.md#web-error-contract-sentry) for Gymtrack's privacy/redaction contract, allowed tags, and browser tracing rules.

## 1. Access Sentry (priority fallback order)

Check live Sentry data only when a task requests Sentry or investigates hosted DEV/PROD web errors, regressions, or browser performance. Routine local code changes never require Sentry.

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
   - Continue all independent work (code tracing, local reproduction, tests, fixes, or alternative diagnosis).

## 2. Organization, region, and environments

| Setting | Value |
| --- | --- |
| Organization slug (`SENTRY_ORG`) | `gymtrack-y2` |
| API base URL (EU region) | `https://de.sentry.io/api/0` |
| Web URL | `https://gymtrack-y2.sentry.io` |
| Current project slug | `gymtrack` (discover all projects first via `find_projects` / `/organizations/gymtrack-y2/projects/` so any separate PROD project is picked up automatically) |
| Environments | `development`, `preproduction` (`develop` previews), `production` |

Always confirm the project list and filter queries by `environment` and `release` (40-character Git SHA) when separating DEV (`preproduction`) from PROD (`production`).

## 3. Gymtrack sanitized event contract

Keep Gymtrack's privacy rules in mind when reading Sentry data (see [Web error contract](monitoring-preproduction.md#web-error-contract-sentry)):

- **Placeholder exception messages:** Exception messages are intentionally replaced with `Application error (details withheld)` to prevent PII leaks. Diagnose using exception type, stack frames / Debug IDs, release SHA, and tags rather than expecting raw error text.
- **Allowlisted tags:** `error_class` (`hydration`, `chunk_load`, `network`, `render`, `runtime`, `unknown`), `route_template` (App Router template, `unknown_route`, or `external_request`; paths are percent-decoded per segment like the App Router, malformed encodings give `unknown_route`, and relative query-only or hash-only navigation and fetch targets resolve against the current same-origin page), `error_boundary` (`global`, `root`, `dashboard`, `admin`, `unhandled`), and `viewport_bucket` (`mobile` or `desktop`).
- **Browser spans:** Named by route template for pageload/navigation and `<METHOD> <route_template>` for `http.client` spans; carry Web Vitals (LCP, INP, CLS, FCP, TTFB) and timing attributes without raw URLs, user info, or trace-propagation headers.

## 4. Common queries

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

## 5. Permissions and evidence

Read-only queries (`find_*`, `get_*`, `search_*`, and `GET` REST calls) may run autonomously. Mutating actions (`update_issue`, alert rules, monitors, projects, DSNs, or deleting resources) require explicit task authorization. Never copy secrets, tokens, or raw sensitive values into issues, MRs, or docs.
