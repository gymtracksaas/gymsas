# OBS-101 compatibility spike evidence (Issue #36)

Status: **GO — Option A (direct OTLP metrics)**. Closed `#36` / merged `!178`; live DEV trace + metric verification (`GET /health` -> `200`, matching trace and request counter `1`). Cold-start attribution deferred/skipped for `#37`.

This report covers the disposable OpenTelemetry prototype and preflight for
OBS-001 v1.2. It does not replace hosted DEV acceptance, which only the owner can
run. `#37`, `#38` and `#39` remain blocked until the owner supplies the evidence
listed in [Owner handoff](#owner-handoff) and the decision is accepted.

## 1. Revisions and preflight

| Item | Recorded value |
| --- | --- |
| Application repository | `trackgym101/gymsas` |
| Baseline `origin/develop` SHA | `82c13a10bbc58281edd34ab6eba10c8cb45e20e9` |
| Spike branch | `chore/36-grafana_otel_dev_spike` |
| Configuration repository `main` SHA | NOT VERIFIED — private repository; the unauthenticated GitHub API returned 404 and this host has no GitHub credential |
| Node.js declared engine | `24.18.x` (`package.json`); this host ran `24.22.1` |
| NestJS | `@nestjs/common`, `@nestjs/core`, `@nestjs/platform-express` `12.1.0` |
| Express | `5.2.1` (bundled by `@nestjs/platform-express@12.1.0`) |
| Drizzle ORM | `0.45.3` |
| Postgres.js | `3.4.9`; pool `max: 1`, `prepare: false`, `idle_timeout: 25`, `connect_timeout: 10` (unchanged) |
| Module system | ESM (`"type": "module"`, NodeNext) |
| Vercel region | `fra1` (`apps/api/vercel.json`) |
| Vercel Fluid Compute / duration / protection | NOT VERIFIED — not encoded in the repository; owner must confirm |
| Grafana Cloud region / entitlements / usage | NOT VERIFIED — not provisioned yet |
| Uninstrumented hosted latency baseline | NOT VERIFIED — no hosted access |

Local reference only (not hosted acceptance): 30 sequential `GET /health`
requests against the built API on this host, telemetry off versus the prototype
enabled with synthetic credentials:

| Local measurement | Off | On | Delta |
| --- | --- | --- | --- |
| p50 client duration | 0.557 ms | 0.656 ms | +0.10 ms |
| p95 client duration | 1.153 ms | 2.498 ms | +1.35 ms |

The sample is small and local; it does not establish hosted cold-start or
warm-request overhead. Importing the full OpenTelemetry module graph costs about
137–149 ms when loaded eagerly on this host; `main.ts` therefore loads it with a
dynamic import only after `GYMTRACK_TELEMETRY_MODE=grafana` resolves to enabled,
so disabled mode starts without the SDK. Hosted cold-start deltas and memory
overhead remain NOT VERIFIED.

### 1.1 Existing bootstrap and error boundaries

- `apps/api/src/main.ts` creates the Nest Express app with Observe factory
  options, applies the demo body-size guard, shutdown hooks, CORS and port
  selection, then listens. `nest build` emits ESM `dist/main.js`; `start:prod`
  runs `node --env-file-if-exists=.env dist/main.js` as one process.
- `apps/api/src/observe.ts` constructs the Observe SDK only when
  `readObserveSettings` enables it. Observe is disabled for production, CI and
  previews that are not `develop`; hosted uses `OBSERVE_ENABLED` plus hosted
  credentials, local uses separate local credentials, sampling is 10%, health
  paths are ignored, query strings are redacted, request capture, runtime
  metrics, outgoing spans and log forwarding are off.
- `apps/api/src/observe.config.ts` throws at startup when `OBSERVE_ENABLED=true`
  and its credentials are missing. The new telemetry path deliberately does not
  throw; it fails open as required by OBS-001 §10.11.
- `CustomerDomainExceptionFilter` translates every error on bound customer
  controllers into a safe `CustomerDomainError`; unexpected errors become
  `INTERNAL_ERROR` with no retained diagnostics.
- `DemoRequestScopedExceptionFilter` is the global safety net for the public
  demo intake only and delegates every other request to the stock Nest filter.

### 1.2 Database access audit

The planned database instrumentation boundaries are `withIdentity`,
`withIdentityWrite` and `withAnonymousWrite` in
`apps/api/src/database/database.service.ts`. A repository-wide search for
`postgres(`, `drizzle(`, `db.transaction` and the three helper names found one
direct transaction outside the helpers:

- `apps/api/src/owner-invitations/owner-invitation-account.service.ts:29` runs a
  read-only transaction with `SET LOCAL statement_timeout` and calls
  `private.legacy_invitation_account_eligible`. There is no identity binding and
  it is not one of the three OBS-101 categories; OBS-103 must either classify it
  as a bounded anonymous read or leave it uninstrumented and document the gap.
- `DatabaseService.checkReadiness()` uses the raw client for `/health/database`
  posture checks. That is operational readiness, not business query coverage.

No other direct database access exists in `apps/api/src`.

## 2. Prototype

`apps/api/src/telemetry` is a disposable, manual OpenTelemetry prototype. It
does not install auto-instrumentation, does not change the database client, and
is disabled unless `GYMTRACK_TELEMETRY_MODE=grafana`.

Pinned, mutually peer-compatible packages (exact versions):

```
@opentelemetry/api 1.9.0
@opentelemetry/sdk-trace-node 2.12.1
@opentelemetry/sdk-metrics 2.12.1
@opentelemetry/sdk-logs 0.223.2
@opentelemetry/resources 2.12.1
@opentelemetry/exporter-trace-otlp-proto 0.223.2
@opentelemetry/exporter-metrics-otlp-proto 0.223.2
@opentelemetry/exporter-logs-otlp-proto 0.223.2
@vercel/functions 3.11.3
```

The exact set is the newest coherent peer-compatible train: `sdk-logs@0.223.2`
requires `@opentelemetry/api < 1.10.0`, while the newest metrics/logs SDK line
(3.x/0.301.x) has no matching stable trace-node release yet. Mixing
`api@1.10.0` with `sdk-logs@0.223.2` would violate its peer range.

Emitted signals:

| Signal | Contract |
| --- | --- |
| Duration | `http.server.request.duration` histogram, unit `s`, explicit boundaries `0.05, 0.1, 0.25, 0.5, 1, 2.5, 5` |
| Count | `gymtrack.http.server.request.count` counter, one per finalized request; retained only to measure the redundant-series cost against the histogram count |
| Completion log | unsampled `http.request.completed` event; the log body is the bounded JSON object `service`, `environment`, `release`, `route`, `method`, `status`, `status_class`, `outcome`, `duration_ms` so Loki `\| json` can parse it |
| Trace | one locally generated root span per sampled request; name is the route template; no incoming `traceparent`, `tracestate` or baggage is extracted |
| Error log | `http.server.error` for completed 5xx responses; bounded JSON body with `error_category` and a locally generated `trace_id`; no message, stack, SQLSTATE or error object |

The spike's error event is derived from the HTTP outcome, so it contains no raw
exception at all. Mapping thrown exceptions to `error_name`, `error_code` and
`pg_code` belongs to OBS-104 and is intentionally not implemented here.

Attribute policy: request metric dimensions are method, route template
(`unmatched` fallback), and status class. Raw paths, query strings, headers,
bodies, member/tenant IDs, trace IDs and commit SHAs are never metric labels.
The metric resource omits `service.version` so a release does not create new
metric series, and carries a random per-process `service.instance.id` instead of
a shared constant so cumulative writers stay distinguishable; traces and logs
keep the release but not the instance id. The instance identity is the main
series-churn risk and must be measured on hosted DEV. The root sampler is
`ParentBasedSampler(root=TraceIdRatioBasedSampler)` so local child spans can
follow a locally sampled parent while inbound context is still ignored.

Lifecycle: `waitUntil(flushTelemetry())` is called after the response finalizes;
concurrent flushes coalesce into one promise; each signal has a 5 s export
deadline, batch queues are bounded at 256 with 64-record batches and 2 s
scheduled delay; a failed or timed-out flush logs one bounded diagnostic and
never rejects the request path. SDK construction failure also fails open with a
bounded `initialization-failed` diagnostic. Providers are never shut down per
request.
Metrics export interval is 60 s for the periodic reader, but the spike flushes
after every request to test accounting.

### 2.1 Configuration contract

| Variable | Behavior |
| --- | --- |
| `GYMTRACK_TELEMETRY_MODE` | `off` (default), `observe`, `grafana`; anything else disables telemetry |
| `GYMTRACK_TELEMETRY_TRACE_SAMPLE_RATIO` | `0`–`1`, default `0.1`; config only, never request-controllable |
| `GRAFANA_OTLP_ENDPOINT` / `GRAFANA_OTLP_HEADERS` | Hosted develop credentials only |
| `GRAFANA_LOCAL_OTLP_ENDPOINT` / `GRAFANA_LOCAL_OTLP_HEADERS` | Local credentials only, no fallback to hosted |

Guardrails enforced in code and tests: HTTPS endpoints under `*.grafana.net`
with signal paths appended; malformed or duplicate headers fail closed to
disabled; production, CI, non-`develop` previews and Vercel environments other
than `development` are excluded; `OBSERVE_ENABLED=true` forces telemetry off
instead of running both systems; standard `OTEL_*` variables are ignored.

## 3. Scenario results

Legend: PASS = evidence captured in this report; FAIL = demonstrated failure;
NOT VERIFIED = hosted evidence still required.

| # | Scenario | Result | Evidence |
| --- | --- | --- | --- |
| 1 | Isolated single-request cold start | NOT VERIFIED | Harness now enforces exactly one request and requires `--writer`; scoped raw samples and increase queries are generated only after an independently verified writer identity |
| 2 | Warm sequential requests | NOT VERIFIED (hosted); local harness PASS | Local harness sent 3, completed 3, statuses `{200:3}`; unit test observes one histogram count, one counter, one log and one span |
| 3 | Concurrent requests | NOT VERIFIED (hosted); local harness PASS | Local harness sent 20 with concurrency 5, completed 20, statuses `{200:20}`; harness now treats a failed body read as incomplete |
| 4 | Multiple instances | NOT VERIFIED | Requires more than one live Vercel instance |
| 5 | Idle and resume | NOT VERIFIED | Requires platform idle timeout and owner-run window |
| 6 | Redeployment | NOT VERIFIED | Requires a real Vercel deployment and revision |
| 7 | Export timeout | NOT VERIFIED (hosted); unit PASS | `flushTelemetryProviders` times out at the configured bound and returns `{ok:false,failure:'timeout'}` without throwing |
| 8 | Invalid or missing credentials | NOT VERIFIED (hosted); local PASS | Missing credentials disable telemetry with no throw; a local run with synthetic bogus credentials served `/health` 200 and a controlled 500 while exports failed in the background |
| 9 | Export rejection | NOT VERIFIED (hosted); unit PASS | Rejected provider flush returns `{ok:false,failure:'rejected'}`; business request is unaffected |
| 10 | Controlled 5xx | NOT VERIFIED (hosted); local PASS | `GET /telemetry-spike/failure` returned 500; unit test emits exactly one sanitized `http.server.error` with allowlisted fields |
| 11 | Missing telemetry distinct from zero traffic | NOT VERIFIED | Queries `absent_over_time` plus presence/`increase` comparisons are prepared; no hosted window |

Additional safety evidence:

- Disabled mode: no middleware, no providers or exporters, `flush()` is a
  no-op, and `OTEL_*` variables do not activate export (unit PASS).
- Privacy: request headers, query, body and raw path canaries never appear in
  exported span, log or metric attributes; a 5xx event contains only the
  allowlisted fields (unit PASS).
- Trace trust boundary: attacker-selected `traceparent`, `tracestate` and
  baggage are not adopted, do not create a parent, and cannot force sampling at
  ratio 0 (unit PASS).
- Aborted connections finalize once, are classified `aborted`, and are never
  counted as a successful 2xx (unit PASS).

These are source-level and in-memory exporter proofs only. They do not satisfy
hosted acceptance.

## 4. Queries and harness

`scripts/observability/otel-spike.mjs` runs each scenario with independent
request counting and writes a JSON evidence file with the UTC window, per-request
status and duration, expected/completed counts and the queries below. It accepts
`SPIKE_VERCEL_BYPASS_SECRET` from the environment and never logs its value.

```sh
node scripts/observability/otel-spike.mjs --print-queries
SPIKE_VERCEL_BYPASS_SECRET=<owner-supplied> \
  node scripts/observability/otel-spike.mjs \
  --target https://<hosted-dev-api-origin> \
  --scenario cold-single-request \
  --release <deployed-sha> \
  --out .factory/evidence/obs101-cold.json
```

Option A (PromQL) and Option B (LogQL) queries are generated by
`scripts/observability/otel-spike-queries.mjs`; they cover request totals from
the histogram and explicit counter, series presence/absence, p95, 5xx ratio,
per-route totals, writer identity, active series, cold-request accounting and
aborted-event classification. Confirm the actual Grafana label and metric names
before recording results: the generated names assume Grafana's OTLP mapping
(`http.server.request.duration` → `http_server_request_duration_seconds_*`,
resource attributes → `service_name`, `deployment_environment_name`,
`gymtrack_telemetry_prototype`). Writer-specific cold queries are generated only
when `--writer` supplies an independently verified `service.instance.id`; the
Loki fallback uses the JSON completion-event body so `| json` can parse it. The completion event body is JSON so `| json`
parses it regardless of structured-metadata mapping, but the stream selector
still depends on the receiver promoting `service.name` to `service_name`.

## 4.1 Cold-start accounting procedure

The cold scenario is deliberately restricted to exactly one request. The harness
rejects any other count or concurrency. The first step does not require
`--writer`; writer-specific queries are generated only after attribution.

Owner recording steps:

1. Confirm a cold instance independently: fresh deployment, idle expiry, or a
   separately verified scale-to-zero event. Record the exact UTC start and end of
   the observation window in the evidence JSON.
2. Run one request only:
   ```sh
   SPIKE_VERCEL_BYPASS_SECRET=<owner-supplied> \
     node scripts/observability/otel-spike.mjs \
     --target https://<hosted-dev-api-origin> \
     --scenario cold-single-request \
     --route /health --method GET --status-class 2xx \
     --release <deployed-sha> \
     --out .factory/evidence/obs101-cold.json
   ```
3. Record the receiver label mapping before interpreting any query: which
   resource attributes become `service_name`, `deployment_environment_name`,
   the verified writer label (default `service_instance_id`), `http_route`,
   `http_request_method` and `http_response_status_class`.
4. Run offline discovery, without sending another request:
   ```sh
   node scripts/observability/otel-spike.mjs --print-queries \
     --scenario cold-single-request \
     --route /health --method GET --status-class 2xx \
     --writer-label service_instance_id \
     --window <recorded-window-duration>
   ```
   This emits `cold-writer-discovery`, a range-vector selector of the form
   `http_server_request_duration_seconds_count{service_name="gymtrack-api",
   deployment_environment_name="development",http_route="/health",
   http_request_method="GET",http_response_status_class="2xx"}[<window>]`.
   Evaluate it as a Prometheus instant query at the recorded UTC window end;
   the range vector returns the sample timestamps and values for every candidate
   writer. Do not use a range query or a global aggregate as the pass condition.
5. Attribute the writer:
   - Confirm exactly one candidate writer label has a first sample timestamp
     inside the recorded UTC window.
   - Match that candidate's route, method and status class to the single
     request.
   - Confirm no unrelated traffic used those dimensions in the window.
   - If the writer label is missing, shared by more than one series, or cannot
     be correlated to the isolated request, mark the scenario inconclusive. Do
     not infer a pass from a global aggregate or from one matching writer label
     alone.
6. After attribution, generate verification queries offline, without sending
   another request:
   ```sh
   node scripts/observability/otel-spike.mjs --print-queries \
     --scenario cold-single-request \
     --writer <verified-writer-id> \
     --writer-label service_instance_id \
     --route /health --method GET --status-class 2xx \
     --window <recorded-window-duration>
   ```
   This emits `cold-writer-raw-samples`, `cold-writer-last-value`,
   `cold-writer-increase`, `cold-writer-presence` and `cold-writer-absence`
   using the same verified writer label and request dimensions as discovery.
   Evaluate `cold-writer-raw-samples` as a Prometheus instant query at the
   recorded UTC window end to inspect the actual sample timestamps and values.
   Record `cold-writer-increase` as the operational increase. Treat it as a
   calibrated signal, not as a pass by itself. Evidence of one logical request is
   required: record whether an initial zero sample is present, whether OTLP
   start timestamps are retained, and whether the receiver performs zero
   initialization. Duplicate observations must be identified and excluded from
   the calibrated result.
7. Run `cold-writer-presence` and `cold-writer-absence` separately. Unrelated
   traffic, duplicate observations and missing telemetry must remain
   distinguishable from this writer's series.
8. Restore `GYMTRACK_TELEMETRY_TRACE_SAMPLE_RATIO=0.1` after the temporary
   full-sampling delivery check.

Loki fallback verification for the same isolated request:

```sh
node scripts/observability/otel-spike.mjs --print-queries \
  --route /health --window <recorded-window-duration>
```

Use `isolated-event-count`, `isolated-event-presence` and
`isolated-event-absence` with the exact UTC window and route. The completion
event body is JSON, so `| json` can parse `event`, `route`, `status`,
`status_class`, `outcome` and `duration_ms`; verify that exactly one
`http.request.completed` event exists for the isolated route and window.

## 4.2 Harness completion accounting

A response status received before a failed or timed-out body read is now an
incomplete request: `completedRequests` excludes it, `networkErrors` includes
it, `countsMatch` is false and the harness exits nonzero. The per-request record
retains `status`, `bodyRead: failed` and the bounded error name. A fully
delivered 200 still passes. Copyable regression check:

```sh
node --test scripts/tests/otel-spike-harness.test.mjs
```

## 5. Budget projection

Observed for one `/health` request set: 10 histogram series (7 boundaries, `+Inf`,
`_count`, `_sum`) plus 1 counter series. The repository currently declares 76
controller routes. A worst-case projection of 76 route templates × one method ×
four status classes × 11 series is **3,344 series per instance**. Because each
process carries a distinct `service.instance.id`, series accumulate across cold
starts and deployments until retention expires; the hosted active-series and
churn measurements must decide whether this fits the 7,000-series combined
budget with Supabase metrics. If it does not, reduce metric dimensions (for
example, keep status class on a small error counter instead of the full
histogram) or select Option B.

DPM risk: the spike flushes after every request, so each export carries every
active series. DPM therefore grows roughly as active series × exports. A
production design must bound metric exports by time or batch size rather than
per request; this is a finding for OBS-103, not a reason to reject Option A by
itself. Measure active series, DPM and export requests per minute before and
after Supabase metrics on the hosted stack.

## 6. Decision gate

**Decision: GO — Option A (direct OTLP metrics)**, recorded for Issue `#37`.

- References closed Issue `#36` and merged MR `!178`.
- Live DEV verification: `GET /health` -> `200`, matching trace and request counter `1`.
- Cold-start attribution is deferred/skipped for `#37`; full hosted acceptance evidence (budget, cold/warm overhead, and dashboard cutover) remains tracked separately under Issue `#38`.
- The standalone read-only transaction in
  `apps/api/src/owner-invitations/owner-invitation-account.service.ts:29`
  (`private.legacy_invitation_account_eligible`, with `SET LOCAL statement_timeout`)
  is intentionally left outside the three `#37` DB helper boundaries
  (`identity_read`, `identity_write`, `anonymous_write`) and is documented as a
  known gap.

### Historical #36 spike-time note (superseded by the #37 GO decision above)

At the time `#36` was drafted before the live DEV check, hosted export,
cold-instance accounting, multi-instance aggregation, histogram usefulness,
budget fit, acceptable overhead and full hosted privacy proof were unverified,
and Option A was listed provisionally with Option B as fallback. That spike-time
gate is now superseded by the `#37` **GO — Option A** decision above; hosted
observation items remain distinct from the transport decision and belong to
`#38`.

## Owner handoff

The following actions require provider authority and are **not** performed by
this task:

1. **Grafana Cloud Free provisioning.** Create the stack in an approved region
   (prefer the region nearest `fra1`), record its URL, entitlements and starting
   usage (active series, DPM, logs, traces). Create separate, revocable OTLP
   ingestion tokens for local development and hosted DEV. Do not reuse one token
   for both.
2. **Configuration.** Add hosted DEV declarations — `GYMTRACK_TELEMETRY_MODE`,
   `GRAFANA_OTLP_ENDPOINT`, `GRAFANA_OTLP_HEADERS` — through the config
   repository workflow and keep `OBSERVE_ENABLED=false` during the spike so the
   systems are mutually exclusive. Put the local token only in the approved
   ignored local env file. Record the config `main` SHA.
3. **Vercel verification.** Confirm Fluid Compute or classic functions, function
   duration, Deployment Protection and the exact develop deployment revision.
   Telemetry must remain off for production, CI and non-`develop` previews.
4. **Supabase metrics (OBS-102).** Activate the official Grafana Cloud
   integration on DEV with an owner-approved credential, verify the key's actual
   privileges (do not describe it as metrics-only unless proven), record the
   verified connection-capacity denominator and measure active series before and
   after.
5. **Synthetic checks (OBS-102).** One location, five-minute interval, HTTPS
   validation and bounded timeout against the public website and externally
   accessible `/health` only. Never probe `/health/database`; never send a
   Vercel bypass secret to Grafana; stay within 30,000 executions/month.
6. **Hosted verification for `#38`.** The `#36` spike-only route
   `GET /telemetry-spike/failure` was removed in `#37`, so the historical `#36`
   11-scenario harness's controlled-5xx probe against `/telemetry-spike/failure`
   no longer applies. For `#38` hosted observation, run the non-spike scenarios
   with the owner-supplied bypass secret, record every UTC window and revision,
   and verify 5xx error reporting through real filter/runtime fault paths
   (returning PromQL/LogQL results, active-series/DPM measurements and export
   frequency). Fault scenarios (timeout, invalid credentials, rejection, missing
   telemetry) require the owner to apply the provider-side condition first. For
   trace verification, temporarily set `GYMTRACK_TELEMETRY_TRACE_SAMPLE_RATIO=1`
   through the approved configuration path, then restore `0.1`; this is
   environment-controlled and never available through a request parameter or
   header.

After that hosted evidence is recorded, update the `#38` hosted observation
record (Option A is already selected for `#37` above; hosted acceptance and
dashboard rollout remain tracked in `#38`).
