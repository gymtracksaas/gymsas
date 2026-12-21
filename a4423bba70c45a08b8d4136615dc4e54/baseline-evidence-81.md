# Wave 0 Baseline Evidence — Issue #81 (PERF-20)

**Repository:** `trackgym101/gymsas`
**Issue:** #81 (Wave 0) — Reproducible Vercel Usage & matched browser journey baseline
**Parent master task:** #80
**Prepared by:** implementation sub-agent (read-only evidence capture)
**Prepared at (UTC):** 2026-12-02T21:37:22Z
**Environment of capture:** Linux host `openclaw`, user `ubuntu` (agent VM)

---

## 0. Source / deployment provenance (verified vs. historical)

| Observation | Value | Status |
|---|---|---|
| Current `origin/develop` HEAD | `a789e35a29586255da9596943c3481c679b8c187` | **Verified live** (this capture) |
| Discovery-issue pinned SHA `97a5b68` | `97a5b68` (Merge branch `fix/78-staff-cash-language`) | **Historical observation** — ancestor of current develop (verified via `git merge-base --is-ancestor`) |
| Replayed old SHA `97a5b68` on a fresh deploy? | **No** | Not claimed. Only metrics sampled from whatever DEV currently serves. |
| PROD observed SHA (from #80) | `dfa1294` | Historical observation (parent issue); not re-verified here (no PROD operations) |
| Branch for this evidence | `t3/matched-performance-baseline` (worktree) | Existing prepared worktree; no repo change made |

**Important:** `origin/develop` advanced beyond the discovery SHA `97a5b68` to `a789e35` (adds `fix/78` + `ci/feature-validation-speed`). Any DEV sample taken now reflects `a789e35`-era code, not a pinned `97a5b68` replay. Historical discovery numbers (45 completions, 57 outer DB transactions, etc.) are quoted from #80 and are **not** re-measured here.

---

## 1. Tooling & access verification (read-only)

| Check | Result |
|---|---|
| `hostname` / user | `openclaw` / `ubuntu` (matches VM guide) |
| `/home/ubuntu/.local/bin/heavy` | present, executable |
| `gcx` | v1.9.1, context `gymtrack` authenticated, 12 data sources, online |
| `vercel` CLI | v59.17.0, logged in as `mortaki0` |
| `glab` | v1.120.0 |
| Node / pnpm | v24.18.0 / 8.15.5 (per env) |
| `.env.dev` / `.env.local` | **Not present** in worktree or other local checkouts → shared Supabase DEV path (path 4 in testing.md) is **blocked** |
| Hosted DEV browser journeys | **Not run** (no DEV credentials; no hosted load test authorized) |

### Vercel access finding (owner-only gap)

- `vercel teams ls` returns only `egas-projects-4fb87621` ("ega's projects"). The Gymtrack team `gym-track3` referenced in #81/#80 is **not a member team of this CLI identity**.
- `vercel projects ls` under the current scope lists only EGA projects; **no `gymtrack-*` project is visible**.
- Therefore Vercel Usage counters for `gym-track3` (team ID, project IDs, plan, metric, UTC window) **cannot be captured from this environment**. They remain an **owner-only step** (see §7).

Declared deployment configuration (from repo, both projects):
- `apps/web/vercel.json`: regions `["fra1"]`, git deploy disabled on `main`.
- `apps/api/vercel.json`: regions `["fra1"]`, git deploy disabled on `main`.
- #80 notes PROD web metadata reports `dub1` vs PROD API `fra1` — a region mismatch to confirm during hosted acceptance (out of scope here; no PROD ops).

---

## 2. Grafana DEV metrics snapshot (read-only, UTC window)

Capture window: **2026-12-02T20:37:22Z → 2026-12-02T21:37:22Z** (1 h, ending at capture time). Extended 24 h aggregates also recorded where the 1 h window was empty.

Data source UID: `grafanacloud-prom` (PromQL). Environment label: `deployment_environment_name="development"`, `service_name="gymtrack-api"`.

### 2.1 HTTP request counts by route (24 h increase)

| Route (GET) | 24 h increase |
|---|---|
| `/v1/me/context` | 31.41 |
| `/membership-deadlines` | 3.33 |
| `/dashboard-overview` | 1.20 |
| `/payments/summary` | 1.14 |
| `/v1/admin/organizations/summary` | 1.10 |
| `/health/database`, `/health`, `/members`, `/memberships`, `/staff`, `/staff-roles`, `/v1/me/onboarding`, `/admin/applications` | 0 |

### 2.2 Latency (24 h, all routes)

- p50: **0.293 s**
- p95: **1.833 s**

### 2.3 DB transaction counts (24 h)

| `db_operation_name` | outcome | count |
|---|---|---|
| `identity_read` | ok | 107.21 |

Only `identity_read` series present in this window; other operation names (`identity_write`, `anonymous_write`) did not emit in the sampled 24 h.

### 2.4 Signals blocked (consistent with prior baseline §8)

| Signal | Verdict | Evidence |
|---|---|---|
| Loki logs (`grafanacloud-logs`) | **BLOCKED** | Label discovery returned no labels; stream query `{service_name="gymtrack-api",deployment_environment_name="development"}` returned empty result. |
| Tempo traces (`grafanacloud-traces`) | **BLOCKED** | Resource scope discovery returned empty; `{ }` query over 1 h returned 0 traces. |
| Pyroscope profiles | Not checked this pass (prior baseline: blocked). |
| Vercel Usage (`gym-track3`) | **BLOCKED / owner-only** | CLI identity lacks team membership. |

Consequence for AC3: Loki completion logs (with `db_transactions`, `db_repeated_transactions`, sampled `trace_id`) and sampled traces **cannot** be replayed from this environment. The protocol below defines how the owner captures them; this artifact records the metrics that *are* available and marks the rest blocked.

---

## 3. Matched replay protocol (defined for slices; not yet executed)

This protocol is the reproducible baseline method referenced by #81 AC1–AC4 and consumed by Waves 1–3 slices (#53, #82–#92). It is **not** a one-off ticket report; it is the standing method.

### 3.1 Conditions to record (AC1)

For every affected journey, record in one artifact:
- **Web deployment ID + SHA** and **API deployment ID + SHA** (from Vercel; owner-only for `gym-track3`).
- **Fixture & role**: synthetic account, organization, site(s), data volume (member/plan/payment counts).
- **Browser geography**: probe region + API region (`fra1` declared).
- **Cache/auth state**: cold browser (fresh profile, no cache), cold function (first request after idle/deploy), warm.
- **Repetitions**: `n` per condition (recommended `n=10` cold, `n=20` warm), plus failure count.
- **Request artifacts (redacted)**: HAR/trace exports with secrets, tokens, PII, and financial details removed; only route templates, status classes, timings, and counts retained.

### 3.2 User milestones & metrics (AC2)

Distinguish **cold browser**, **cold function**, **started / completed / aborted** requests, and **browser vs. upstream API traffic**.

| Journey | Milestones (median + range) |
|---|---|
| Sign-in | `/v1/me/context` TTFB; first useful widget (dashboard) time; settled (all initial widgets) |
| Dashboard | First useful widget; each widget (`upcoming`, `expired`, `cash_summary`); fully settled |
| Text filtering (`LiveFilterForm`) | Keystroke → debounce fire; request started/completed/aborted counts; settled results; aborted-request ratio |
| Payments | Ledger first row; `GET /payments` total; settled (including `GET /staff` lazy-lookup cost today) |

Browser milestones come from Playwright/Performance API timings; upstream API milestones come from Grafana Loki completion logs (`http.server.request.completed`: `duration_seconds`, `db_transactions`, `db_repeated_transactions`, sampled `trace_id`). Sampled traces (Tempo) attribute the residual to scope binding / SQL / driver / mapping.

### 3.3 Telemetry & Usage (AC3)

- **DB counters**: Loki completion logs (`db_transactions`, `db_repeated_transactions`) + `gymtrack_db_transaction_count_total` / `gymtrack_db_transaction_duration_seconds_*` (Prometheus) by `db_operation_name` and outcome.
- **Attribution**: sampled traces (Tempo) for slow routes (`GET /payments`, `GET /dashboard-overview`, `GET /v1/me/context`).
- **Vercel Usage**: recorded by verified **team ID**, **project ID**, **plan**, **metric**, and **UTC window** from https://vercel.com/gym-track3/~/usage. CLI `vercel usage` returns `404 costs_not_found` (verified gap in #81) → must be captured in the dashboard, not CLI. Mark any unavailable counter explicitly.

### 3.4 Timing & linkage (AC4)

- Each affected slice baseline must be captured **before** its first affected deploy.
- Baseline artifact linked in #80 (this artifact + future slice artifacts).
- Re-run the identical protocol on the post-deploy build to compute per-slice deltas; never claim combined deltas until #81/#82/#85 verify attribution.

---

## 4. AC-by-AC evidence & gap table

| AC | Evidence captured | Gap / blocker |
|---|---|---|
| AC1 Record deployment IDs/SHAs, fixture & role, geography, cache/auth state, repetitions, failures (redacted artifacts) | Partial: repo-declared regions (`fra1`); worktree/develop SHAs; protocol defined. | Vercel deployment IDs/SHAs for `gym-track3` web+API **not captured** (CLI lacks team access) → owner-only. Fixture/role/geography/repetitions **not executed** (no DEV credentials; no hosted load test authorized). |
| AC2 Median + range for milestones; distinguish cold browser/cold function/started/completed/aborted; browser vs upstream API | Protocol defined (§3.2). Grafana p50/p95 (1.833 s p95, 0.293 s p50) and route counts captured. | No browser-run timings captured this pass (no DEV auth). Loki completion-log milestones blocked (Loki empty). |
| AC3 Loki DB counters + sampled traces; Vercel Usage by team/project/plan/metric/UTC window (mark unavailable) | Prometheus: route counts, p50/p95, DB tx counts (identity_read 107.21/24 h). Unavailable counters explicitly marked (§2.4). | Loki/Tempo blocked. Vercel Usage owner-only. |
| AC4 Baseline before first affected deploy; linked in #80 | This artifact is the Wave 0 baseline protocol + first evidence pass; to be attached to #81 and referenced by #80. | Per-slice baselines for #53/#82–#92 must be captured by their owners before their deploys. |

---

## 5. Redacted Grafana evidence (verbatim query shapes, no secrets)

- `count by (service_name, deployment_environment_name) (present_over_time(gymtrack_http_server_request_count_total[24h]))` → DEV `gymtrack-api` present (42 series).
- `sum by (http_route, http_request_method) (increase(gymtrack_http_server_request_count_total{deployment_environment_name="development"}[24h]))` → table in §2.1.
- `histogram_quantile(0.95/0.50, sum by (le) (rate(http_server_request_duration_seconds_bucket{deployment_environment_name="development"}[24h])))` → p95 1.833 s, p50 0.293 s.
- `sum by (db_operation_name, gymtrack_db_outcome) (increase(gymtrack_db_transaction_count_total{deployment_environment_name="development"}[24h]))` → identity_read/ok 107.21.
- Loki: `{service_name="gymtrack-api",deployment_environment_name="development"}` (1 h) → empty.
- Tempo: `{ }` (1 h) → 0 traces.

No credentials, tokens, PII, or financial data are included. Grafana Explore links with sensitive query values are intentionally omitted.

---

## 6. Commands run (summary)

```
hostname; whoami; pwd
git fetch origin; git rev-parse origin/develop
glab issue view 81 -c; glab issue view 80 -c
gcx config check --context gymtrack
gcx --context gymtrack datasources list --json uid,type
gcx --context gymtrack metrics query -d grafanacloud-prom 'count by (...) (present_over_time(...[24h]))'
gcx --context gymtrack metrics query -d grafanacloud-prom 'sum by (http_route, http_request_method) (increase(...[24h]))'
gcx --context gymtrack metrics query -d grafanacloud-prom 'histogram_quantile(0.95/0.50, sum by (le) (rate(http_server_request_duration_seconds_bucket{...}[24h])))'
gcx --context gymtrack metrics query -d grafanacloud-prom 'sum by (db_operation_name, gymtrack_db_outcome) (increase(gymtrack_db_transaction_count_total{...}[24h]))'
gcx --context gymtrack logs labels -d grafanacloud-logs
gcx --context gymtrack logs query -d grafanacloud-logs '{service_name="gymtrack-api",deployment_environment_name="development"}' --since 1h --limit 5
gcx --context gymtrack traces labels -d grafanacloud-traces --scope resource
gcx --context gymtrack traces query -d grafanacloud-traces '{ }' --since 1h --limit 5
vercel whoami; vercel teams ls; vercel projects ls
```

---

## 7. Remaining owner steps (not performed — authority/scope)

1. **Vercel Usage capture (owner-only):** open https://vercel.com/gym-track3/~/usage, record team ID, project IDs (web + API), plan, each metric, and the UTC window for the baseline; attach screenshot/export (redacted) to #81. CLI `vercel usage` is known to return `404 costs_not_found`.
2. **DEV credentials:** provision/verify `.env.dev` (never commit) to unblock shared Supabase DEV path (testing.md path 4) for authenticated browser runs.
3. **Hosted browser baseline:** run the §3 protocol against DEV (cold/warm, n=10/20) for sign-in, dashboard, text filtering, Payments; record HAR/Playwright traces (redacted) and attach to #81.
4. **Loki/Tempo re-check:** once ingestion resumes, capture `http.server.request.completed` completion logs (duration, db_transactions, db_repeated_transactions, sampled trace_id) and slow-route traces for attribution.
5. **Per-slice baselines:** before each of #53, #82–#92 first affected deploy, capture a matched baseline and link in #80.
6. **PROD region diagnosis (#92):** confirm web `dub1` vs API `fra1` metadata discrepancy (read-only, owner-authorized).

---

## 8. Disposition

- **Evidence-only delivery** per #81 completion boundary: this artifact is intended to be attached to #81 and referenced by #80. No repository code or docs changed; no MR opened.
- No secrets, tokens, PII, or financial data included.
- Final disposition/master updates reserved to the orchestrator.
