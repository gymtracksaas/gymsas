# Gymtrack — Grafana Agent Operations Guide

Use Grafana (`grafana` MCP server, `gcx` CLI, or read-only HTTP fallback) to discover Gymtrack telemetry, investigate incidents and regressions, improve authorized dashboards and alerts, and verify fixes against live evidence. Correlate telemetry with application code, tests, CI, [Sentry web telemetry](sentry-agent.md), and [Supabase DB diagnostics](supabase-agent.md).

See [DEV and PROD runtime monitoring](runtime-monitoring.md) for the dashboard, alert definitions, external checks, and deployment configuration.

## 1. Access Grafana (priority fallback order)

Check live access only when the task requests Grafana or investigates hosted DEV/PROD latency, errors, or runtime health. Skip this check for routine code changes, code review, and local tests.

Gymtrack uses a hosted Grafana Cloud stack ([https://mintkitchen2093.grafana.net](https://mintkitchen2093.grafana.net)) shared by DEV (`deployment_environment_name="development"`) and PROD (`deployment_environment_name="production"`). Use the first available path on the machine:

1. **Grafana MCP (`grafana` MCP server — preferred when available):**
   If the session exposes `grafana` MCP tools (`list_datasources`, `query_prometheus`, `query_loki_logs`, `search_tempo_traces`, `get_tempo_trace`, `search_dashboards`, `alerting_rules_read`, etc.), use them directly with the datasource UIDs in [section 3](#3-discover-data-sources-and-environment-selectors).
2. **GCX CLI (`gcx --context gymtrack`):**
   If `grafana` MCP is not connected in the session, verify and use `gcx` as documented below.
3. **`GRAFANA_TOKEN` HTTP fallback (machines without MCP or GCX):**
   When neither MCP nor GCX is available, run bounded read-only API calls against `https://mintkitchen2093.grafana.net`. [`pnpm env:run`](../../README.md#use-a-key-the-apps-do-not-load) takes the token from the shell, Infisical DEV or root `.env.dev`. Only for authorized PROD checks, use `node --env-file=.env.prod` in a clean shell (never source the file or print the token):

   ```bash
   pnpm env:run GRAFANA_TOKEN node --input-type=module -e '
   const token = process.env.GRAFANA_TOKEN;
   if (!token) { console.error("GRAFANA_TOKEN missing"); process.exit(2); }
   const res = await fetch("https://mintkitchen2093.grafana.net/api/datasources", {
     headers: { Authorization: `Bearer ${token}` }
   });
   const list = await res.json();
   console.log(res.status, Array.isArray(list) ? list.map(d => `${d.uid} (${d.type})`) : list);
   '
   ```

4. **Graceful fallback when no Grafana access exists:**
   A teammate or fresh machine may not have MCP, GCX, or `GRAFANA_TOKEN`. If all paths above fail, stop only the Grafana-dependent work, report clearly that live Grafana access is unavailable on this environment (`BLOCKED` for live Grafana only), and continue all independent code, test, or local reproduction work.

### Set up GCX for terminal and agent access

1. Run `gcx --version` in the shell that will perform the investigation. If GCX is missing, install it on the machine where the agent runs and make it available on that shell's `PATH`. Use `brew install gcx` if you use Homebrew, or follow Grafana's installation instructions for Linux, macOS, or Windows. The CLI connects to the hosted stack and needs no local Grafana server. See [Install GCX](https://grafana.com/docs/grafana/latest/ai-tools/grafana-cli/gcx/installation/).
2. Run `gcx config list-contexts -o table`. Reuse a context that points to the Gymtrack stack. If this is your first setup, create the `gymtrack` context with your own authorized Grafana account. OAuth requires the GCX User role. For a remote or headless shell, check `gcx login --help` for manual OAuth support or use the approved least-privilege service identity for that agent. Keep CLI credentials in the user credential store or an approved secret manager. Leave application env files unloaded because the OTLP exporter uses separate ingestion credentials. See [GCX authentication](https://grafana.com/docs/grafana/latest/ai-tools/grafana-cli/gcx/authentication/).

   ```bash
   gcx login gymtrack --server https://mintkitchen2093.grafana.net --oauth
   ```

3. Verify connectivity and an authenticated read from the shell that will run GCX. A developer's browser session does not grant a remote agent terminal access.

   ```bash
   gcx config check --context gymtrack
   gcx --context gymtrack datasources list --json uid,type
   ```

The examples use `--context gymtrack`. If your installation uses another name, substitute the context you verified. The context selects the stack. Verified labels or data-source mappings select DEV or PROD within it. If the host or identity is unexpected, check for inherited Grafana environment overrides before querying.

The multiline examples use Bash. In PowerShell, run each command on one line and omit the Bash continuation backslashes.

### Stop and report when live access is unavailable

For a task that requires live Grafana, stop only the Grafana-dependent work if MCP, GCX, and the `GRAFANA_TOKEN` fallback are all unavailable or fail authentication from the agent's environment. Report the failed check, mark live Grafana verification as `BLOCKED`, and continue any independent work (code reading, local reproduction, tests, or fixes).

> Live Grafana access is unavailable from my execution environment (no Grafana MCP, GCX context, or working `GRAFANA_TOKEN` fallback). I marked live Grafana verification as `BLOCKED` and continued the independent work.

The developer can set up Grafana MCP, GCX, or a read-only `GRAFANA_TOKEN` in Infisical or their gitignored env file and ask the agent to retry after an authenticated read succeeds. If the developer lacks stack access, they can request the appropriate role from a Gymtrack Grafana administrator.

### Developer browser workflow

Sign in to [Gymtrack Grafana Cloud](https://mintkitchen2093.grafana.net) with your own authorized account. Open **Dashboards** or **Alerting** to inspect resources. To run a query, open **Explore**, select the data source for the signal in [section 3](#3-discover-data-sources-and-environment-selectors), set the UTC range, and run the PromQL, LogQL, or TraceQL expression from [section 4](#4-investigate-and-verify). Use a verified environment selector and share the Explore link plus a sanitized result. See [Grafana Explore](https://grafana.com/docs/grafana-cloud/learn-and-build/visualizations/explore/get-started-with-explore/).

## 2. Load the relevant Grafana skill

| Task | Skill |
| --- | --- |
| Install GCX, configure contexts, or debug auth | `setup-gcx` |
| General GCX resource operations | `gcx` |
| Root cause analysis with metrics, logs, and traces | `debug-with-grafana` |
| End-to-end service observability rollout (experimental) | `gcx-observability` |
| Design new dashboards, panels, or variables | `create-dashboard` |
| Audit, pull, push, or update existing dashboards | `manage-dashboards` |
| Investigate firing or pending alert rules | `investigate-alert` |
| Investigate missing entities or service dependencies | `diagnose-entity-graph` |

```bash
gcx agent skills list
gcx agent skills get debug-with-grafana -o text
gcx help-tree --depth 1 -o text
gcx metrics --help
```

Use the installed command's `--help` for its exact syntax and supported output formats. Prefer dedicated telemetry commands and use `--json` or `--jq` when supported to keep output focused.

## 3. Discover data sources and environment selectors

Use explicit data-source UIDs. These were visible from the agent shell on 2026-12-01.

| Signal | Data-source UID | Query language |
| --- | --- | --- |
| Metrics | `grafanacloud-prom` | PromQL |
| Logs | `grafanacloud-logs` | LogQL |
| Traces | `grafanacloud-traces` | TraceQL |
| Profiles | `grafanacloud-profiles` | Pyroscope |
| Consumption | `grafanacloud-usage` | PromQL |
| Alert history | `grafanacloud-alert-state-history` | LogQL |

```bash
gcx --context gymtrack metrics list-names -d grafanacloud-prom --contains http
gcx --context gymtrack metrics labels -d grafanacloud-prom \
  --metric gymtrack_http_server_request_count_total --label deployment_environment_name
gcx --context gymtrack logs labels -d grafanacloud-logs
gcx --context gymtrack traces labels -d grafanacloud-traces --scope resource
```

Confirm service names and environment labels on each signal you use. A shared stack may contain integration data and multiple environments. If a query returns no matching data, check its UID, labels, time window, and expected ingestion before drawing a conclusion.

## 4. Investigate and verify

1. Identify the symptom, target environment, deployed revision, and UTC interval. Start with 15 minutes for metrics and up to one hour for logs and traces.
2. Use metrics to scope the affected service and route. Compare throughput, status classes, and latency with an equivalent baseline. Aggregate at the source and expand time windows only as needed.
3. Correlate logs and traces by timestamp and, where available, trace ID. Prefer counts and sanitized fields. Keep returned rows and traces bounded.
4. Trace the finding to the application code and distinguish confirmed cause from hypotheses. After a fix, compare the same queries and equivalent workload windows against the verified deployed revision. Use available signals and document missing evidence.

### Metrics

The group-by query discovers which service and environment emitted this metric over the last 24 hours. The latency example uses the observed DEV selector. Confirm that the interval contains samples before interpreting the result or substituting any PROD selector.

```bash
gcx --context gymtrack metrics query -d grafanacloud-prom \
  'count by (service_name, deployment_environment_name) (present_over_time(gymtrack_http_server_request_count_total[24h]))'

gcx --context gymtrack metrics query -d grafanacloud-prom \
  'histogram_quantile(0.95, sum by (le) (rate(http_server_request_duration_seconds_bucket{service_name="gymtrack-api",deployment_environment_name="development"}[5m])))' \
  --since 15m --share-link
```

### Logs

The DEV stream selector below comes from the Operations dashboard. Verify available Loki labels and use a count first. Fetch a limited set of sanitized events when needed.

```bash
gcx --context gymtrack logs query -d grafanacloud-logs \
  '{service_name="gymtrack-api",deployment_environment_name="development"} |= "http.server.error"' \
  --since 1h --limit 50 --share-link
```

### Traces

Replace the placeholders using values discovered in Tempo. Confirm the actual environment attribute name before using the example.

```bash
gcx --context gymtrack traces labels -d grafanacloud-traces -l resource.service.name

gcx --context gymtrack traces query -d grafanacloud-traces \
  '{ resource.service.name = "<service>" && resource.deployment.environment.name = "<environment>" && duration > 1s }' \
  --since 1h --limit 20 --share-link

gcx --context gymtrack traces get -d grafanacloud-traces "$TRACE_ID" --since 1h
```

For repeatable comparisons, replace relative times with exact UTC `--from` and `--to` where supported. Store only sanitized results and Explore links that contain no sensitive query values.

## 5. Monitoring coverage to assess

| Area | Signals to look for |
| --- | --- |
| NestJS | Request volume, 4xx and 5xx responses, p50/p95/p99 latency by route template |
| Next.js | Server errors, rendering latency, failed requests |
| Supabase and Drizzle | Database latency, connection failures, slow queries, transaction failures |
| Authentication and authorization | Failed logins, expired tokens, unexpected permission denials |
| Multi-tenancy | Isolation failures and security events |
| Financial operations | Payment failures and inconsistent operations |
| Infrastructure | CPU, memory, and restarts |
| Deployments | Error and latency regressions by revision |
| Grafana consumption | Ingestion volume, cardinality, and usage against limits |

Keep passwords, tokens, member PII, and financial details out of telemetry. Use bounded labels such as route templates and status classes. Keep user, member, request, and other unbounded IDs out of metric labels. Reuse existing tools and avoid duplicate queries, large exports, and redundant telemetry.

## 6. Dashboards and alerts

Start with [Gymtrack Operations](https://mintkitchen2093.grafana.net/d/gymtrack-operations), [Supabase Project](https://mintkitchen2093.grafana.net/d/d402d94e-da48-48e4-ac52-53026b96a000), and [Billing/Usage](https://mintkitchen2093.grafana.net/d/1aaa5a53-a44e-4698-b14e-b177d4832885).

```bash
gcx --context gymtrack resources get dashboards --json metadata.name,spec.title
gcx --context gymtrack resources get folders --json metadata.name,spec.title
gcx --context gymtrack alert rules list
```

Reuse existing resources. For gaps supported by telemetry, consider production overview, API performance, database performance, security and authentication, deployment health, and infrastructure and consumption. Extend existing panels where they cover the same questions.

For an explicitly authorized update, identify the resource and its owner. Use the owning provisioning workflow if the resource is managed elsewhere. For a dashboard updated directly through GCX, export only the target to a private working directory. Preserve the backup and create a separate working copy of the exported manifest.

```bash
gcx --context gymtrack resources pull "dashboards/$DASHBOARD_UID" -p "$BACKUP_DIR"
# Copy the exported manifest to the working directory and edit the copy.
gcx --context gymtrack resources push "dashboards/$DASHBOARD_UID" -p "$WORK_DIR" --dry-run
```

Review the dry run. Apply the authorized update with the same push command and selector, omitting `--dry-run`. Read the resource back and test each changed query against the intended environment. For authorized alert changes, also check the rule's evaluation state and no-data behavior. Follow the installed CLI help for the supported alert resource workflow. See [GCX resource management](https://grafana.com/docs/grafana/latest/ai-tools/grafana-cli/gcx/resources/).

## 7. Permissions and evidence

Read-only queries and resource inspection may run autonomously. Dashboard or alert updates require explicit task authorization. Get explicit authorization before deleting resources, disabling security monitoring, silencing production alerts, changing access, rotating or removing credentials, or modifying ingestion policy. Keep privileged Grafana credentials out of app runtime and frontend configuration. Prefer least-privilege credentials for routine investigations. See [Grafana roles and permissions](https://grafana.com/docs/grafana/latest/ai-tools/grafana-cli/gcx/permissions/).

For each investigation or authorized change, record:

- Request, DEV or PROD target, exact UTC window, and deployed revision (when relevant)
- Finding, reproducible query and result, and sanitized Grafana link (use `--share-link` on supported commands)
- Confirmed cause and confidence, plus related source files or functions
- Changes made, before/after evidence, and remaining risks
- A `PASS`, `FAIL`, or `BLOCKED` verdict per requested area (mark inaccessible or unverified signals as `BLOCKED` when they prevent a conclusion)

Update the relevant documentation or issue when requested.

## 8. Observability baseline

Read-only checks on `2026-12-15`, repeated for PROD, dashboards and Supabase on `2026-12-21`, verified live access through local `mcp-grafana` (`2.7.0`), `gcx` (`1.9.1`), and the `.env.dev` / `.env.prod` `GRAFANA_TOKEN` API fallback against `https://mintkitchen2093.grafana.net`. Re-verify access and live signal presence in your own session before drawing conclusions.

| Area | Verdict and evidence |
| --- | --- |
| Agent access | **PASS.** Local `mcp-grafana` (83 tools), `gcx` (`gymtrack` context), and `GRAFANA_TOKEN` REST fallback all authenticated and listed 14 data sources. |
| DEV API metrics, logs, and traces | **PASS.** Over a 30-day lookback ending `2026-12-15T14:50Z`, `grafanacloud-prom` had 511 `gymtrack_http_server_request_count_total` series (`service_name="gymtrack-api"`, `deployment_environment_name="development"`). `grafanacloud-logs` had structured `http.server.request.completed` logs with release SHA, DB timings, and trace IDs. `grafanacloud-traces` had live Tempo waterfalls including `db.transaction.*` and `db.operation.*` spans. Note: Loki enforces selective stream matchers (avoid catch-all `{service_name=~".+"}` and ranges > 24h). |
| Profiles | **UNVERIFIED.** Pyroscope (`grafanacloud-profiles`) had no active profile data observed. |
| PROD and environment separation | **PASS.** On `2026-12-21T23:09Z`, `deployment_environment_name="production"` returned 334 `gymtrack_http_server_request_count_total` series over 7 days, completion logs carrying one release SHA over 23 hours, and Tempo traces with database spans. DEV and PROD stay separate by `deployment_environment_name` for application signals and by `supabase_project_ref` for database host metrics. |
| Dashboards, alerts, and synthetic monitoring | **PASS for discovery; GAP for checks.** 16 dashboards (including `gymtrack-operations` and `Supabase Project`) and alert rules (`gymtrack-dev-*`, `gymtrack-prod-*`) were readable. `Gymtrack DEV - Notification Test` (`bg5dhv0iathj4e`) remained `firing`. `.env.grafana-sm` authenticated (`gcx sm probes list` worked), but `gcx sm checks list` returned 0 scheduled checks. |
| Consumption and Supabase | **PASS.** `grafanacloud-usage` returned `grafanacloud_instance_billable_usage`. `grafanacloud-prom` showed active Supabase scrape jobs for both projects on `2026-12-21`; the PROD feed starts on `2026-12-19`, so longer PROD lookbacks are partial. |
| Web errors and browser tracing | **Covered in Sentry.** See [Sentry Agent Operations Guide](sentry-agent.md) (`gymtrack-y2` on `de.sentry.io`). |
| Credential hygiene | **WARNING.** `GRAFANA_TOKEN` in ignored `.env.dev` and `.env.prod` matches the `gcx` service-account token (`sa-1-agent-`) with broad write permissions (682 permission keys). Keep it out of git/app runtime, and prefer a read-only viewer token when rotating. |

## Official references

- [GCX repository](https://github.com/grafana/gcx)
- [Use GCX with AI agents](https://grafana.com/docs/grafana/latest/ai-tools/grafana-cli/gcx/use-gcx-with-agents/)
- [CLI reference](https://grafana.com/docs/grafana/latest/ai-tools/grafana-cli/gcx/cli-reference/)
