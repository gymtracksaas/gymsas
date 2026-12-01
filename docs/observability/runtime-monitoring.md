# DEV and PROD runtime monitoring

Open [DEV operations](https://mintkitchen2093.grafana.net/d/gymtrack-operations?var-environment=development) or [PROD operations](https://mintkitchen2093.grafana.net/d/gymtrack-operations?var-environment=production) to see API traffic, errors, latency, telemetry freshness, dependency timings, database transaction outcomes, and external check results. Use the [Grafana operations guide](grafana-agent.md) for CLI access and incident queries.

| Signal | Configuration |
| --- | --- |
| API metrics, logs, and traces | Use Vercel project-specific exporter settings and check `service_name="gymtrack-api"` and `deployment_environment_name` in Grafana. The dashboard uses Prometheus metrics. The API alerts use one bounded Loki event per completed request and evaluate p95 above one second or 5xx above 5% for five minutes with at least 20 completed requests per ten-minute window. |
| Database and pooler metrics | Open the Supabase Project dashboard and select the exact project. DEV and PROD each need their own project feed. The application's database readiness endpoint checks whether the API can use the database with its runtime role. |
| External traffic | Five scheduled checks per environment cover the homepage, API health, database readiness, the signed-out web redirect, and API auth rejection. An optional browser check signs into a synthetic organization and opens Members. |
| Real app usage and browser errors | [PostHog and Sentry](../monitoring-preproduction.md) collect consented screen and workflow events and sanitized browser errors. Use separate projects per environment. |

## App configuration

Manage hosted settings through the reviewed config repository and CLI workflow in [Vercel production controls](../production/vercel-controls.md#identify-the-targets-before-any-action). Use the private env file for an authorized local smoke or GCX operation.

For the API, set `GYMTRACK_TELEMETRY_MODE=grafana` and `GRAFANA_OTLP_ENDPOINT` and `GRAFANA_OTLP_HEADERS` on the Vercel DEV branch preview. Use `GRAFANA_PROD_OTLP_ENDPOINT` and `GRAFANA_PROD_OTLP_HEADERS` for Production. Provide the exact build SHA through the Vercel system variable `VERCEL_GIT_COMMIT_SHA` or the per-deployment `GYMTRACK_TELEMETRY_RELEASE`. Keep tokens in separate project environment settings or private env files. See the [API env template](../../apps/api/.env.example).

For the web project, set `GYMTRACK_WEB_TELEMETRY_PRODUCTION=true` only in Vercel Production and use the production-specific PostHog and Sentry values in the [web env template](../../apps/web/.env.example). Use a per-deployment full SHA for a CLI build that does not receive the Vercel Git SHA. Start with both telemetry feature flags disabled and follow the [browser telemetry acceptance checklist](../monitoring-preproduction.md#owner-pre-production-acceptance) when enabling one provider.

Release through the [production rollout](../production/rollout.md) and generate one safe request to each API. In Grafana, check that recent series appear under the correct environment and that a completion log carries the approved release SHA. For app usage, verify that an opted-in browser sends an allowlisted event to the expected PostHog project, and verify that declining consent sends no analytics event.

For Supabase, use the [Grafana Cloud integration](https://supabase.com/docs/guides/observability/metrics/grafana-cloud) with a project-scoped metrics credential and confirm each environment by its exact project feed before relying on the dashboard.

## Update the dashboard and alert rules

Fetch the current dashboard to preserve its resource version and any unrelated edits. Generate and review the local manifests before applying an authorized update.

```bash
output="$(mktemp -d)"
gcx --context gymtrack dashboards get gymtrack-operations --api-version dashboard.grafana.app/v1 -o json > "$output/current.json"
node scripts/observability/grafana-operations.mjs "$output/current.json" "$output"
gcx --context gymtrack resources validate dashboards -p "$output/dashboard.json"
gcx --context gymtrack dashboards update gymtrack-operations --api-version dashboard.grafana.app/v1 -f "$output/dashboard.json"
```

Deploy the API completion event before switching its alert rules. After a safe `/health` request to the candidate deployment, set `RELEASE_SHA` to the approved full SHA and confirm the event arrived in the matching environment. The event contains the route template, response class, release and duration. Its ingestion volume grows with API traffic.

```bash
deployment_environment=development # Use production for PROD.
gcx --context gymtrack logs query -d grafanacloud-logs --since 10m --limit 5 \
  "{service_name=\"gymtrack-api\",deployment_environment_name=\"$deployment_environment\"} |= \"http.server.request.completed\" | json | event=\"http.server.request.completed\" | release=\"$RELEASE_SHA\" | route=\"/health\""
```

Keep the existing rules until the matching environment reports completion events from the approved deployment. Review the queries in both matching manifests, then apply each file with `gcx --context gymtrack resources push alertrules -p <file>`. Read back the dashboard and confirm `health=ok` after the rules evaluate. The DEV rules use the `gymtrack-dev-email` contact point. Before relying on PROD notifications, configure an approved receiver on a PROD-specific notification route and test delivery.

## Schedule and verify external checks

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

Create the scoped secret references in [Synthetic Monitoring's secret store](https://grafana.com/docs/grafana-cloud/observe-and-act/testing/synthetic-monitoring/create-checks/manage-secrets/). DEV requires `gymtrack-development-web-bypass` and `gymtrack-development-api-bypass` from the corresponding Vercel projects. Those checks send the bypass in a header to the matching host. For browser checks, use a dedicated test account with only the permissions needed to open Members in a single synthetic organization. Store its sign-in values as `gymtrack-<environment>-members-email` and `gymtrack-<environment>-members-password`, with a different account for each environment.

```bash
node scripts/observability/grafana-probes.mjs manifests "$output/checks" "$HTTP_PROBES" "${BROWSER_PROBE:-}"
check="$output/checks/gymtrack-production-web.json"
sm checks create -f "$check" --dry-run
sm checks test -f "$check"
sm checks create -f "$check"
```

Set `HTTP_PROBES` to two distinct probe names separated by commas. Omit the optional `BROWSER_PROBE` until a browser-capable probe and credentials are available. Review the [billable check executions](https://grafana.com/docs/grafana-cloud/platform/pricing-and-usage/synthetic-monitoring/) before scheduling. The defaults are five minutes for endpoint checks and ten minutes for browser checks. Match existing jobs before creating a new check. If a job already exists, use its resource name with `sm checks update`.

Before scheduling, test a passing scripted check and a temporary copy with an intentionally wrong response expectation. Verify failure in the test result. After scheduling, read back `probe_success` and confirm each job reports healthy from its configured probes. Verify the provider records `probe_success=0` for a failing scripted run before relying on its alerts. Apply only the matching alert manifests from `"$output/synthetic-rules"` after every job referenced by that rule is emitting data. The alert rules detect a check whose reporting probes all fail, including when only one probe is still reporting, and a check with no reporting probes.

For a one-time CLI smoke, run `node scripts/observability/grafana-probes.mjs smoke production`. For DEV, run `node --env-file=.env.grafana-dev scripts/observability/grafana-probes.mjs smoke development` with `GYMTRACK_DEV_WEB_BYPASS` and `GYMTRACK_DEV_API_BYPASS` in that private file.
