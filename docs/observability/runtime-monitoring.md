# DEV and PROD runtime monitoring

Open [DEV operations](https://mintkitchen2093.grafana.net/d/gymtrack-operations?var-environment=development) or [PROD operations](https://mintkitchen2093.grafana.net/d/gymtrack-operations?var-environment=production) to see API traffic, errors, latency, telemetry freshness, dependency timings, database transaction outcomes, and external check results. Use the [Grafana operations guide](grafana-agent.md) for CLI access and incident queries.

| Signal | Configuration |
| --- | --- |
| API metrics, logs, and traces | Use Vercel project-specific exporter settings and check `service_name="gymtrack-api"` and `deployment_environment_name` in Grafana. API throughput, p50/p95, and route rankings use one Loki event per completed request, including requests from short-lived instances. API alerts evaluate p95 above one second or 5xx above 5% for five minutes with at least 20 completed requests per ten-minute window. |
| Database and pooler metrics | Open the Supabase Project dashboard and select the exact project. DEV and PROD each need their own project feed. Use the [Supabase database operations guide](supabase-agent.md) for read-only `pg_stat_statements`, Advisors, and Postgres/Auth logs. The application's database readiness endpoint checks whether the API can use the database with its runtime role. |
| External traffic | Five scheduled checks per environment cover the homepage, API health, database readiness, the signed-out web redirect, and API auth rejection. An optional browser check signs into a synthetic organization and opens Members. The dashboard shows the duration of passing runs by probe. |
| Real app usage and browser errors | [PostHog and Sentry](monitoring-preproduction.md) collect consented screen and workflow events and sanitized browser errors. Use separate projects per environment. |

## Investigate slow or frequent calls

1. Select the environment and time range. Check API p50 for typical duration and p95 for slower requests. Compare periods with similar traffic before and after a change.
2. Use **Most called API routes** to find high-volume routes. **API time spent by route** sums elapsed request times and highlights where a speedup could affect the most traffic. The slowest routes panel ranks p95 once a route has at least five completed requests in the selected range.
3. Compare database p50/p95 by transaction operation and outcome. **Requests with repeated DB operations** counts requests that entered the same instrumented transaction type more than once. Review the sampled traces before optimizing because separate transactions of the same type can be intentional. The transaction metrics cover pool acquisition and application transaction time. Sampled transaction spans show time until the transaction callback starts and time from callback exit until commit or rollback settles. Named operation spans show identity binding and selected SQL operations without recording statement text, parameters, or identities. For pool capacity, review the project's Supabase evidence.
4. Open **Slow completed API requests** for the route, method, release and transaction counts of calls taking at least one second. When an entry has a trace ID, look it up in Tempo to see the timed database spans. Match trace and release when checking whether a fix helped.

The Members journey measures a scheduled test account. Real-user page latency and duplicate calls within a real browser session require browser timing instrumentation. PostHog screen events and Sentry errors cover usage and failures today.

## Screen request budgets and hosting comparisons

`tests/e2e/member-permissions/screen-requests.spec.ts` runs on the disposable
local stack in `chromium-member-permissions` (desktop) and
`chromium-journey-mobile` (Pixel 7 emulation). It walks the staff screens in
three passes, counts every web-to-API call per screen, and fails when a screen
exceeds its budget. It also checks that six member filter and paging actions
make six `/members` reads, that a member edit sends one `PATCH`, and that direct
login skips `/start`.

The same spec measures staged journey budgets from
`tests/e2e/member-permissions/request-budget.ts`: real password login to the
complete owner widgets plus a five-second quiet period, a rejected password,
five controlled idle minutes, 20-second and five-minute tab returns, sidebar
dashboard entry, two registrations and logout. It counts request starts,
finishes and aborts separately for Supabase Auth (every caller, observed at the
local auth server), Next.js documents, Server Actions and RSC requests, and
web-to-API calls through the harness proxy. Each budget has a `baseline`
ceiling, the current shipped behavior, and a `target` from the performance
plan. Tests enforce `baseline` unless a budget sets `enforce: "target"`; set
`GYMTRACK_REQUEST_BUDGETS=target` to enforce every target. A `null` ceiling
only records the value, and timing budgets are advisory. A `minimum` applies in
every stage and fails a journey whose expected overview, sign-in or registration
requests were not counted, so a broken recorder cannot pass by counting nothing. Each test attaches
`request-budgets.json` with the conditions, every budget result, missed targets
and the redacted request labels (method and path with identifiers replaced).
Statement counts come from the API journey telemetry, so they appear only with
`GYMTRACK_PERF_JOURNEY=1`; otherwise they are reported as not measured, which
fails a statement budget under `GYMTRACK_REQUEST_BUDGETS=target`. An
improvement that lands below a baseline ceiling must switch that budget to
`enforce: "target"` so the login test keeps rejecting its real duplicated
context read, an authorized browser request to `/v1/me/context` added inside the
measured login window.

The revenue ledger is one `/payments?view=ledger` read. The API refuses that
view to every non-Owner before reading a payment row, so the single request
never retrieves revenue for a role the screen would refuse.

Three retained follow-up reads are deliberate:

- **Dashboard:** password login and an explicit `organization` open only the
  overview stream; its first line supplies the verified workspace, so neither
  reads context. The page decides the sections from that workspace and aborts
  the overview when none are granted. Login falls back to the context
  bootstrap only after a refusal or an unusable frame, and a scoped
  provisioning Owner still reads context for onboarding and credential state.
  The login budget enforces zero context and announcement count reads and the
  verified organization in the address.
- **Staff:** reads role options only after the staff read confirms an active
  Owner.
- **Registration:** register-and-collect writes without a pre-write context
  read, then revalidates the dashboard, members and memberships pages. Next.js
  16.4 re-renders the current page for any Server Action revalidation, so the
  register screen makes one plans read after a successful collection. It is
  kept because browser Back and Forward otherwise restore stale totals, and
  Next.js offers no client-cache purge that skips that render.

Each run attaches `screen-request-budget.json`. Summarize repeated runs with
`node scripts/qa/screen-budget-report.mjs <journey-or-test-results-dir>`. The
report reads attachment files and inline Playwright results. Timings run from
document navigation to the visible heading and exclude request settling. Pass
0 is the first visit in the browser session, and later passes are repeat
visits; neither describes server instance state. The repeat target needs at
least two repeat samples per screen. The context share covers only the
measured walkthrough. Local timings are not hosted measurements.

Hosted comparisons need DEV or isolated preview access and are owner-run. Use
these runs for cold/warm instances, invocation counts, CPU and memory, transfer,
Morocco-to-region latency, and database acquisition. Vary one factor at a time,
keep Vercel as the control, and record UTC windows, revision and sample counts.
`node scripts/observability/hosting-cost-model.mjs <inputs.json>` compares
monthly cost from measured `workload` values (`monthlyInvocations`,
`cpuMsPerInvocation`, `memoryGb`, `wallMsPerInvocation`, `transferGbPerMonth`)
and per-provider published `prices`. A missing measurement or price is rejected,
never estimated.

## App configuration

Manage hosted settings through the reviewed config repository and CLI workflow in [Vercel production controls](../production/vercel-controls.md#identify-the-targets-before-any-action). Use the private env file for an authorized local smoke or GCX operation.

For the API, set `GYMTRACK_TELEMETRY_MODE=grafana` and `GRAFANA_OTLP_ENDPOINT` and `GRAFANA_OTLP_HEADERS` on the Vercel DEV branch preview. Use `GRAFANA_PROD_OTLP_ENDPOINT` and `GRAFANA_PROD_OTLP_HEADERS` for Production. Provide the exact build SHA through the Vercel system variable `VERCEL_GIT_COMMIT_SHA` or the per-deployment `GYMTRACK_TELEMETRY_RELEASE`. Local development uses the `GRAFANA_LOCAL_OTLP_*` pair. Missing or invalid settings disable export, and export stays off in CI, in other preview branches and when `OBSERVE_ENABLED=true`. Keep tokens in separate project environment settings or private env files. See the [API env template](../../apps/api/.env.example).

For optional server-to-server correlation, configure the same random `GYMTRACK_TRACE_SIGNING_KEY` on the web and API servers in one environment. Use at least 32 random bytes encoded as hex and separate keys for DEV and PROD. Never expose this key to the browser. The web transport creates a trace ID per React render and signs each outbound parent, timestamp and allowlisted caller with HMAC-SHA256. The API accepts signatures within 60 seconds and makes its own sampling decision. Missing, invalid or expired signatures produce an independent API trace without a caller label. Both the trace and caller are diagnostic only. The web process publishes time to response headers on the Node diagnostics channel `gymtrack.web.api`. The Node instrumentation subscriber writes `gymtrack.web.api.headers` events with the caller, trace and span IDs, status, timestamp and elapsed milliseconds. Match the opaque `x-gymtrack-web-id` response header to `requestId` where the proxy handled the request. This does not measure browser rendering.

The `gymtrack.web.api.body` and `gymtrack.web.api.stream` events report elapsed time from dispatch to JSON consumption or dashboard stream termination. Subtract the matching headers duration to isolate consumption time. Check the outcome for cancellation or failure. `gymtrack.web.render` measures dashboard page component execution including awaited data. Child widgets may continue streaming after the component returns. `gymtrack.web.response` measures Node request start through response finish for requests carrying the proxy ID. `gymtrack.web.dashboard.section` reports, once per granted dashboard overview section (`upcoming`, `expired` or `summary`), the elapsed time from the overview request start until the section's data was available to its widget, with `outcome` `ok`, `degraded` (the API sent `null` after a failed or out-of-budget query), `invalid` (rejected by the web validator) or `missing` (an authorized overview failed with another status, was interrupted or ended without it). It carries only the validated proxy request ID, never tenant, member or amount data. Nothing is reported for sections the role cannot see or for refused overviews: no verified session, a session identity that differs from the resolved context, an API `401` or `403`, or a context that grants no dashboard section. Duplicate section lines keep the first value and report once. These intervals overlap.

`gymtrack.web.auth.jwks` reports each Supabase signing-key read made by the web proxy or server Supabase client: `issuer` (the Supabase origin), `shared` (`false` for the one network fetch, `true` for a caller that joined it), `outcome` (`ok` or `failed`), elapsed milliseconds and the process ID. It never carries a token, subject or email. Supabase Auth keeps one process-wide key set per project for 10 minutes but refetches on every cold or unknown-key miss, so the web joins simultaneous plain `GET` reads of the same JWKS URL in one process to a single in-flight request. Nothing is cached beyond that request: it is dropped as soon as it settles, success or failure, so the next miss retries and freshness, expiry and signature checks stay with Supabase Auth. The API verifier is separate: jose already coalesces concurrent misses per process with its 30-second refresh cooldown and reports `auth_jwks_refreshes`, `auth_jwks_fetch_errors` and `auth_jwks_fetch_ms` on the request telemetry; it still enforces issuer, audience and role.

An expired checkout records acquisition time once when the caller stops waiting. The transaction can remain pending through rollback. Use the late settlement event to measure work after the response closes.

Database URLs with `sslmode=require` use `verify-full`. For `*.pooler.supabase.com` with required or fully verified TLS, the API uses the [Supabase Root 2021 CA](https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt) bundled in `supabase-root.ts` and verifies the hostname. Refresh the bundled root before provider CA rotation. Other hosts use the runtime trust store.

Normal API requests trigger a background telemetry flush at most once every 15 seconds per instance. Server errors, aborted requests and database work settling after a response trigger an immediate flush. A short-lived instance may lose buffered telemetry.

For the web project, set `GYMTRACK_WEB_TELEMETRY_PRODUCTION=true` only in Vercel Production and use the production-specific PostHog and Sentry values in the [web env template](../../apps/web/.env.example). Use a per-deployment full SHA for a CLI build that does not receive the Vercel Git SHA. Start with both telemetry feature flags disabled and follow the [browser telemetry acceptance checklist](monitoring-preproduction.md#owner-pre-production-acceptance) when enabling one provider.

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

Deploy the API completion event before switching its alert rules. After a safe `/health` request to the candidate deployment, set `RELEASE_SHA` to the approved full SHA and confirm the event arrived in the matching environment. The event contains the route template, method, response class, release, duration, database transaction counts, and a trace ID when sampled. Older events still populate API latency and route volume. The repeated database work panel needs the newer transaction fields. Event ingestion volume grows with API traffic.

Each completed response or observed connection close emits one `http.server.request.completed` record. Its `outcome` is `success` for 2xx/3xx, `timeout` for 408/504 or a 5xx after an observed database timeout, `denied` for other 4xx, `aborted` for a connection closed before the response finished, or `error` otherwise. `instance_first_request` is `true` once per API process, on its first request, and that event also carries `instance_startup_ms`: whole milliseconds from process start until the API listened, capped at ten minutes. Settlement events omit both, so count cold starts from completion events. The existing `db_transactions` and `db_repeated_transactions` count attempts by response close. `db_transactions_completed` counts settlements by close, including failed or rolled-back attempts. `db_statements` counts application SQL statements issued through Drizzle by close, excluding transaction control and savepoint statements; each transaction span carries its own `gymtrack.db.statements`. `db_admission_ms` sums time waiting for bounded read admission, and `db_acquire_ms` sums time until each transaction callback starts, which includes admission, pool checkout and `BEGIN`. `db_connect_ms` and `db_connections_opened` track observed TCP connects during transaction checkout. They exclude TLS and database authentication and may miss sockets created outside the checkout context. `db_pool_in_use_max` and `db_pool_waiting_max` estimate active transactions and demand above the four configured slots. They are application counters, not driver queue statistics. `auth_jwt_ms` is JWT verification time and `auth_jwks_refreshes` counts actual HTTP 200 key fetches. `auth_jwks_fetch_errors` counts transport and non-200 failures. `auth_jwks_fetch_ms` measures time to response headers or failure. `db_transaction_failures` counts failed transactions by close. `db_admission_rejections` counts reads rejected before admission, including expiration and abort. For `GET /dashboard-overview`, sections returned as `null` while the request is still live are counted by cause: `dashboard_section_timeouts` (PostgreSQL statement or lock timeout, recognized by SQLSTATE and message, so a user-requested 57014 cancel is not a timeout), `dashboard_section_failures` (any other section error), `dashboard_sections_skipped` (no request budget left before the section's next statement) and `dashboard_sections_cancelled` (the section stopped because the request was cancelled, with no database error of its own). `dashboard_section_recoveries` counts paired deadline attempts that failed with a recoverable internal database SQLSTATE and started the bounded sequential fallback; it is an attempt counter, not confirmation that both deadline sections recovered. The cause is recorded before the cancellation propagates, so a database timeout or failure observed while the request is being cancelled keeps its own counter. `dashboard_deadline_exceeded` is 1 when the 8-second request deadline fired, before or after headers, which separates a deadline abort from a client disconnect (both close with outcome `aborted` after headers). The HTTP `outcome` stays independent: a partial dashboard is `success` with a non-zero section counter. For [bounded read routes](../api-notes.md), `read_deadline_exceeded` is 1 when the 8-second route deadline fired before the read finished and `read_cancelled` is 1 when the client closed first. Failures of any budgeted identity read, including the dashboard transaction, are counted by phase: `db_admission_rejections` (queue), `read_connect_timeouts` (admitted but pool checkout or connect did not finish in time), `read_lock_timeouts` and `read_statement_timeouts` (PostgreSQL lock or statement timeout, recognized by SQLSTATE and message) and `read_budget_exhausted` (the API refused to start the next statement because the useful budget was gone). The phase is recorded before the credential gate translates a pre-decision failure into `503 CREDENTIAL_STATUS_UNAVAILABLE`, so a queue or connection failure stays distinct from a credential denial. `read_overshoot_ms` is the largest time by which a bounded read finished past its 8-second budget; late settlement keeps its own `settled_after_close` event. Failed acquisition contributes elapsed time to acquisition totals. Never add admission and acquisition together. Generated alert manifests also include `gymtrack-<env>-db-swap-pressure` for correlating host swap-in and major page-fault spikes (verify project-scoped Supabase Prometheus metrics labels for DEV and PROD before applying). Sampled transaction spans also carry `gymtrack.db.admission_ms`, and the `credential_gate` operation span times the live credential check. None of these fields carry SQL text, parameters, identities or tokens.

`http.server.request.db_transaction.settled_after_close` records each transaction that settles after close while the process is still running. `db_post_close_settlement_ms` measures elapsed time from response close to settlement. If `db_started_after_close` is true, the attempt began after the completion snapshot. It repeats the original HTTP `route`, `method`, `status_class` and `outcome`, and carries a fresh copy of the request's database counters taken when the transaction settled (including failures and dashboard section counters recorded after close) plus `db_timed_out`, true when any transaction in the request has failed with a database timeout so far. These counters are cumulative per request; read the latest settlement event instead of summing them. Keep settlement events out of request counts. A missing settlement event leaves the transaction's final state unknown. A platform timeout that terminates the runtime may prevent it from exporting telemetry at all.

For an existing dashboard, apply the response-query filters from the generated dashboard and API alert rules before rolling out close telemetry. Those filters preserve the HTTP response latency and 5xx rate populations. The request volume and repeated DB work panels include observed connection closes.

```bash
deployment_environment=development # Use production for PROD.
gcx --context gymtrack logs query -d grafanacloud-logs --since 10m --limit 5 \
  "{service_name=\"gymtrack-api\",deployment_environment_name=\"$deployment_environment\"} |= \"http.server.request.completed\" | json | event=\"http.server.request.completed\" | release=\"$RELEASE_SHA\" | route=\"/health\""
```

Keep the existing rules until the matching environment reports completion events from the approved deployment. Review the queries in both matching manifests, then apply each file with `gcx --context gymtrack resources push alertrules -p <file>`. Read back the dashboard and confirm `health=ok` after the rules evaluate. The DEV rules use the `gymtrack-dev-email` contact point and the PROD rules use `gymtrack-prod-email`. Create the PROD contact point in Grafana before you push a PROD rule, keep its address out of the repository, and test delivery in both environments. This Grafana plan sends alert email only to members of the Grafana organization, so the recipient must be a member first.

### Log levels

| Level | Used for |
| --- | --- |
| `ERROR` | An unexpected 5xx (`http.server.error`). Its completion line follows separately |
| `WARN` | A completion line for a rejected sign-in (401 with an `auth_failure`, including a revoked session), an unavailable sign-in check (503 with an `auth_failure`, except `read_cancelled`), outcome `timeout`, or a duration of at least one second. Also `mail.delivery.failed` |
| `INFO` | Every other line, including 403 refusals, missing routes, validation errors, a 5xx without one of the conditions above and a client that leaves within one second |

A request writes one completion line, whatever its level. Event names and fields do not depend on the level, so panels and alerts must keep filtering on them. The scheduled API authentication check sends no token on purpose: expect its `WARN` lines with `missing_bearer`.

An email that is not sent adds one `mail.delivery.failed` line with only the release and the outcome: `rejected`, `unknown` or `unavailable` (not configured). It never contains an address, a name, a password, message content or a provider answer. A sent email adds no line. A failed password-recovery email also keeps its own `ERROR` event with its failure code. Every email goes through `ResendCredentialMailService`, so a new account email follows the same rule.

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

## Diagnose API authentication failures

Filter Loki by service and environment, then use the completion event for release and sampled trace correlation. Example for DEV (counts over ten minutes)

```logql
sum by (auth_failure, status, route, release) (count_over_time({service_name="gymtrack-api",deployment_environment_name="development"} |= "http.server.request.completed" | json | event="http.server.request.completed" | auth_failure!="" | __error__="" [10m]))
```

The OTLP counter `gymtrack.auth.failure.count` counts the same finished responses. Do not add the two totals. The environment and revision are resource attributes. Missing or malformed authorization headers (`missing_bearer`, `malformed_bearer`), rejected JWTs (`invalid_token`, including unknown keys), and verified expiration (`expired_token`) return 401. Scheduled rejection probes contribute missing headers. A signing key fetch failure (`jwks_unavailable`: timeout, non-200 or unreadable key set) and a verifier configuration or unclassified failure (`verification_unavailable`) return 503, so an Auth outage does not sign users out. The response code is `AUTH_SERVICE_UNAVAILABLE`, which customer-domain routes report as `SERVICE_UNAVAILABLE`. A failed credential gate lookup returns 503 as `read_timeout` (statement, lock, connection or acquisition timeout), `read_deadline_exceeded` (the request's read budget expired) or `credential_gate_unavailable` (any other lookup failure). `read_cancelled` records a client disconnect during the gate read and does not indicate an outage. These signals exclude direct Supabase sign-in attempts. Missing data does not establish healthy authentication.

### Authorization denials

Use the same query and counter above. Filter by `auth_failure` before calculating authentication rates because the counter now also covers authorization. Each finished request contributes at most one category.

| Category | Status | Decision |
| --- | --- | --- |
| `credential_gate_denied` | 401 or 403 | Session invalidation or a credential restriction at the JWT guard, the customer exception filter or the in-transaction checks on context, customer and Platform Admin routes |
| `organization_denied` | 403 | No matching live staff membership in customer scope |
| `permission_denied` | 403 | Role or action rejected by the shared customer permission checks |
| `site_denied` | 403 | Explicit site outside the assigned scope |
| `platform_admin_denied` | 403 | Platform admin eligibility check returned false |

Keep the 503 categories (`jwks_unavailable`, `verification_unavailable`, `credential_gate_unavailable`, `read_timeout`, `read_deadline_exceeded`) and `read_cancelled` separate from these refusals. Compare by route and release. A denial alone does not identify a regression. Optional field suppression, filtered rows, unrelated 403/503 responses and lifecycle conflicts are outside this breakdown. No identity or scope IDs are exported.

For hosted DEV acceptance, record the deployed SHA and UTC interval. With approved fixtures compare an allowed request, an unassigned site and a denied action. Verify the category and status once per rejected response. Check a controlled gate failure in an isolated environment or use existing DEV failure evidence without interrupting the shared database.

### Dashboard panels and alerts

`scripts/observability/grafana-operations.mjs` adds four Loki-backed panels (`25`–`28`) to the Operations dashboard using only bounded labels (`auth_failure`, `route`, `release`, `deployment_environment_name`) and two alert rules per environment:

- **Panels**: `25` tracks `auth_failure` categories over rolling 5m windows; `26` separates operational dependency outages (`jwks_unavailable`, `verification_unavailable`, `credential_gate_unavailable`, `read_deadline_exceeded`, `read_timeout`) from authentication failures and expected authorization denials; `27` ranks the top 10 `(auth_failure, route, release)` combinations over `$__range`; `28` lists recent sanitized completion events with `status`, `route`, `release`, and sampled `trace_id`.
- **`gymtrack-<env>-auth-dependency-outage`**: Fires when the operational dependency failures listed for panel `26` exceed `2` in a 10m window for `5m`. Ordinary 401/403 client denials are excluded so provider or database gate outages stand out. A single burst of three failures is enough because it stays in the 10m window through the 5m hold.
- **`gymtrack-<env>-auth-rejection-spike`**: Fires when token or authorization rejections (`invalid_token`, `expired_token`, `*_denied`) exceed `25%` of completed responses over a 10m window for `5m`, guarded by at least `20` completed requests. `missing_bearer` and `malformed_bearer` are excluded so scheduled unauthenticated probes do not cause false positives during low traffic.
- **Triage**: When an alert fires, inspect panel `26` first to distinguish an auth-provider/DB outage from client rejections, then use panel `27` and the LogQL query above to isolate the affected `route` and `release`. `read_deadline_exceeded` and `read_timeout` come from releases that classify credential gate timeouts separately; other releases report those as `credential_gate_unavailable`. `read_cancelled` is a client abort and is neither grouped nor alerted.
- **No data and thresholds**: Both rules treat no data as `Ok` and query errors as `Error`, so lost telemetry never fires them. An API that stops answering is caught only by the [synthetic checks](#schedule-and-verify-external-checks) once they are scheduled. The thresholds were rechecked against the `gymtrack_auth_failure_count_total` and `gymtrack_http_server_request_count_total` counters for the 7 days ending 2026-12-21. The dependency limit was crossed only by real `credential_gate_unavailable` responses, and token or authorization rejections never stayed above 25% for 5 minutes. Traffic was low, so recheck both when it grows.
- **Database host pressure**: Panel `29` shows available memory, used swap, swap-in rate and open connections for the selected environment. `db-swap-pressure` opens it and compares each signal with its own limit: swap-in above 200 pages/s or major page faults above 500/s, held for `5m`. A replay over the 7 days ending 2026-12-21 gave 11 alerts on DEV, against 17 with a swap-in limit of 50; an overloaded DEV host measured over 400 pages/s. The alert value is the ratio to the exceeded limit. Over the 7 days ending 2026-12-21, major faults alone passed 50/s in about 41% of minutes on the DEV host and 500/s in under 1%, and never crossed their limit without swap-in crossing its own, so a noisy alert points at real swapping. Supabase host metrics carry `supabase_project_ref` and not `deployment_environment_name`. No data is `Ok`, so a wrong selector never fires; run the generated expression in Grafana before you apply the rule.
- **Cold starts**: Panel `30` counts events with `instance_first_request` and shows p50 and p95 `instance_startup_ms`. It stays empty until the deployed release reports these fields.
