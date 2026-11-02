# CircleCI performance audit

**Status:** proposed; no pipeline, service or repository setting has been changed.

**Baseline:** `trackgym101/gymsas`, `origin/develop` at `d0ecb46862566f8e4316d3a6f58cfd624f3f1008` (2026-10-30).

**Audit date:** 2026-11-02.

**Scope:** the application repository's CircleCI validation only. GitLab is the source host; GitHub Actions remains out of scope because it owns only the separate configuration repository.

## 1. Executive summary

The pipeline is not slow because of queueing or checkout. It is slow because almost all validation runs serially inside one `small` (1 vCPU, 2 GB) executor:

- The successful workflow median is **328.97 s** (p90 **349.67 s**) over 17 successful runs, of which `application-validation` is **~99%** of wall time. The all-20 median is **319.1 s**; the 3 failed runs pull that figure down.
- Inside that job, `pnpm check` takes **271.49 s** (median, n=19; one application job failed before that step). It is **~85.7%** of the 316.65 s median application job. In the representative run #318 it was 267.8 s of a 326 s job. It chains web lint/typecheck/test/build, API lint/typecheck/unit/e2e/build, then delivery tests.
- The executor is CPU-saturated: median CPU is **99%** for application, **92%** for database and **88%** for candidate-catalog; median RAM is **47%**, **51%** and **22%**, but application RAM peaks at **98%**. This is primarily a one-core CPU bottleneck, not proof that memory is unused.
- `database-validation` (median **213.9 s**) runs in parallel today, but becomes the critical path once application work is split.
- The branch-scoped pnpm cache hits only 11/20 application and database jobs, so misses are 9/20 (about **45%**). A hit costs roughly 6–10 s to restore and 15 s to install; a miss costs about 25 s to install plus 7.8 s to save. Cache and artifact storage account for **2,210 storage credits** in the 30-day export, of which the application job's cache-related share is **1,895**.
- Auto-cancel is **disabled** (`autocancel_builds: false`), so superseded pushes consume compute. Only one job was canceled in 750 recorded jobs; 7 of 112 completed workflows overlapped a newer run on the same branch. The recoverable remaining-work estimate is about **107 credits / 3,738 = ~2.9%** of completed-workflow compute, before cancellation delay and exemptions.

The highest-payoff safe direction is:

1. Split the serial `pnpm check` into independent CircleCI jobs. This is the first change because it is structural and does not depend on a cache or executor change.
2. Correct the cache policy conservatively and measure it: keep the branch component in both trust scopes, add workspace-policy invalidation and 7-day writer retention, and keep a single writer. Cross-branch sharing is deferred until writer trust is established.
3. Right-size only the job that is actually on the critical path. After the split, that is initially `database-validation`, not the application jobs.
4. Add database sharding only if the measured benefit justifies the extra credits.
5. Treat auto-cancel as a **separate, deferred policy decision**. It is not part of the first batch because global auto-cancel also covers `develop` and conflicts with exact-merged-SHA release evidence.

Projected result; the database `medium` item was then tested and disproven in Batch 3:

- Split application, database still `small`: **~200–220 s**, because database remains at ~214 s.
- Split application plus database on `medium`: modeled **~130–170 s**, **tested and disproven (Batch 3)**: the `medium` database job measured **220.6 s** against **216–226 s** on `small` and the change was reverted. No speedup is claimed.
- Optional two database shards: **~150 s modeled**, not promised, and still unverified; Batch 3 disproved `medium` for the database job.

Credit neutrality is modeled and conditional on the storage reduction actually materializing; it is not a measured result.

## 2. Method and data

### 2.1 Sources

