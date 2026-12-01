# Gymtrack — Grafana Agent Operations Guide

Use GCX to discover Gymtrack telemetry, investigate incidents and regressions, improve authorized dashboards and alerts, and verify fixes against live evidence. Correlate telemetry with application code, tests, and CI.

See [DEV and PROD runtime monitoring](runtime-monitoring.md) for the dashboard, alert definitions, external checks, and deployment configuration.

## 1. Access Grafana

Check live access only when the task requests Grafana or its acceptance criteria require live Grafana evidence. Skip this check for routine code changes, code review, and local tests.

Gymtrack uses a hosted Grafana Cloud stack. You can access it through GCX or a browser. Both paths require an account or service identity with access to the [Gymtrack Grafana Cloud](https://mintkitchen2093.grafana.net) stack.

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

For a task that requires live Grafana, stop only the Grafana-dependent work if GCX is unavailable, the Gymtrack context is missing, or an authenticated read fails from the agent's environment. Report the failed check, mark live Grafana verification as `BLOCKED`, and continue any independent work.

> Live Grafana access is unavailable from my execution environment. I stopped the Grafana investigation. The failed check was [name the failed check].

The developer can set up GCX in the agent's environment and ask the agent to retry after an authenticated read succeeds. If the developer lacks stack access, they can request the appropriate role from a Gymtrack Grafana administrator.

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

See the [OBS-101 PromQL helpers](../../scripts/observability/otel-spike-queries.mjs) for traffic, absence, latency, errors, and route breakdowns.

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

Read-only checks from a configured agent shell on 2026-12-01 used its saved context without loading either app env file. This inventory records what that session could see. Verify access and repeat discovery from your own session.

| Area | Verdict and evidence |
| --- | --- |
| Agent access | **PASS.** GCX 1.9.1 authenticated to `gymtrack`, listed 12 data sources, and queried Prometheus successfully. |
| DEV API and DB transaction metrics | **PASS for historical sample presence.** A 24-hour lookback ending at `2026-12-01T13:16:33Z` found 28 HTTP request-counter series and 10 DB transaction histogram-count series. Both were labeled `service_name="gymtrack-api"` and `deployment_environment_name="development"`. The 15-minute API request increase query and the 5-minute p95 query had no matching results at that time. [HTTP series in Explore](https://mintkitchen2093.grafana.net/explore?panes=%7B%22gcx%22%3A%7B%22datasource%22%3A%22grafanacloud-prom%22%2C%22queries%22%3A%5B%7B%22datasource%22%3A%7B%22type%22%3A%22prometheus%22%2C%22uid%22%3A%22grafanacloud-prom%22%7D%2C%22editorMode%22%3A%22code%22%2C%22expr%22%3A%22count+by+%28service_name%2C+deployment_environment_name%29+%28present_over_time%28gymtrack_http_server_request_count_total%5B24h%5D%29%29%22%2C%22instant%22%3Afalse%2C%22intervalMs%22%3A1000%2C%22range%22%3Atrue%2C%22refId%22%3A%22A%22%7D%5D%2C%22range%22%3A%7B%22from%22%3A%222026-12-01T13%3A16%3A32Z%22%2C%22to%22%3A%222026-12-01T13%3A16%3A33Z%22%7D%7D%7D&schemaVersion=1) |
| Logs, traces, and profiles | **BLOCKED for coverage.** Loki label discovery returned no labels and the 15-minute DEV stream query returned no results. Tempo returned zero traces from `12:16:33Z` to `13:16:33Z`. Pyroscope returned no profile types from `12:17:26Z` to `13:17:26Z`, all on the same date. Verify these signals against a known workload before diagnosing ingestion. |
| PROD and environment separation | **BLOCKED.** The observed Gymtrack metrics and Operations dashboard environment option were DEV. The [API Grafana prototype](../../apps/api/README.md#obs-101-opentelemetry-spike) excludes production. PROD service labels, release correlation, and application signal coverage still need live evidence. |
| Dashboards and alerts | **PASS for discovery.** Operations and Supabase dashboards were readable. The `gymtrack-dev` group contained one notification test, UID `bg5dhv0iathj4e`, shown as firing. Application alert coverage and notification delivery still need verification. [Grafana alert rules](https://mintkitchen2093.grafana.net/alerting/list) |
| Consumption and Supabase | **PASS for usage-source access.** `count(grafanacloud_instance_billable_usage)` returned one series at `13:16:33Z`. The main Prometheus source listed `supabase_usage_metrics_user_queries_total`. Per-project Supabase coverage and usage against limits remain unverified. [Billing/Usage](https://mintkitchen2093.grafana.net/d/1aaa5a53-a44e-4698-b14e-b177d4832885) |
| Frontend, auth, tenancy, payments, and deployment signals | **BLOCKED for Grafana coverage.** The repository has [web telemetry instrumentation](../../apps/web/src/instrumentation-client.ts) and [pre-production monitoring](monitoring-preproduction.md). Verify the intended destination and active deployment before assuming related signals are in Grafana. |
| Credential placement | **FAIL for least-privilege storage on the audited checkout.** Both ignored app env files contained a `GRAFANA_TOKEN` entry. GCX worked independently of them and a tracked repository search found no consumer of that variable. Where those copies exist, check external consumers before requesting cleanup authorization. |

For the next baseline pass, use this order.

1. Establish a known DEV workload and map its metrics, sanitized logs, and traces to the observed service, environment, and revision. Compare with the current exporter configuration and the [OBS-101 query helpers](../../scripts/observability/otel-spike-queries.mjs).
2. Identify the intended PROD telemetry path and its environment selectors. Verify separation with live evidence on an approved target. Check frontend, auth, tenancy, payment, and deployment coverage with privacy-safe queries.
3. Inspect the existing dashboard queries, alert rules, and usage dashboards against verified telemetry. Record gaps and prioritize only the changes supported by evidence.
4. Check for external use of the env-file token entries and record the credential cleanup decision. Report the baseline per area using the verdicts above and capture verified selectors and reusable queries in this guide.

Keep the baseline read-only. Use the installed GCX tooling and observe existing workloads.

## Official references

- [GCX repository](https://github.com/grafana/gcx)
- [Use GCX with AI agents](https://grafana.com/docs/grafana/latest/ai-tools/grafana-cli/gcx/use-gcx-with-agents/)
- [CLI reference](https://grafana.com/docs/grafana/latest/ai-tools/grafana-cli/gcx/cli-reference/)
