# CircleCI optimization plan

**Status:** **Batch 1 implemented and measured.** The split graph ran at **219.6 s** cold and **229.1 s** warm; `database-validation` was critical at **216.2 s / 226.3 s**. **Batch 2 implemented**: the cache key includes the workspace install policy and the single writer declares 7-day retention; storage measurement is pending, so no speedup or credit effect is claimed. **Batch 3 benchmarked and rejected**: only `database-validation` moved to `medium`, ran at **223.4 s** workflow / **220.6 s** database (inside the `small` range of 216.2–226.3 s), doubled the credit rate, and was reverted. **Batch 4 and Batch 5 are deferred.** Post-split small-executor runs measured **205.5–235.7 s** (run #324: **205.5 s**, database **202.6 s**; run #323: **235.7 s**, database **232.7 s**; run #322: **216.8 s**, database **214.0 s**), a **28–38%** reduction from the 328.97 s baseline. No CircleCI or GitLab setting, secret or database has been changed.

**Baseline:** `origin/develop` at `d0ecb46862566f8e4316d3a6f58cfd624f3f1008`, successful workflow median **328.97 s**, recent mean **62.4 credits/workflow**.

**Companion:** [performance audit](performance-audit.md).

## 1. Objective and constraints

Make validation as fast as safely possible while:

- keeping CircleCI as the only CI engine;
- staying inside the Free plan (30,000 credits/month, 30x concurrency, 2 GB storage);
- keeping exact-SHA validation, tenant isolation/RLS, migration-history validation, authentication/authorization and owner-onboarding coverage;
- keeping isolated PostgreSQL, never shared DEV or PROD;
- preserving one trustworthy required validation result for GitLab;
- shipping in small, independently reversible batches.

The plan does **not** introduce Docker or a local database into the developer VM. The existing CircleCI database job already uses a disposable container-local PostgreSQL cluster; that is assessed separately and remains isolated.

## 2. Target job graph

### 2.1 Batch 1 target (recommended)

```mermaid
flowchart TB
  subgraph Validation jobs
    W[web-validation<br/>small]
    A[api-unit-validation<br/>small]
    E[api-e2e-validation<br/>small]
    D[delivery-validation<br/>small]
    DB[database-validation<br/>small]
    C[candidate-catalog<br/>small, feature only]
  end
  G[validation-gate<br/>no-op]:::gate
  W --> G
  A --> G
  E --> G
  D --> G
  DB --> G
  classDef gate fill:#eef,stroke:#446,stroke-width:2px;
```

- `validation-gate` requires every validation job. The workflow fails if any required job fails. The gate itself uses no compute.
- `candidate-catalog` remains independent because it is an artifact generator, not a validation gate.
- Feature workflows run every validation job plus the gate; `develop`/`main` run the same set without `candidate-catalog`.
- The CircleCI workflow status remains the GitLab external status, so the workflow names `pilot-validation` and `protected-branch-validation` stay unchanged.
- **All executors stay `small` in Batch 1.** The database job remains ~214 s, so the modeled wall is **~200–220 s**; moving the database to `medium` is deferred until Batch 3 measures the split graph. (Batch 3 has since measured it: the `medium` database job was 220.6 s against 216.2–226.3 s on `small` at twice the credit rate, so it was reverted and every executor is `small`; see section 7.)

### 2.2 Why this shape

- `pnpm check` is 267.8 s of the 326 s job in run #318 (271.49 s median, n=19). Splitting web, API unit, API e2e and delivery exposes four independent workloads.
- The application jobs stay on `small` (1 vCPU) because, until measured otherwise, the database job is expected to be the longest branch at ~214 s. Paying for faster web/API jobs that do not determine wall time would add credits for no wall gain.
- `candidate-catalog` stays `small`; its 61.3 s median is below the expected critical path.
- A CircleCI job with `requires` does not prove that filtered dependencies ran. Mandatory validation jobs stay unfiltered, and evidence certifies the exact job set rather than trusting the gate's `requires` alone.

### 2.3 Later stages (modeled, unverified until measured)

- **Batch 3 (tested on `medium`, rejected):** split application plus `database-validation` on `medium` modeled **~130–170 s**; the measured result **disproved** that range for `medium` — workflow **223.4 s** and database job **220.6 s**, inside the `small` range of **216.2–226.3 s**. `medium` was reverted and the final state keeps `database-validation` on `small`; no speedup is claimed. The optional database-sharding target in Batch 5 remains separate and unverified.
- **Batch 5 (deferred):** two database shards model at **~150 s**, not **~100–120 s**; `web-validation` on `medium` is not supported by the Batch 3 result. Treat the shard model as unverified and cost-check it before implementation.
- Every one of these ranges must be replaced by a measured value before it is used for a decision.

## 3. P0 / P1 / P2 opportunities

### P0 — do first, low risk, high value

| Change | Why | Expected effect | Credit effect |
|---|---|---|---|
| Split `pnpm check` into `web-validation`, `api-unit-validation`, `api-e2e-validation`, `delivery-validation`; add `validation-gate`; keep every executor `small` | Removes the serial 271.49 s chain | Measured baseline 319.1–328.97 s -> **~200–220 s (modeled)**, because database remains ~214 s | Extra installs, offset only in part by fewer serial credits; modeled, not measured |
| Certify the exact job set in evidence and tests | A gate's `requires` does not prove the underlying jobs ran | Prevents a green gate over an incomplete job set | None |

### P1 — measured policy correction

| Change | Why | Expected effect | Credit effect |
|---|---|---|---|
| Invalidate the pnpm store on `pnpm-workspace.yaml` and keep a 7-day retention on the single writer; no broad fallback | A cold save wrote **175 MiB**; the 30-day export attributes **1,895 application storage credits** to the cache | Credit effect is storage: the exported 175 MiB cache is discarded after a week instead of accumulating | Modeled storage reduction; measure over at least a week before claiming it |
| Remove redundant apt/Node installation where a pinned image already provides the tool | 3–12 s per job | Small wall gain | Small credit gain |

### P2 — only with evidence and an explicit coverage decision

| Change | Why | Status |
|---|---|---|
| Benchmark and right-size only the measured critical job | Batch 1/2 measured `database-validation` as the critical path at 216.2–226.3 s while application jobs stayed below 156 s | **Benchmarked and rejected (Batch 3):** `medium` measured 220.6 s against 216.2–226.3 s on `small` at twice the credit rate; reverted, all jobs `small` |
| Redundant TypeScript/build/test-initialization investigation | #16/#39 look redundant; `.tsbuildinfo` is not persisted | Needs a clean/full comparison |
| Changed-file/dependency filtering | Docs-only and web-only pushes run database and catalog work unnecessarily | Needs dynamic-config/status proof |
| Candidate catalog only on SQL/catalog changes | 61 s and ~5 credits on every feature push | Needs a path map and an explicit artifact policy |
| Duration-weighted database sharding | 160 s database suite; two shards could reach ~90–100 s each (modeled) | Safe by container isolation; needs file-union proof |
| Per-test result caching | Could hide tenant-isolation regressions | Rejected as unsafe |

Auto-cancel is **not** in P0. It is a deferred policy decision (section 10).

## 4. Expected time and credit consumption

These are projections from the measured baseline, not guarantees. Re-measure after each batch with a 7-day usage export.

Baseline for projections: **328.97 s** successful workflow median; **62.4 credits/workflow** recent mean (46.9 compute + 15.5 storage); **313 workflows/month** -> **~19.5k credits/month** modeled for the current shape. The 30-day export total is 12.6k because early-October runs were shorter and fewer completed.

| Scenario | Wall p50 (measured/modeled) | Compute/run | Storage/run | Credits/month at 313 runs | Free-plan headroom |
|---|---:|---:|---:|---:|---:|
| Baseline (pre-change) | 328.97 s | 46.9 | 15.5 | ~19.5k | ~10.5k |
| Batch 1: split application, all `small` | 219.6 s cold / 229.1 s warm (measured, one run each) | unmeasured | unmeasured | unmeasured | - |
| Batch 2: cache correction | no wall change claimed; the Batch 2 run measured 226.8 s with `database-validation` at 224.0 s | unmeasured | modeled lower | modeled lower | - |
| Batch 3: only `database-validation` on `medium` (**measured on a new commit, then rejected**) | **223.4 s** workflow; database job **220.6 s**, acceptance **181.8 s** — within the `small` range of 216.2 s / 226.3 s / 224.0 s (acceptance 165.5 s / 165.1 s) | unmeasured | unmeasured | unmeasured | - |
| **Final current (Batch 1 + Batch 2, all `small`)** | **205.5–235.7 s measured** across post-split small runs (#324 **205.5 s**, #323 **235.7 s**, #322 **216.8 s**); median **~223 s**; database **202.6–232.7 s**; web **135.1 s**; API unit **120.8 s**; delivery **113.4 s**; API e2e **86.6 s**; candidate **62.6 s** | **61.0 measured from job seconds** | ~4.0 modeled (7-day retention; export pending) | **~20.4k modeled** (61.0 × 313 + ~1.3k storage) | ~3.6k |
| Batch 5 (deferred): two DB shards | ~150 s modeled, not committed | ~68 modeled | ~4 modeled | ~22–23k modeled | ~1–2k |

Credit neutrality is **modeled and conditional**, not measured. The final compute estimate uses the measured 732.6 job-seconds in pipeline #322 at the small rate (5 credits/min); storage is modeled by halving the previous application cache retention. The 7-day usage export is still required to replace the storage model. Batch 3 changed the executor class of one job for a measured run and reverted it: `medium` doubled that job's credit rate without a wall gain, so the final state carries no `medium` credit effect.

The previous draft's "~19.4k credits, credit-neutral" and "~23.8k at 100–110 s" figures were projections presented too confidently and are removed. The modeled **~130–170 s** figure for `database-validation` on `medium` is **disproven**: the timed run measured 223.4 s wall and a 220.6 s database job. Do not treat the 100–120 s aggressive case as a commitment; it belongs to the optional, unverified sharding decision in Batch 5.

### 4.1 Independent review corrections

The first draft was corrected after an independent review. Verified measurements are from the CircleCI API/export; modeled projections are labeled as such and are not evidence.

- Application duration **326 s is pipeline #318**, not the median; the median is **316.65 s**.
- `pnpm check` and isolated acceptance medians are **n=19**, not n=20.
- Successful workflow median/p90 are **328.97 s / 349.67 s** over 17 successful runs; all-20 median is **319.1 s**.
- Auto-cancel recoverable work is **~2.9%** (107 / 3,738), not ~6.45%, and it is deferred because global cancellation covers `develop`.
- Storage is **2,210 total**: application **1,895** (cache), database **131**, candidate **184** (the last two include artifacts).
- Cache-hit savings are **8–12 s for the writer** and **2–5 s for readers**; a database hit can be slower than a cold install.
- The critical path no longer double counts: known subphases **187.4 s** + residual **~80.1 s** = **~267.5 s**.
- Application RAM peaks at **98%**; memory is not unused.
- Technique status corrections (#4, #7, #15, #16, #23, #31, #39) are recorded in the audit, counts: 15 NA, 7 MISSING, 12 IMPROVE, 4 ALREADY IMPLEMENTED, 4 NEEDS EVIDENCE, 1 UNSAFE.
- Batch 1 is now the application split with all executors `small`; cache, right-sizing, TypeScript/build investigation, sharding and auto-cancel are separate later decisions.

## 5. Batch 1 — split application validation

**Status:** implemented in configuration, evidence, tests and runbooks; measured on one cold and one warm feature run, and carried into Batch 2. The graph below is the Batch 1 target state, with `check:contract` and the migration-history check in `delivery-validation`; Batch 3 later moved only `database-validation` to `medium`, measured it as no faster, and reverted it, so every executor is `small` again. The modeled `~200–220 s` wall was superseded by the measured **219.6 s / 229.1 s**, and any credit effect remains unmeasured and must not be cited as a result.

**Goal:** remove the serial `pnpm check` critical path with a structural job-graph change. No service setting, cache key or resource class changes in this batch.

### 5.1 Changes

1. **Split the application job** into four jobs, all on `small`:

   | Job | Resource | Commands after install |
   |---|---|---|
   | `web-validation` | `small` | `pnpm --filter web lint`, `typecheck`, `test`, `build` |
   | `api-unit-validation` | `small` | `pnpm --filter api lint`, `tsc --noEmit`, `test`, `build` |
   | `api-e2e-validation` | `small` | `pnpm --filter api test:e2e` |
   | `delivery-validation` | `small` | `pnpm test:delivery` |
   | `database-validation` | `small` | unchanged isolated acceptance |
   | `candidate-catalog` | `small` | unchanged, feature only |
   | `validation-gate` | no-op | requires all five validation jobs |

   Keep `check:contract` and the migration-history check in one of the jobs (suggest `web-validation`). The contract check is under 1 s; do not create a separate job for it.

2. **Add a strict `validation-gate`.** It requires `web-validation`, `api-unit-validation`, `api-e2e-validation`, `delivery-validation` and `database-validation`. A `no-op` job costs no compute and is terminal-success only when every required job succeeds. The workflow still fails if `candidate-catalog` fails.

3. **Every split job repeats the existing guards:**
   - checkout and `git rev-parse HEAD` equals `CIRCLE_SHA1`;
   - pinned Node 24.18.0 and pnpm 11.15.0;
   - `pnpm install --frozen-lockfile`;
   - no secrets or hosted database URLs;
   - cache restore before install.

   The duplicated install is deliberate: a workspace fan-out would add a serial `prepare` job and transfer cost. Only one split job saves the cache (suggest `web-validation`); the others restore only. This keeps the existing "exactly one `save_cache`" invariant.

4. **Do not enable auto-cancel and do not change resource classes.** Database remains `small`, so the modeled wall is **~200–220 s**; the split does not by itself remove the ~214 s database branch.

5. **Tests, evidence and docs:**
   - Replace the workflow-specific job-set contract in `scripts/tests/ci-config.test.mjs` with the split sets; keep the exact-SHA, frozen-install, no-secret, single-save and cache-scope assertions.
   - `assertCircleCiEvidence` always derives the canonical set from the workflow; callers cannot supply or narrow it. Require all validation jobs, each exactly once, all terminal-success, all from the evidence pipeline ID. A green gate alone is not evidence.
   - Update the runbook paragraphs that name the job list.
   - Keep workflow names unchanged.

### 5.2 Validation

- One feature-branch push: exactly one `pilot-validation` workflow with the full job set green; one `develop` push: exactly one `protected-branch-validation` workflow green.
- Confirm the gate is `success` only when all five validation jobs are `success`, and that evidence rejects a gate-only or partial set.
- Deliberately fail one cheap job on a disposable branch and confirm the workflow and gate are not green. Revert.
- Confirm test counts: web 756, API unit 635, API e2e 135, delivery 256, database 479 (474 Vitest + 5 Node).
- Confirm every job is in the same CircleCI pipeline and the GitLab external status belongs to the exact source SHA and ref.
- Confirm no job connects to shared DEV/PROD.
- Compare wall against the modeled **~200–220 s**; record the measured value.
- Capture a 7-day usage export; record wall, credits and cache hits.

### 5.3 Rollback

- Restore the single `application-validation` job and its `pnpm check` step.
- Remove the split jobs and the gate.
- Restore the previous evidence script and CI test expectations.
- No service, cache, database or application rollback is required.

## 6. Batch 2 — cache invalidation and retention

**Status:** implemented in `.circleci/config.yml`, the CI tests and the runbooks; **measurement pending**. Storage and hit-rate effects are unmeasured and must not be cited as results.

**Goal:** keep the cache trustworthy and stop paying to retain stale stores, without conflating the change with the job split.

Measured context from the Batch 1 runs and the 30-day usage export:

- The cold run wrote **175 MiB** to `pnpm-v2-untrusted-docs/ci-performance-audit-...`.
- The export attributes **1,895 storage credits** to the application job's cache.
- Batch 1 wall was **219.6 s** cold and **229.1 s** warm; `database-validation` was critical at **216.2 s / 226.3 s**.
- Restores took **6.5–7.7 s**, installs **17–20 s**, and a skipped save about **0.1 s**. Hits did not reliably shorten the workflow, so this batch's rationale is storage and credits, not speed.

### 6.1 Changes

- Keep `protected` / `untrusted` scopes; prefixes are **not** enforced trust boundaries.
- Keep `{{ .Branch }}` in **both** scopes. No evidence yet establishes that a store written on one branch is safe to reuse on another.
- Keep `{{ arch }}`, Node, pnpm, `package.json` and `pnpm-lock.yaml` checksums; append `{{ checksum "pnpm-workspace.yaml" }}` so an install-policy (`allowBuilds`) change cannot reuse a stale store.
- Add job-level `retention: caches: 7d` to `web-validation`, the only writer. Reader jobs do not write and declare no retention.
- Keep one writer; no fallback key, no scope mixing and no `v3` rotation.
- Defer cross-branch sharing: writer trust is not established.

Implemented key shape, identical for restore and save in every cache-aware job:

```yaml
pnpm-v2-<< parameters.cache_scope >>-{{ .Branch }}-linux-{{ arch }}-node24.18.0-pnpm11.15.0-{{ checksum "package.json" }}-{{ checksum "pnpm-lock.yaml" }}-{{ checksum "pnpm-workspace.yaml" }}
```

### 6.2 Validation

- A second push on the same branch restores the untrusted cache; a protected-branch run still uses its own key and never restores an untrusted cache.
- Change `pnpm-workspace.yaml` on a disposable branch and confirm the key misses.
- Confirm `web-validation` is the only job that saves, that its save key equals its restore key, and that only it declares 7-day retention.
- Log the restored key/size; do not fail correctness on a miss.
- Measure hit rate and storage credits over at least one week, including a lockfile change. Replace the modeled storage reduction with the measured number.
- Do not claim a wall gain: Batch 1 hits did not reliably shorten the workflow, and a database hit may be slower than a cold install. Report storage/credits and treat any wall effect as a separate measurement.

### 6.3 Rollback

- Restore the previous cache keys and remove `retention`.
- No database or application rollback is required.

## 7. Batch 3 — benchmark and right-size only the measured critical job

**Status:** **benchmarked and rejected.** `database-validation` was moved from `small` to `medium` on the Batch 1/2 critical-path measurement, timed on a feature run, and reverted: the `medium` run was not faster than `small` and doubled that job's credit rate. Every build job is `small` again and no speedup is claimed.

**Goal:** change a resource class only where the measured split graph shows the critical path.

Measured context from Batch 1/2 (the justification for trying this batch):

- Batch 1 cold: workflow **219.6 s**, `database-validation` **216.2 s**.
- Batch 1 warm: workflow **229.1 s**, `database-validation` **226.3 s**.
- Batch 2 (new cache key): workflow **226.8 s**, `database-validation` **224.0 s**.
- Every application job stayed below **156 s**, so none of them justified a faster executor.

### 7.1 Change under test

- Move **only** `database-validation` from `small` to `medium`, the job measured as the workflow critical path; keep `web-validation`, `api-unit-validation`, `api-e2e-validation`, `delivery-validation` and `candidate-catalog` on `small`.
- No sharding, cache key, retention, workflow graph, job name, auto-cancel or package-script change. The database image, working directory, isolated acceptance command, always-artifact and pipefail behavior were unchanged.
- The modeled **~130–170 s** range was the hypothesis; the **130–140 s** end was the optimistic case. The run was a **new commit**, because the configuration changed, so it was never an exact-SHA comparison against the Batch 1/2 runs.

### 7.2 Measured result — rejected

The `medium` pipeline (`d9c24a6`, pipeline #321) measured:

| Metric | `medium` (#321) | `small` (#319 cold / #319 warm / #320) |
|---|---:|---:|
| Workflow wall | **223.4 s** | 219.6 s / 229.1 s / 226.8 s |
| `database-validation` job | **220.6 s** | 216.2 s / 226.3 s / 224.0 s |
| Isolated PostgreSQL acceptance step | **181.8 s** | 165.5 s / 165.1 s (no step figure for #320) |

- `medium` landed inside the observed `small` run-to-run variance: **not a meaningful wall improvement**.
- `medium` doubles the credit rate per minute for that job, so the same wall time costs about twice the compute for the database job.
- Decision: **reject `medium`, keep `database-validation` on `small`.** Do not cite a speedup, wall value or credit saving for the executor change.
- `medium` was available on the plan (the run executed), which removes the availability question but not the result.

### 7.3 Rollback (applied)

- `database-validation` is back on `small`.
- The CI test expectation was restored: every build job is asserted `small`, and a regression test asserts no build job uses `medium`.
- The runbooks and this plan record the negative result instead of the pending benchmark.
- No other change was required.

## 8. Batch 4 — redundant TypeScript, build and test-initialization investigation

**Status:** **deferred.** The database job remains the critical path at 214.0 s; the longest application job is web at 135.1 s. Removing duplicate TypeScript/build work cannot reduce wall time until the database path changes, and it could reduce coverage. It may be worth a credit-only experiment later, but it is not a safe wall-clock lever now.

**Goal:** determine whether typecheck/build work is duplicated across the split jobs before changing anything.

### 8.1 Investigation

- Measure `tsc --noEmit` and the build's TypeScript pass per job.
- Both app tsconfigs set `incremental: true`; check whether a `.tsbuildinfo` file is produced and whether persisting it across jobs is safe and useful.
- Measure whether parallel typecheck/build contends for CPU on `small`.
- Measure API unit/e2e module import/transform time; sharding without reducing startup cost has limited value.
- Do not adopt a build cache, `.tsbuildinfo` cache or parallel typecheck/build until a clean/full comparison proves no error can be hidden.

### 8.2 Outcome

- Record measured savings. If a change is justified, implement it as its own batch and re-run the full evidence set.
- If not, record the negative result and leave the jobs unchanged.

## 9. Batch 5 — optional database sharding

**Status:** **deferred.** The current pipeline already meets the 200–220 s objective at 216.8 s. Two shards model at roughly 150 s, but add about 7–8 compute credits per run and put the estimated monthly total near the 24k guardrail. It also requires modifying the database harness, proving the file union and extending evidence for parallel runs. Do not implement without an owner decision and a measured credit headroom check.

**Goal:** reduce the database job only if the measured wall and credits after Batch 3 justify it. The modeled target is ~90–100 s per shard; it is not a commitment.

### 9.1 Design

- Add `parallelism: 2` to `database-validation`.
- Each parallel container runs its own `scripts/db/test-isolated.sh`, which creates its own loopback PostgreSQL cluster on port 55440. There is no shared cluster across containers.
- Pass a shard selector to Vitest:

  ```bash
  pnpm --filter api exec vitest run --config vitest.config.database.ts \
    --shard="$((CIRCLE_NODE_INDEX + 1))/${CIRCLE_NODE_TOTAL}"
  ```

- Run the standalone `node --test scripts/db/customer-database.test.mjs` only on `CIRCLE_NODE_INDEX=0`; it creates its own cluster and should not be duplicated.
- `database-security.integration.test.ts` uses the shared cluster created by the shard's `test-isolated.sh`; it must run in exactly one shard. Vitest's file split naturally assigns it once; verify the union.
- Add a guard that fails if `DATABASE_URL`, `MIGRATION_DATABASE_URL` or `SUPABASE_*` service credentials are present in the job.

### 9.2 Isolation requirements (must hold)

1. Each shard has its own PostgreSQL process and data directory.
2. No shard reads or writes another shard's cluster.
3. The union of executed test files equals the full `test/*.integration.test.ts` list; no file runs twice.
4. The standalone customer-database test runs once.
5. No test points at shared DEV/PROD; the existing harness defaults to loopback and a private socket.
6. Failure in one shard fails the job and the workflow; do not use `when: always` to mask it.

### 9.3 Timing-weighted distribution

Start with Vitest `--shard` and measure. If the two shards are unbalanced because `financial-rbac.integration.test.ts` is 31 s while some files are 1–2 s, add JUnit output and `circleci tests run --split-by=timings --timings-type=file`. That requires installing the CircleCI CLI in the job; treat it as a separate change and measure the install cost. Do not introduce Smarter Testing or a paid feature.

### 9.4 Validation

- Log the selected files and test counts per shard; sum equals the non-sharded baseline.
- Run the full suite once without sharding on the same SHA and compare pass/fail counts.
- Confirm the shared-cluster test ran once.
- Compare wall and credits against the measured `small` baseline from Batch 1/2 (workflow 219.6–229.1 s, database job 216.2–226.3 s); the ~90–100 s shard target is modeled and Batch 3's `medium` result does not support it.
- Capture a 7-day usage export before deciding whether to keep sharding.

### 9.5 Rollback

- Remove `parallelism` and the shard arguments.
- Restore the single `test-isolated.sh` invocation.
- No database state to undo; clusters are disposable.

## 10. Deferred policy decision — auto-cancel

Auto-cancel is not part of Batch 1 and should not be enabled as part of a cache or split batch.

- Current state: `autocancel_builds: false`; 1 canceled job in 750; 7 of 112 completed workflows overlapped a newer same-branch run.
- Recoverable remaining work is estimated at ~107 credits / 3,738 = **~2.9%** of completed-workflow compute, before cancellation delay and exemptions. This is much smaller than the earlier ~6.45% claim.
- `main` is the default branch and is excluded. `develop` is non-default and **can** be canceled, so enabling global auto-cancel would discard validation of merged SHAs that may be used as exact-release evidence.
- If the team later wants cancellation, decide it explicitly as a policy change: rerun or record evidence for a specific `develop` SHA before the next push, and do not cancel any future release/deploy workflow.

## 11. Deferred later option — conditional execution

Do not start this before the split, cache and measurement batches are stable. The repository has already seen a no-workflow pipeline from an MR-only trigger experiment.

Safe candidates:

- Run `candidate-catalog` only when `supabase/migrations/**`, `scripts/db/catalogs/**` or the catalog scripts change.
- Add a docs-only fast path that still reports an explicit validation result.
- Use pnpm `--filter ...[origin/develop]` for affected-package tests, with a full run on protected branches.

Requirements:

- A path map with a test proving every production path maps to a scope.
- A "not applicable" result that is explicit, not a silent skip.
- No use of `[skip ci]` for MRs; GitLab disallows skipped pipelines for merge.
- Full validation on `develop` and `main`, and on any SQL/security/migration change.
- Owner approval of the coverage change before implementation.

## 12. Required status and evidence integration

- GitLab currently enforces pipeline success, not a named job allow-list. The CircleCI workflow status is the external status.
- Keep `pilot-validation` and `protected-branch-validation` names so existing status association is preserved.
- Add `validation-gate` as the single named result if the team wants a job-level check. It must require every validation job; a gate that requires only a subset is not acceptable.
- A CircleCI job with `requires` does not prove that filtered dependencies ran. Keep mandatory validation jobs unfiltered and certify the exact job set in evidence.
- Keep `scripts/ci/circleci-evidence.mjs` strict: exact SHA, ref, pipeline ID, project ID, workflow, each required job exactly once, every job from the evidence pipeline, all terminal-success. Reject unknown workflows and unknown job sets; require the candidate catalog in pilot evidence and forbid it in protected evidence.
- Keep `allow_merge_on_skipped_pipeline: false` and "Pipelines must succeed" enabled.
- A green workflow provides validation evidence only. CI delivery remains disabled. The owner controls delivery by default. See [standing authorization](../../AGENTS.md#standing-authorization) for reviewed steps in an explicitly authorized production release.

## 13. Safety and regression risks

| Risk | Mitigation |
|---|---|
| A split job is accidentally omitted from the gate | Test asserts the gate's `requires` list equals the full validation set; a deliberate failing job proves the workflow cannot be green. |
| Evidence is green only at the gate | Require every underlying validation job, each exactly once and terminal-success, from the same pipeline. |
| Cache scope leak | Keep `protected`/`untrusted` and `.Branch` in the key; keep the "no cross-scope fallback" test; do not share a store across branches until writer trust is established. |
| Cache poisoning of a shared key | pnpm verifies package integrity against the frozen lockfile; do not cache `node_modules`; keep the scope boundary and one writer. |
| Cache key misses an install-policy change | Include `pnpm-workspace.yaml` and `allowBuilds` in invalidation. |
| `medium` exceeds the Free plan or buys nothing | Batch 3 measured `medium` on this job as no faster at twice the credit rate; it is reverted. Re-measure before any future executor change and monitor usage. |
| Auto-cancel removes needed evidence | Keep it deferred; `main` is excluded; `develop` is cancellable, so decide the policy explicitly and rerun a specific SHA if needed. |
| Database shards share state | Each container creates its own cluster; run the shared-cluster test once; prove file union and test counts. |
| Changed-file filter misses a boundary | Full protected run; explicit path map; owner approval; no silent skip. |
| Evidence script weakened to make the new graph pass | Require the full job set and all terminal-success; review the diff explicitly. |
| Local checks used as a merge substitute | CI remains the exact-SHA gate; local focused checks are developer feedback only. |

## 14. Rollback

1. **Config rollback:** restore `.circleci/config.yml`, `scripts/tests/ci-config.test.mjs`, `scripts/ci/circleci-evidence.mjs` and the CI runbook paragraphs from the baseline commit `d0ecb46862566f8e4316d3a6f58cfd624f3f1008`.
2. **CircleCI service settings:** restore resource classes to `small`; keep auto-cancel off unless a separate policy decision enabled it; remove any new job names from manual evidence.
3. **Cache:** restore the previous keys and remove `retention`; do not rotate the prefix unless the cache is deliberately being reset.
4. **Database sharding:** remove `parallelism` and the shard arguments; restore the single test-isolated run.
5. **GitLab:** do not disable "Pipelines must succeed" or allow skipped pipelines as a workaround. If the new workflow cannot produce a green external status, keep the old workflow/job names until it can.
6. **No SQL rollback:** no migration, hosted database or application state is changed by this plan.

## 15. Ordered implementation checklist

### Before Batch 1

- [ ] Owner approves the split target and the job-set contract.
- [ ] Confirm the current cache/storage usage and the 30-day export baseline.
- [ ] Confirm no release/deploy workflow depends on an older `develop` run.

### Batch 1

- [ ] Add the four split application jobs and `validation-gate`.
- [ ] Keep all executors `small`; do not enable auto-cancel.
- [ ] Update evidence script and CI tests; prove the gate cannot pass with a failed or missing job.
- [ ] Green feature and `develop` runs; verify test counts, exact SHA and the same-pipeline job set.
- [ ] Record measured wall against the modeled ~200–220 s.

### Batch 2

- [x] Keep `.Branch` in both scopes; cross-branch sharing deferred because writer trust is not established.
- [x] Add `pnpm-workspace.yaml` invalidation and 7-day job-level retention on the single writer.
- [x] Keep one writer and no broad fallback; no `v3` rotation unless deliberately resetting.
- [ ] Measure hit rate and storage over at least a week; replace modeled storage numbers.

### Batch 3

- [x] Identify the measured critical job: `database-validation` at 216.2–226.3 s of a 219.6–229.1 s wall.
- [x] Right-size only that job, to `medium`; every application job stayed below 156 s and remained `small`.
- [x] Benchmark the `medium` commit — a new commit, so not an exact-SHA comparison: workflow **223.4 s**, database **220.6 s**, acceptance **181.8 s**, inside the `small` range (216.2 / 226.3 / 224.0 s) at twice the credit rate.
- [x] Reject `medium` and revert `database-validation` to `small`; restore the CI test and runbook wording. Final state: all six build jobs `small`, no `medium` job.

### Batch 4

- [ ] **Deferred.** The database job is critical at 214.0 s and the longest application job is 135.1 s, so duplicate TypeScript/build work cannot reduce wall time. Revisit only as a credit-only experiment with full coverage proof.
- [ ] Measure typecheck/build duplication and `.tsbuildinfo` persistence.
- [ ] Prove a clean/full comparison before adopting any incremental or parallel change.

### Batch 5 (optional)

- [ ] **Deferred.** The current 216.8 s pipeline meets the 200–220 s objective. Two shards model at ~150 s but add ~7–8 compute credits/run and approach the 24k guardrail. Owner decision required.
- [ ] Decide from measured credits whether two database shards are worth it.
- [ ] Prove file union, test counts, single shared-cluster run, no DEV.
- [ ] Confirm the modeled ~150 s shard case is not treated as a commitment.

### Deferred (separate approval)

- [ ] Decide the auto-cancel policy separately; do not bundle it with Batch 1.
- [ ] Certify dynamic-config/status behavior before any conditional execution.
- [ ] Add path map and explicit "not applicable" result.
- [ ] Owner approves the coverage change.
- [ ] Full protected validation remains mandatory.

## 16. Acceptance criteria for the optimized pipeline

- All 43 techniques have a recorded verdict; see the audit.
- CircleCI remains the only CI engine; no GitHub Actions/Blacksmith migration.
- No test, tenant-isolation, RLS, authentication, onboarding or migration-history coverage is removed.
- No shared DEV/PROD database access; no new credentials in validation jobs.
- Exact-SHA checkout and frozen-lockfile install remain in every job.
- One trustworthy terminal result (`validation-gate` or the workflow status) requires every validation job, certified as an exact job set from one pipeline.
- Wall time and credits are measured after each batch, not assumed.
- Rollback is config-only and does not touch SQL or hosted data.

## 17. Final decision

The current branch is ready for owner review, not merge. Post-split small-executor runs measured **205.5–235.7 s** (run #324: **205.5 s**, database **202.6 s**; run #323: **235.7 s**, database **232.7 s**; run #322: **216.8 s**, database **214.0 s**), a **28–38%** reduction from the 328.97 s baseline. The longest application job (web) was **135.1 s**. The modeled monthly cost is **~20.4k credits** (61.0 compute credits/workflow × 313 plus ~1.3k modeled storage), pending the 7-day usage export; this is inside the 24k guardrail but must be confirmed from billed usage.

The verified changes are:

1. Batch 0: corrected audit/evidence contract and exact workflow job-set enforcement.
2. Batch 1: split application validation into four jobs plus a strict gate, all `small`.
3. Batch 2: workspace-policy cache invalidation and 7-day writer retention, branch-scoped trust preserved.
4. Batch 3: `medium` database benchmark rejected and reverted; no executor change remains.

Batch 4 (duplicate TypeScript/build work) and Batch 5 (database sharding) are deferred. Batch 4 cannot improve the current critical path; Batch 5 is a larger, costlier change that needs an owner decision and measured credit headroom. Auto-cancel remains disabled and is a separate policy decision. Do not merge, deploy or release from this branch without the owner's review and the post-merge protected-workflow check.