| Source | Use |
|---|---|
| CircleCI API v2 pipeline/workflow/job endpoints | Last 20 completed pipelines (#299–#318), workflow wall time, queue time, job durations |
| CircleCI v1.1 job details | Per-step durations, resource class, cache-restore output |
| CircleCI usage export, 2026-10-03 to 2026-11-02 | 750 job records, 310 pipelines, compute and storage credits, CPU/RAM utilization, canceled jobs |
| CircleCI project settings API | `autocancel_builds`, PR-only settings |
| CircleCI pricing and documentation, checked 2026-11-02 | Free-plan limits, `small`/`medium` CPU and credit rates, cache retention |
| GitLab API and project settings | Pipeline success requirement, skipped-pipeline policy, protected branches, external CircleCI status |
| Repository files | `.circleci/config.yml`, `package.json`, app package scripts, Vitest configs, database harness, CI contract tests, runbooks |

No credential value appears in this document. Job output was read through the API only; no hosted DEV/PROD database was contacted.

### 2.2 Sample and limitations

- The 20-pipeline sample is the most recent completed set at audit time. It includes 17 successful and 3 failed runs; failed runs can terminate early and pull the all-run median down.
- Step-level medians use the runs in which the step completed: `pnpm check` and isolated acceptance are therefore **n=19**, not n=20.
- The 30-day usage export contains 310 pipelines and 750 jobs, but only 112 workflows have complete workflow start/stop timestamps in the export. Credit totals are taken from the export; wall-time medians are taken from the 20 recent pipelines.
- `pnpm check` is one CircleCI step. Its internal phases are not individually timed by CircleCI. Web build, web test, API unit, API e2e and delivery durations are read from their own output; the remaining portion is typechecks, lint, API build and pnpm process overhead and is reported as a residual, not attributed without evidence.
- A local 2-vCPU diagnostic was slower than CircleCI and is not used for the projections. Projections are explicitly marked as projections and must be re-measured after each batch.

## 3. Current architecture

### 3.1 Source, trigger and status flow

- Source host: GitLab `trackgym101/gymsas`, integration branch `develop`, release branch `main`.
- CircleCI project: `trackgym-SAAS`, connected through the GitLab push trigger. There is no native GitLab runner work; `.gitlab-ci.yml` sets `workflow: rules: - when: never` and keeps a disabled `external_ci` marker.
- GitLab consumes the CircleCI workflow result as an external status. The project has `only_allow_merge_if_pipeline_succeeds: true` and `allow_merge_on_skipped_pipeline: false`.
- There are no approval rules and no automatic approval controller. Independent review of the exact head remains a manual requirement.
- `main` currently has no `.circleci/config.yml`; the audited configuration is the one on `develop`. A config change reaches `main` only through the normal release path.

### 3.2 Baseline workflows and jobs (before Batch 1)

The graph and job table below describe the measured baseline. Batch 1 replaced `application-validation` with `web-validation`, `api-unit-validation`, `api-e2e-validation`, `delivery-validation` and `validation-gate`; see the optimization plan for the implemented graph.

```mermaid
flowchart TB
  subgraph P[pilot-validation]
    A1[application-validation<br/>small]
    A2[database-validation<br/>small]
    A3[candidate-catalog<br/>small]
  end
  subgraph B[protected-branch-validation]
    B1[application-validation<br/>small]
    B2[database-validation<br/>small]
  end
```

Baseline jobs:

| Job | Image | Resource | Main work |
|---|---|---|---|
| `application-validation` | `node:24.18.0-bookworm` | `small` | checkout, apt `python3-yaml`, corepack/pnpm, pnpm store restore, `pnpm install --frozen-lockfile`, `pnpm check`, migration-history check, cache save |
| `database-validation` | `postgres:17.11-bookworm` | `small` | apt git/ssh/ca-certificates, checkout, install Node 24.18.0 and pnpm, pnpm store restore, frozen install, `scripts/db/test-isolated.sh`, always-store acceptance log |
| `candidate-catalog` | `postgres:17.11-bookworm` | `small` | same database setup, generate candidate catalogs twice, verify them, store catalogs as artifacts; feature branches only |

`pnpm check` is itself a serial chain:

```
check:contract
  -> check:web   (lint -> typecheck -> test -> build)
  -> check:api   (lint -> typecheck -> unit -> e2e -> build)
  -> test:delivery
```

### 3.3 Branch and event routing

| Event | Workflow | Jobs |
|---|---|---|
| GitLab push to a branch other than `develop`/`main` | `pilot-validation` | application, database, candidate-catalog |
| GitLab push to `develop` or `main` | `protected-branch-validation` | application, database |
| Merge-request event | none | none |
| Tag push | none | none |
| API/scheduled event | none | none |

The routing is intentional and tested in `scripts/tests/ci-config.test.mjs`. MR events are excluded to avoid duplicate validation from two service triggers. The previous MR-only experiment produced pipelines with no selected workflow, so branch-push coverage is retained.

### 3.4 Cache, artifacts and settings

- One pnpm-store cache per job, key:
  `pnpm-v2-<scope>-{{ .Branch }}-linux-{{ arch }}-node24.18.0-pnpm11.15.0-{{ checksum "package.json" }}-{{ checksum "pnpm-lock.yaml" }}`.
- `protected` and `untrusted` scopes are separate. Only `application-validation` saves the cache; the database and candidate jobs only restore it.
- Cache path is `/tmp/pnpm-store`. Default retention is 15 days; no job-level `retention` is set.
- Artifacts: database acceptance log (`/tmp/isolated-acceptance.log`, always), candidate catalog directory. Artifact time is negligible (0.2–0.3 s).
- CircleCI advanced setting `autocancel_builds` is `false`.
- No schedules exist for the project.
- No deployment, migration-apply or release jobs exist in the active CircleCI configuration.

## 4. Measurements

### 4.1 Recent completed pipelines

Wall and queue are workflow-level; job columns are job duration. Times in seconds.

| # | Branch | Workflow | Status | Wall | Queue | App | DB | Catalog |
|---:|---|---|---|---:|---:|---:|---:|---:|
| 318 | `develop` | `protected-branch-validation` | success | 329 | 3.2 | 326 | 206 | - |
| 317 | `feat/gym-47-observe-safe-opt-in` | `pilot-validation` | success | 285 | 1.8 | 284 | 229 | 61 |
| 316 | `feat/gym-47-observe-safe-opt-in` | `pilot-validation` | success | 322 | 2.0 | 320 | 218 | 53 |
| 315 | `feat/gym-47-observe-safe-opt-in` | `pilot-validation` | success | 312 | 2.0 | 310 | 184 | 65 |
| 314 | `feat/gym-47-observe-safe-opt-in` | `pilot-validation` | success | 374 | 3.1 | 371 | 204 | 65 |
| 313 | `feat/gym-47-observe-safe-opt-in` | `pilot-validation` | success | 346 | 2.2 | 344 | 257 | 74 |
| 312 | `feat/gym-47-observe-safe-opt-in` | `pilot-validation` | failed | 70 | 3.3 | 50 | 67 | 51 |
| 311 | `feat/gym-47-observe-safe-opt-in` | `pilot-validation` | success | 350 | 2.5 | 347 | 203 | 68 |
| 310 | `develop` | `protected-branch-validation` | success | 304 | 2.5 | 301 | 217 | - |
| 309 | `fix/88-first_site_approval_version` | `pilot-validation` | success | 329 | 2.4 | 327 | 245 | 56 |
| 308 | `fix/88-first_site_approval_version` | `pilot-validation` | failed | 293 | 2.2 | 291 | 216 | 56 |
| 307 | `develop` | `protected-branch-validation` | success | 342 | 2.3 | 340 | 206 | - |
| 306 | `fix/password_change_recovery` | `pilot-validation` | success | 344 | 2.7 | 341 | 215 | 63 |
| 305 | `develop` | `protected-branch-validation` | success | 315 | 2.8 | 312 | 232 | - |
| 304 | `fix/78-auth_admin_secret_key_headers` | `pilot-validation` | success | 316 | 2.6 | 314 | 222 | 65 |
| 303 | `develop` | `protected-branch-validation` | success | 311 | 2.4 | 309 | 210 | - |
| 302 | `feat/95-local_qa_preparation` | `pilot-validation` | success | 348 | 3.1 | 345 | 241 | 52 |
| 301 | `feat/95-local_qa_preparation` | `pilot-validation` | success | 342 | 2.4 | 339 | 213 | 61 |
| 300 | `feat/14-platform_admin_bootstrap` | `pilot-validation` | success | 303 | 2.1 | 301 | 211 | 51 |
| 299 | `feat/14-platform_admin_bootstrap` | `pilot-validation` | failed | 264 | 2.0 | 262 | 207 | 67 |

### 4.2 Wall clock, queue and job percentiles

| Metric | Median | p90 | Min | Max |
|---|---:|---:|---:|---:|
| Workflow wall, all 20 | 319.1 s | 348.2 s | 70.0 s | 374.2 s |
| Workflow wall, 17 successful | **328.97 s** | **349.67 s** | - | - |
| Queue (workflow created -> first job started) | 2.4 s | 3.1 s | 1.8 s | 3.3 s |
| `application-validation` | 316.65 s | 344.9 s | 50.3 s | 370.8 s |
| `database-validation` | 213.9 s | 241.4 s | 66.8 s | 257.0 s |
| `candidate-catalog` (15 runs) | 61.3 s | 67.6 s | 50.6 s | 73.9 s |

The queue is not a problem: the median gap between workflow creation and the first job start is **2.4 s**. The workflow wall is effectively the application job's wall. The candidate job is never on the critical path.

### 4.3 Per-step medians

`n=20` unless noted; step medians are n=19 where the step did not complete in a failed run. Values in seconds.

| Job | Step | Median | Share of job |
|---|---|---:|---:|
| application | Spin up environment | 13.4 | 4.2% |
| application | Install contract validator (`apt-get`) | 3.4 | 1.1% |
| application | Install pinned toolchain (corepack/pnpm) | 3.1 | 1.0% |
| application | Checkout | 1.3 | 0.4% |
| application | Restore pnpm store | 5.9 | 1.9% |
| application | Install frozen dependencies | 22.3 | 7.0% |
| application | Save pnpm store | 0.1 (7.8 on a miss) | 0.0–2.5% |
| application | **`pnpm check`** (n=19) | **271.49** | **85.7%** |
| application | Migration-history check | 1.6 | 0.5% |
| database | Spin up environment | 8.0 | 3.7% |
| database | Install checkout tools (`apt-get`) | 7.9 | 3.7% |
| database | Checkout | 1.3 | 0.6% |
| database | Install pinned toolchain (Node + pnpm) | 8.8 | 4.1% |
| database | Restore pnpm store | 5.8 | 2.7% |
| database | Install frozen dependencies | 20.0 | 9.3% |
| database | **Isolated PostgreSQL acceptance** (n=19) | **160.20** | **74.9%** |
| database | Upload acceptance artifact | 0.2 | 0.1% |
| candidate | Spin up + apt + checkout | 16.8 | 28% |
| candidate | Install pinned toolchain | 8.8 | 15% |
| candidate | Restore + install dependencies | 27.9 | 47% |
| candidate | Generate/verify/determinism checks | 6.2 | 10% |
| candidate | Upload catalog artifact | 0.3 | 0.5% |

The application job's setup and install overhead is roughly **49 s**; the database job's is roughly **52 s**.

### 4.4 Breakdown of `pnpm check`

The step took **267.8 s** in the representative run #318 and **271.49 s** median (n=19). In #318 the known sub-durations below total **187.4 s**, leaving a **~80.1 s** residual; together they sum to **~267.5 s**, consistent with the observed 267.8 s. The n=19 median is ~4 s higher, which is normal run-to-run variation, not a missing phase.

| Phase | Evidence | Duration |
|---|---|---|
| Contract validation | `check:contract` | <1 s |
| Web unit tests | Node `duration_ms` | 13.0 s (756 tests) |
| Web build | Next: compile 24.1 s + TypeScript 11.8 s + page data/static ~1.5 s | ~37.4 s |
| API lint | oxlint `Finished in 4.8s on 249 files` | 4.8 s |
| API unit tests | Vitest `Duration 37.29s` (import 26.92 s, tests 1.30 s) | 37.3 s |
| API e2e tests | Vitest `Duration 35.60s` (import 26.21 s, tests 5.89 s) | 35.6 s |
| Delivery/script tests | Node `duration_ms 59323` (256 tests, 231 pass, 25 skipped) | 59.3 s |
| **Known subphases total** | sum of the rows above | **187.4 s** |
| Residual: web lint, web typecheck, API typecheck, API build, pnpm process overhead | not individually instrumented | ~80.1 s |
| **Attributed total** | known + residual | **~267.5 s** |

Two conclusions matter:

- API unit and e2e suites spend most of their time in module import/transform, not assertions. Sharding them without changing startup cost has limited value; moving them into separate jobs is more useful.
- Delivery tests are 59 s of process-spawning work that has no dependency on the web or API build. They can run in parallel with both.

### 4.5 Database job

`database-validation` took **160.20 s** (median, n=19) in the isolated acceptance step:

| Part | Duration |
|---|---:|
| Vitest database suite (27 files, 474 tests) | 145.7 s |
| — module import/transform | 36.1 s |
| — test execution | 104.9 s |
| Standalone `customer-database.test.mjs` (5 tests) | 5.5 s |
| Script setup/teardown and reporting | ~9 s |

The slowest single file is `financial-rbac.integration.test.ts` at **30.9 s**; `admin-approval` is 5.4 s, `staff-role-rbac` 4.7 s, `membership-rbac` 4.5 s, `database-security` 3.5 s. Most files use `startCustomerPostgres()`, which creates a private cluster on a free loopback port. `database-security.integration.test.ts` uses the shared cluster created by `test-isolated.sh` on port 55440. Every CircleCI parallel container gets its own cluster, so sharding is safe by construction if each shard runs its own `test-isolated.sh` and the shared-cluster test runs exactly once.

### 4.6 Credits and storage

30-day usage export, 2026-10-03 to 2026-11-02:

| Bucket | Credits | Share |
|---|---:|---:|
| Compute | 10,437 | 82.5% |
| Storage | 2,210 | 17.5% |
| **Total** | **12,647** | 100% |

| Job | Compute | Storage | Total | Share of all credits |
|---|---:|---:|---:|---:|
| `application-validation` | 5,947 | 1,895 | 7,842 | 62.0% |
| `database-validation` | 3,794 | 131 | 3,925 | 31.0% |
| `candidate-catalog` | 694 | 184 | 878 | 6.9% |
| `connection-smoke` | 2 | 0 | 2 | 0.02% |

- The 30-day total is **42%** of the Free plan's 30,000 credits.
- Recent runs are more expensive than the 30-day average because the config and test suite grew. Among 39 completed recent workflows, the mean is **46.9 compute + 15.5 storage = 62.4 credits per workflow**. At 313 runs/month this projects to **~19.5k credits/month** for the current shape, not 12.6k.
- Storage is billed as object size × retention when the cache or artifact is saved. The **2,210** storage credits split as follows: **1,895** on `application-validation` (cache-related, i.e. pnpm store saves), **131** on `database-validation` and **184** on `candidate-catalog`. The latter two include artifacts as well as any cache restores, so they are not pure pnpm-cache storage.
- The application job's 1,895 is the direct cost of `{{ .Branch }}` in the key and the 15-day retention. The Free plan includes **2 GB** of storage; 2,210 credits correspond to roughly 5.3 GB-months at 420 credits/GB, so the current footprint also exceeds the included allowance. Reducing it has a direct credit effect, but the exact per-cache byte size is not in the export and must be measured.

### 4.7 Cache behavior

For the 20-pipeline sample:

| Job | Hits | Misses | Hit rate | Restore on hit | Install on hit | Install on miss | Save on miss |
|---|---:|---:|---:|---:|---:|---:|---:|
| application | 11 | 9 | 55% | 5.4–10.0 s | 14.9–15.1 s | 24.8–25.1 s | ~7.8 s |
| database | 11 | 9 | 55% | 5.4–8.3 s | ~15 s | ~25 s | not saved |
| candidate | 8 | 7 | 53% | 5.7–8.6 s | ~15 s | ~25 s | not saved |

A cache hit is worth roughly **8–12 s** for the application job that also saves the cache, because a miss adds the save step as well as the cold install. Reader jobs (database and candidate) save roughly **2–5 s** per avoided miss, and a database hit can even be slower than a cold install when the restore and the install both pay for I/O while the reader never saves. There is no universal 8–12 s saving for every job. The 45% miss rate is mostly new branches and lockfile changes because the key includes `.Branch`. The cache is useful, but its current key and retention make it expensive.

### 4.8 Resource utilization and concurrency

| Job | Median CPU | Max CPU | Median RAM | Max RAM |
|---|---:|---:|---:|---:|
| application | 99% | 100% | 47% | 98% |
| database | 92% | 100% | 51% | 93% |
| candidate | 88% | 100% | 22% | 58% |

- The maximum concurrent jobs observed in the export was **6**. The Free plan advertises **30x concurrency**, so concurrency is not the constraint.
- `small` is 1 vCPU / 2 GB at 5 credits/min; `medium` is 2 vCPU / 4 GB at 10 credits/min. The workload is CPU-bound, so `medium` is the relevant comparison. `large` (4 vCPU / 8 GB, 20 credits/min) would waste memory and double the credit rate again.
- Memory is **not** unused: the application job peaks at **98%** RAM even though the median is 47%. A `medium` executor still helps because the peak is driven by the same one-core contention, but do not size up on the assumption that memory has large headroom at peak.
- The Free plan includes 30,000 credits/month, 2 GB storage and up to 6,000 small-Docker build minutes. The current 2,210 storage credits correspond to roughly 5.3 GB-months at 420 credits/GB, so cache reduction has a direct credit effect.

### 4.9 Critical path

For a successful run, the subphases are sequential, so they are additive only inside this one job:

```
workflow 328.97 s
└── application-validation 326 s in #318 (99%); median 316.65 s
    ├── setup/install ~49 s
    └── pnpm check ~267.5 s in #318 (median 271.49 s)
        ├── known subphases 187.4 s
        │   ├── web test 13.0 + web build 37.4 = ~50.4 s
        │   ├── API lint 4.8 + unit 37.3 + e2e 35.6 = ~77.7 s
        │   └── delivery 59.3 s
        └── residual/overhead ~80.1 s
```

The known subphases (**187.4 s**) and the residual (**~80.1 s**) sum to **~267.5 s**, matching the measured `pnpm check` time; do not add a separate web/API/delivery estimate on top of them.

`database-validation` (median 213.9 s) and `candidate-catalog` (61.3 s) are parallel and therefore do not extend the wall today. Once the application job is split, the database job becomes the longest branch of the graph.

## 5. Bottlenecks, in priority order

### P0 — real, measured, low-risk to change

1. **Serial `pnpm check` in one job.** 267.8 s of 326 s in run #318 (median 271.49 s, n=19). Web, API and delivery phases have no dependency on each other after install, yet run one after another.
2. **One-core executor at 99% CPU.** All CPU-heavy phases contend for a single vCPU. A faster executor should reduce CPU-bound phases, and only the job on the critical path would need one — but Batch 3 tested that on the database job and measured no gain (220.6 s on `medium` against 216–226 s on `small`).
3. **Branch-scoped cache.** 45% miss rate and 1,895 application-job cache-related storage credits (2,210 including the database and candidate artifacts). The cache key includes `.Branch`, so every new branch writes a new cache. Only `application-validation` saves, so the reader jobs simply take cold installs on their own misses.

### P1 — high value after the application is split

4. **Database job becomes critical.** Its 160.20 s acceptance suite and ~52 s setup will exceed the split application jobs. `medium` was tested in Batch 3 and reverted with no wall gain; sharding is the next lever and remains modeled and unverified.
5. **Repeated setup per split job.** Each new job repeats checkout, apt, corepack and install (~35–50 s). This is acceptable for wall time but must be counted in credits; caching and image choices can reduce it.
6. **`apt-get` and Node installation on every database/candidate run.** 7.9 s for git/ssh and 8.8 s to install Node every time.

### P2 — worthwhile only with evidence and explicit coverage decisions

7. **Changed-file/dependency filtering.** Docs-only and web-only pushes still run the full database and candidate work. The safe gain is credits, not wall, and it needs a path map and status-association proof.
8. **Candidate catalog on every feature push.** 61 s and ~5 credits even when no SQL/catalog file changed. It is not on the critical path; skipping it saves credits only.
9. **Incremental TypeScript or Next build cache.** Both `apps/web/tsconfig.json` and `apps/api/tsconfig.json` set `incremental: true`, so the compiler capability exists; what is unproven is persisting `.tsbuildinfo` across jobs. Stale-cache risk and low measured residual; needs a probe before adoption.

### Deferred policy decision

10. **Auto-cancel.** Superseded pushes continue because `autocancel_builds` is `false`. The recoverable remaining-work estimate is about **107 credits / 3,738 = ~2.9%** of completed-workflow compute, before cancellation delay and exemptions — not the earlier ~6.4% figure. This is **not** a Batch 1 recommendation: global auto-cancel also covers `develop` and conflicts with exact-merged-SHA release evidence. Decide it separately.

## 6. Evaluation of all 43 techniques

Status meanings: `ALREADY IMPLEMENTED`, `IMPROVE`, `MISSING`, `NOT APPLICABLE`, `UNSAFE`, `NEEDS EVIDENCE`.

### 6.1 Smart execution (1–9)

| # | Technique | Status | Code evidence | CircleCI-compatible implementation | Benefit / free-credit impact | Risks and validation |
|---:|---|---|---|---|---|---|
| 1 | Changed-file detection | MISSING | `.circleci/config.yml:292-310` runs the same jobs for every push; no path filter in `scripts/tests/ci-config.test.mjs`. | Use the `circleci/path-filtering` orb with a setup workflow, or a conservative in-job changed-path check for non-critical jobs. Keep full validation on protected branches and SQL/security paths. | Saves credits on docs/web-only pushes; no wall gain on full runs. | Dynamic config can create a no-workflow pipeline or break status association (the repo already hit pipelines #86/#87). Validate the exact event matrix first. |
| 2 | Dependency-aware filtering | MISSING | `package.json:27` runs `check:web`, `check:api` and `test:delivery` unconditionally; no pnpm `--filter ...[origin/develop]`. | Map changed paths to web, API, database, delivery and contract scopes; run only affected jobs on feature pushes, full set on `develop`/`main`. | Moderate credit saving on single-app changes; wall gain only if the skipped job was critical. | Cross-app contracts and shared scripts can be missed. Require a path-map test and a full protected run. |
| 3 | Conditional workflows/jobs | IMPROVE | Branch/event/tag filters are correct in `.circleci/config.yml:292-310`; `scripts/tests/ci-config.test.mjs:41-65` asserts the matrix. | Add path/resource conditions only through dynamic config or an explicit non-critical job gate; keep current event routing. | Enables 1, 2 and 5 without changing the trusted push path. | Do not reintroduce MR-only triggers; a no-workflow pipeline is not validation. |
| 4 | Affected-package tests | IMPROVE | `package.json:25-27` already uses exact `--filter web` / `--filter api` commands, but `check` always selects both apps; no affected-package selection exists. | Run per-workspace tests selected by changed paths; keep the contract and migration-history checks global. | Cuts web/API test time on single-app changes. | Shared helpers and cross-app callers. Validate with a changed-caller test and a full protected run. |
| 5 | Skip irrelevant file changes | MISSING | Every push runs three jobs; docs-only changes get full database and catalog work. | Add a docs-only fast path that still reports an explicit validation result; do not use `[skip ci]` for MRs. | Saves database and catalog credits on docs-only pushes. | `allow_merge_on_skipped_pipeline: false` means a skipped pipeline blocks merge. A "not applicable" job must be explicit and reviewed. |
| 6 | Conditional platform-specific tests | NOT APPLICABLE | Only Linux Docker images are used; no Windows/macOS jobs. Playwright exists but is not invoked by CircleCI; `.gitlab/ci/playwright-qa.yml` is disabled. | None. | None. | Revisit only if a platform matrix is added. |
| 7 | Independent early shard filtering | NOT APPLICABLE | No `parallelism` and no central change detector; `scripts/db/test-isolated.sh` runs the full Vitest suite in one container. | None today. Shard filtering becomes relevant only after sharding exists (technique 12). | None. | Revisit together with database sharding. |
| 8 | Superseded PR/MR pipeline cancellation | IMPROVE | `autocancel_builds: false` from project settings API; 1 canceled job of 750; 7 of 112 completed workflows overlapped a newer same-branch run. | Do **not** enable it in Batch 1. Treat global auto-cancel as a separate deferred policy decision. If adopted later, keep `main` (the default branch) excluded; `develop` is non-default and can be canceled. | Recoverable remaining-work estimate is ~107 credits / 3,738 = **~2.9%** of completed-workflow compute before cancellation delay and exemptions. | An older `develop` SHA loses its result and exact-merged-SHA release evidence is affected; rerun explicitly or record the result before the next push. Validate by pushing twice and observing the older workflow canceled. |
| 9 | Release concurrency/deduplication | NOT APPLICABLE | No deployment/release jobs in `.circleci/config.yml`; delivery is disabled in `docs/simple-delivery.md`. | If delivery is reactivated, add a concurrency group and exact-SHA gate. | None today. | Do not add release concurrency to validation; it would hide a needed run. |

### 6.2 Parallel execution (10–19)

| # | Technique | Status | Code evidence | CircleCI-compatible implementation | Benefit / free-credit impact | Risks and validation |
|---:|---|---|---|---|---|---|
| 10 | Independent CircleCI jobs | ALREADY IMPLEMENTED | `application-validation`, `database-validation` and `candidate-catalog` have no `requires`; they start together (queue median 2.4 s). | Keep them independent. | Already removes database/candidate from the wall. | No change needed. |
| 11 | Dedicated web suite | MISSING | Web work is inside `pnpm check` (`package.json:25`). | Add `web-validation` running lint, typecheck, test and build; remove web work from the application job. | Modeled removal of the measured ~50 s web test+build plus its share of the residual; not separately measured until split. | Duplicate install; same checks must remain. Validate identical command set and green status. |
| 12 | Test sharding | MISSING | No `parallelism`; `vitest.config.database.ts` includes all 27 files. | `parallelism: 2` for database, Vitest `--shard` or `circleci tests run`; each container runs its own `test-isolated.sh`. | Modeled database 160 s -> ~90–100 s per shard; adds ~12 compute credits/run; unverified. | Every file exactly once; shared-cluster test once; no DEV. Validate test counts and file union. |
| 13 | Duration-weighted test distribution | MISSING | No JUnit output or timing-based split. | Add Vitest JUnit reporter and `circleci tests run --split-by=timings --timings-type=file`. | Balanced shards; avoids one shard carrying `financial-rbac` (31 s). | Requires CircleCI CLI in the image and stable test names. Duration weighting needs evidence after simple sharding; start with count-based shards. |
| 14 | Parallel independent package tests | MISSING | `package.json:27` chains web -> API -> delivery. | Run web, API and delivery in separate jobs. | The largest wall-time win; no correctness change. | More installs; update evidence/test contract. |
| 15 | Avoid unnecessary task dependency ordering | IMPROVE | `package.json:25-26` chain each app's phases with `&&`, and `package.json:27` serializes web, then API, then delivery. Tests run before builds; there is no build-before-test ordering. | Express only real dependencies. Moving web, API and delivery into separate jobs removes the serialization; keep build after test only if the app's script already defines it. | Same as 14. | Build outputs are not shared; confirm no test imports `dist`. |
| 16 | Parallel typecheck/build | NEEDS EVIDENCE | Typecheck and build are serial in both apps; they may already share or contend for the same TypeScript work. | Separate jobs or parallel steps on `medium`; do not run both on a 1-CPU `small`. | Unknown; ~10–20 s only if the phases are genuinely independent and CPU allows. | Background TypeScript may contend with the build; prove the work is not duplicated before adopting. |
| 17 | Concurrent safe setup steps | IMPROVE | `apt-get update/install` and corepack are serial; DB job installs git, then apt again, then Node. | Combine apt packages into one install; use an image with git/curl/ca-certificates already present. | 3–9 s per job. | Low risk; verify tool versions. |
| 18 | Parallel packaging jobs | NOT APPLICABLE | No Docker image, package or release artifact is built. | None. | None. | Revisit if delivery is activated. |
| 19 | CPU/memory-aware executor concurrency | IMPROVE | `small` 1 vCPU/2 GB; CPU 99%/92%, median RAM 47%/51%, but application RAM peaks at 98%. Batch 3 tested `database-validation` on `medium` and reverted it. | Keep `medium` out until a measurement supports it; Batch 3 measured the critical database job at 220.6 s on `medium` against 216–226 s on `small`, so the split application jobs and the database job stay `small`. | No wall reduction was observed from `medium`; it doubles the credit rate, so the tradeoff is unfavourable until a new measurement says otherwise. | Credits double per minute; Batch 3 result is negative, re-measure before any future executor change. |

### 6.3 Caching (20–30)

| # | Technique | Status | Code evidence | CircleCI-compatible implementation | Benefit / free-credit impact | Risks and validation |
|---:|---|---|---|---|---|---|
| 20 | Node/pnpm toolchain caching | IMPROVE | `node:24.18.0-bookworm` + corepack every run; DB job installs Node every run (`scripts/ci/install-node.sh`). | Use `cimg/node:24.18.0` (or a pinned custom image) with pnpm activated; for database, accept the Node install or use a reviewed combined image. | 3–9 s/job. | Image drift; keep the exact Node/pnpm version assertions. |
| 21 | Pinned version cache keys | ALREADY IMPLEMENTED | Key includes Node 24.18.0, pnpm 11.15.0, arch, package metadata and lockfile (`.circleci/config.yml:39`). | Keep the pinned components and `.Branch` in both scopes until writer trust is established; add `pnpm-workspace.yaml` invalidation. | Safer invalidation with no cross-branch trust assumption. | Prefixes are not enforced trust boundaries; keep `protected`/`untrusted` separation. Update `scripts/tests/ci-config.test.mjs`.
| 22 | pnpm store caching | ALREADY IMPLEMENTED | Restore before install, save after; 11/20 hits. | Keep the store cache branch-scoped in both trust scopes, use a single writer with 7-day retention, and invalidate on `pnpm-workspace.yaml`; no broad fallback. Cross-branch sharing is deferred. | The application writer saves roughly 8–12 s per avoided miss; reader jobs save roughly 2–5 s, and a database hit can be slower than a cold install. | pnpm integrity checks protect package contents; do not cache `node_modules` without a separate review. |
| 23 | Filtered-install cache reuse | NEEDS EVIDENCE | `pnpm install --frozen-lockfile` installs the whole workspace in every job; no filtered install is used today. | Per-job `pnpm install --filter web...` / `--filter api...` where the job only needs one app; keep the root lockfile. | Unknown; filtered installs need proof before any saving is claimed. | Missing root/workspace dependency. Validate each job's install graph and measure the install time. |
| 24 | Lockfile verification caching | NOT APPLICABLE | `--frozen-lockfile` is the verification; there is no separate artifact to cache. | None. | None. | Do not replace lockfile verification with a cache. |
| 25 | Remote build/test task caching | NEEDS EVIDENCE | No Turborepo/Nx; Next build prints `No build cache found`. | Consider `.next/cache` keyed by source/config, or CircleCI Build Tool Cache only if a supported tool is introduced. | Unknown; likely small versus build correctness risk. | Stale build output. Prove byte-identical output before adoption. |
| 26 | Safe per-test result caching | UNSAFE | Security/RLS/tenant tests are the acceptance gate; no result cache exists. | None. | None. | Could hide a regression or a tenant-isolation failure. Do not implement. |
| 27 | Electron caching | NOT APPLICABLE | No Electron dependency or packaging. | None. | None. | None. |
| 28 | Playwright/browser caching | NOT APPLICABLE | Playwright is not part of active CircleCI; standalone GitLab QA is disabled. | If QA is activated, cache `~/.cache/ms-playwright` keyed by Playwright version. | None today. | Revisit with the QA activation review. |
| 29 | Conditional native-dependency setup | NOT APPLICABLE | `pnpm-workspace.yaml:4-7` disables `esbuild`, `sharp` and `unrs-resolver` builds; no node-gyp. | None. | None. | None. |
| 30 | Cache-hit verification | IMPROVE | Restore step exists but no explicit hit/miss assertion; observed 45% miss. | Log the restored cache key/size and assert the expected store path exists after restore; do not fail correctness on a miss. | Makes cache regressions visible; supports key tuning. | A miss is not a build failure. Validate on a new branch and a lockfile change. |

### 6.4 Execution environment (31–35)

| # | Technique | Status | Code evidence | CircleCI-compatible implementation | Benefit / free-credit impact | Risks and validation |
|---:|---|---|---|---|---|---|
| 31 | Fast runners; compare CircleCI resource classes, no Blacksmith | NEEDS EVIDENCE | Baseline all jobs `small`; CPU 99% median. Batch 3 moved only `database-validation` to `medium`, measured it at 220.6 s against 216–226 s on `small`, and reverted it. | Compare resource classes only with a timed run; the `medium` benchmark for the critical database job produced no measurable gain. Do not introduce Blacksmith or self-hosted runners. | No speedup measured: the ~130–170 s split+medium range was disproven, and `medium` doubles credits per minute. | Cost and plan limits; a future executor change needs its own timed comparison, not the model. |
| 32 | Right-size CPU/memory | IMPROVE | `small` 1 vCPU/2 GB; application RAM peaks at 98% even though the median is 47%. Batch 3 tested `database-validation` on `medium` and found no gain. | Keep every job on `small`; Batch 3 measured the database job at 220.6 s on `medium` against 216–226 s on `small` and reverted it. | No measured wall gain; `medium` doubles credits per minute, so the credit/wall tradeoff is worse for the same result. | Re-measure before any future right-sizing; monitor monthly usage and the memory peak. |
| 33 | Sparse checkout | NOT APPLICABLE | Checkout is 1.3 s; migration-history check needs refs. | None. | Negligible. | Adds complexity for no measured gain. |
| 34 | Minimal change-detection checkout | NOT APPLICABLE | Full checkout is 1.3 s; `check-history.mjs` fetches protected refs separately. | None. | Negligible. | None. |
| 35 | Avoid unnecessary runtime/tool installation | IMPROVE | Application apt 3.4 s; database apt 7.9 s + Node install 8.8 s; candidate repeats it. | Preinstall tools in the image or combine apt packages; do not install deployment/runtime credentials. | 3–12 s per job. | Image maintenance; keep pinned versions. |

### 6.5 Local checks (36–39)

| # | Technique | Status | Code evidence | CircleCI-compatible implementation | Benefit / free-credit impact | Risks and validation |
|---:|---|---|---|---|---|---|
| 36 | Changed-file local validation | ALREADY IMPLEMENTED | `docs/agents/testing-debugging.md` focused-check matrix and targeted commands. | Keep local focused checks; CI remains the exact-SHA gate. | Developer time; no CI wall change. | Local checks do not waive CI. |
| 37 | Targeted tests | IMPROVE | Local commands exist; CI always runs full suites. | Use the documented focused commands during development; keep full CI for the candidate. | Faster feedback locally. | Selection gaps; record what was not run. |
| 38 | Reuse safe successful local checks | NOT APPLICABLE | Policy says local passes do not certify CI (`docs/agents/testing-debugging.md:57-59`). | None for required status. | None. | Reusing local results as a merge gate would weaken exact-SHA evidence. |
| 39 | Incremental TypeScript validation | IMPROVE | Both `apps/web/tsconfig.json` and `apps/api/tsconfig.json` set `incremental: true`; the compiler capability exists, but no `.tsbuildinfo` is persisted across jobs. | Cache `.tsbuildinfo` keyed by source/config, or rely on the build's TypeScript pass. | 5–15 s if stable; unproven in CI. | Stale incremental state can hide errors; prove a clean/full comparison and cross-job persistence before adoption. |

### 6.6 Release (40–43)

| # | Technique | Status | Code evidence | CircleCI-compatible implementation | Benefit / free-credit impact | Risks and validation |
|---:|---|---|---|---|---|---|
| 40 | Reuse shared release build artifacts | NOT APPLICABLE | No release/deploy jobs; validation builds are local to the job. | If delivery is activated, persist the validated build artifact and promote the exact SHA. | None today. | Do not treat a validation build as a deployment artifact without an activation review. |
| 41 | Promote previously validated commits | NOT APPLICABLE | Protected validation only; no deployment path. | If activated, promote the exact validated SHA, not a new build. | None today. | Rebuild-on-deploy would break SHA evidence. |
| 42 | Filter deployment dependencies | NOT APPLICABLE | No deployment jobs. | None. | None. | Revisit with delivery activation. |
| 43 | Skip unnecessary scheduled pipelines | NOT APPLICABLE | Project schedules API returns no items; workflows are push-only. | None. | None. | Do not add schedules for validation. |

### 6.7 Status summary and independent review corrections

Status counts across the 43 techniques: **15 NOT APPLICABLE**, **7 MISSING**, **12 IMPROVE**, **4 ALREADY IMPLEMENTED**, **4 NEEDS EVIDENCE**, **1 UNSAFE**.

An independent review of the first draft corrected the following. Verified measurements are those from the CircleCI API/export; everything about `medium`, sharding and future speed is a projection until a timed batch measures it.

| Correction | Before | After |
|---|---|---|
| Application duration | "326 s median" | 326 s is **pipeline #318 only**; median across 20 is **316.65 s** |
| `pnpm check` sample | n=20 | **271.49 s, n=19** (one application job failed before the step) |
| Isolated acceptance | 160.2 s, implied n=20 | **160.20 s, n=19** |
| Workflow medians | mixed all-20 and successful | **328.97 s / 349.67 s** over 17 successful; all-20 median **319.1 s** |
| Auto-cancel benefit | ~6.45% | **~107 / 3,738 = ~2.9%** recoverable, before delay/exemptions; deferred policy decision |
| Storage | "all 2,210 are pnpm cache" / "86%" | **2,210 total: 1,895 application cache, 131 database, 184 candidate (artifacts included)** |
| Cache-hit benefit | universal 8–12 s | writer **8–12 s**, readers **2–5 s**, database hit can be slower than cold install |
| Critical path | web 70 + API 100 + delivery 59 + residual 80 double count | **known 187.4 s + residual ~80.1 s = ~267.5 s** |
| Memory | median only | median **47%** and max **98%** for application |
| Incremental TypeScript | "no `.tsbuildinfo`" / missing | both tsconfigs set `incremental: true`; **#39 IMPROVE**, persistence unproven |
| Technique statuses | #4, #7, #15, #16, #23, #31, #39 overstated as missing | corrected to IMPROVE / NOT APPLICABLE / NEEDS EVIDENCE as required |
| Medium and shard gains | stated as measured | labeled **modeled/unverified** with conservative ranges |

## 7. Safety constraints that must survive any optimization

- **CircleCI remains the only CI engine.** Do not add GitHub Actions, Blacksmith or self-hosted runners for this repository.
- **No shared DEV/PROD access.** All database validation stays on disposable loopback PostgreSQL. Never point `test-isolated.sh`, `DATABASE_URL` or `MIGRATION_DATABASE_URL` at shared DEV/PROD from CI.
- **Exact-SHA validation.** Every job must keep its checkout revision assertion against `CIRCLE_SHA1`; migration history must keep its protected-branch fetch.
- **Tenant isolation and RLS.** Database/security tests must keep positive and negative tenant/site cases. Do not skip or shard them in a way that can omit a file.
- **Authentication/authorization and owner onboarding.** Keep the API unit/e2e suites that cover JWT, RBAC, owner invitations and first-site onboarding.
- **API/web contracts.** Keep `check:contract` and the web/API build/type checks.
- **No cache trust crossing.** Keep `protected` and `untrusted` cache scopes separate. Prefixes are not enforced trust boundaries. Keep `.Branch` in both scopes until writer trust is established; keep a single writer with 7-day retention and workspace-policy invalidation; do not add a broad fallback or cross-branch sharing.
- **No skipped-pipeline merge path.** GitLab has `allow_merge_on_skipped_pipeline: false`. A "skip" optimization must still produce an explicit, reviewed validation result.
- **Filtered dependencies are not implied by `requires`.** A CircleCI job with `requires` does not prove that filtered dependencies ran. Keep mandatory validation jobs unfiltered and certify the exact job set in evidence.
- **No secrets in CI.** No migration, runtime, SOPS, deployment or GitLab API credentials in validation jobs.

## 8. Risks and open questions

1. **Can the repository's push trigger deliver a dynamic-config continuation reliably?** The cutover history shows no-workflow pipelines from an MR-only experiment. Changed-file detection should not be attempted until the exact GitLab event and continuation behavior is certified on a disposable branch.
2. **Does a faster executor actually shorten the CPU-bound phases?** CPU is saturated, but I/O and process startup do not scale linearly. Batch 3 answered this for the database job: `medium` measured 220.6 s against 216–226 s on `small` and was reverted. The ~130–170 s range is **disproven** for `medium`; do not reuse it.
3. **How much storage does the pnpm store really occupy?** The export gives credits, not per-cache bytes. The proposed key change should be measured over at least one week, including a lockfile change.
4. **Is cancellation of an older `develop` run acceptable?** This is a deferred policy decision, not part of Batch 1. `main` is the default branch and is excluded by CircleCI auto-cancel; `develop` is non-default and can be canceled. If a specific merged SHA must retain evidence, rerun it or record the evidence before the next push.
5. **Will splitting jobs break the external status or the evidence script?** The workflow status name is what GitLab consumes, so splitting inside the same workflow should preserve it. `scripts/ci/circleci-evidence.mjs` and `scripts/tests/ci-config.test.mjs` must be updated deliberately, not weakened.
6. **Does the Free plan allow `medium`?** The current CircleCI pricing page lists `medium` as available on Free, and the Batch 3 run executed on it, which removes the availability question; the result was still negative. Do not use `large`.

## 9. Data provenance and limitations

- Pipeline/workflow/job data: CircleCI API v2, project pipeline list and workflow job list, last 20 completed pipelines at audit time.
- Step data: CircleCI v1.1 job details and step output. No token or credential was printed.
- Usage/credits: CircleCI organization usage export for 2026-10-03 through 2026-11-02, 750 job rows, 310 pipelines, 8 CSV shards.
- Plan/resource facts: CircleCI pricing page and price list, checked 2026-11-02; `small` = 1 vCPU/2 GB/5 credits/min, `medium` = 2 vCPU/4 GB/10 credits/min; Free = 30,000 credits/month, 2 GB storage, 30x concurrency.
- Auto-cancel: CircleCI project settings API returned `autocancel_builds: false`.
- Schedules: CircleCI project schedule API returned no items.
- GitLab: project settings API returned pipeline-success enforcement and skipped-pipeline disallowance; protected branches are `main` and `develop`.
- The audit did not modify `.circleci/config.yml`, `.gitlab-ci.yml`, CircleCI settings, GitLab settings, secrets or any database.
