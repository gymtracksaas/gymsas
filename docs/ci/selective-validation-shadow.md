# Selective validation change detector (shadow)

**Status:** shadow only. `scripts/ci/change-detector.mjs` classifies a merge request diff into a full or selective validation plan, but no CircleCI workflow, required job set or evidence contract consumes it. `pilot-validation` and `protected-branch-validation` keep running every validation job unchanged.

## Purpose

A docs-only tip commit must never hide earlier application changes. The detector therefore computes `git merge-base HEAD <baseRef>` and classifies every path in `mergeBase..HEAD`, not `HEAD~1..HEAD`. This is the exact failure mode behind the #449 investigation: commit 1 changed `apps/web/src/app/page.tsx`, commit 2 changed only `docs/simple-delivery.md`, and a tip-only check would have reported "docs only".

`scripts/ci/change-detector.test.mjs` includes a real temporary repository that reproduces that shape and asserts the plan still selects `web-validation` and `member-browser-validation`.

## Running it

```bash
node scripts/ci/change-detector.mjs
node scripts/ci/change-detector.mjs --base origin/develop --branch feature/12-example
node scripts/ci/change-detector.mjs --base origin/develop --json
```

The default base is `origin/develop`. The CLI resolves the base ref, merge base and head SHA, prints the changed paths and the plan, and exits 0 with a fail-closed plan when Git input is unavailable. A malformed invocation exits non-zero. `--json` prints the complete plan plus `baseSha`.

The plan names only the six validation jobs: `web-validation`, `api-unit-validation`, `api-e2e-validation`, `delivery-validation`, `database-validation` and `member-browser-validation`. `validation-gate` and `candidate-catalog` remain owned by the existing workflow graph and are outside this plan.

## Classification rules

Every rule falls back to `mode: "full"` with all six jobs selected and an empty `skippedJobs` list.

| Input | Mode |
|---|---|
| Branch `develop` or `main` (with or without `refs/heads/`), or a missing/empty branch, head SHA, base ref, merge base or changed-path list | full |
| `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, any nested `package.json` | full |
| `.circleci/*`, `playwright.config.*`, `tsconfig*.json` | full |
| `supabase/*` (SQL and migrations) | full |
| `docs/customer-domain-api-contract.yaml`, `docs/payment-periods*` | full |
| `scripts/db/*`, `scripts/ci/*`, `scripts/delivery/*`, `scripts/qa/*` | full |
| `docker/*` | full |
| Any path segment indicating auth, authorization, permission, RBAC, security, secrets, sessions, identity, grants, RLS, credentials, CSRF, migrations, SQL, database or Supabase | full |
| All remaining paths are prose Markdown: `docs/**/*.md` plus root `README.md`, `AGENTS.md`, `REVIEW.md`, `CONTEXT.md` | selective, no job selected |
| All remaining paths are under `apps/web/` | selective, `web-validation` and `member-browser-validation` |
| All remaining paths are `apps/api/{src,test,test-support}/**` TypeScript or JSON | selective, `api-unit-validation` and `api-e2e-validation` |
| Anything else | full |

Prose docs may accompany web or API changes; they do not widen the scope. A change set that mixes web and API application paths, or contains any path outside the allowlist, is full. Selective plans record a non-empty reason for every skipped job in `reasons`.

## Gate reconciliation

`reconcileGatePlan(plan, actualJobs)` is the verifier a future gate would use. It accepts a job as skipped only when the plan is selective, the plan head SHA is present, and the job appears in `skippedJobs` with a non-empty reason. It rejects:

- an unaccounted or duplicate job name in the plan;
- a selected job that is missing from the actual jobs;
- a non-success job status;
- a job that the plan does not list;
- an actual run whose `headSha` differs from the planned head.

`actualJobs` is either an array of names/`{ name, status }` entries or `{ headSha, jobs }`.

## Shadow placement

Add the detector beside the existing full workflow only as non-required reporting, for example a step that publishes its JSON for the MR. Do not add it to `validation-gate.requires`, do not remove or filter any existing job, and do not change the evidence contract. The existing `pilot-validation` remains authoritative for merge readiness during the shadow period.

Record on each candidate MR:

- the plan `mode`, `selectedJobs` and `skippedJobs`;
- the full run's actual job outcomes;
- the elapsed time from push to the first terminal validation signal for the full workflow and, separately, the projected selective path;
- any selective skip whose job failed in the full run.

## Promotion criteria

Promotion is an owner decision and requires observed evidence, not this guide alone:

1. Replay the detector over historical merge requests, including #449 and other MRs whose last commit touched only documentation. The replay must confirm the detector sees the whole MR diff, and no selective plan may have skipped a job that failed in that MR's full run. Zero missed failures is the bar.
2. Measure first-feedback latency for the candidate selective path against the current full workflow on comparable revisions. Report p50 and p90 from recorded runs; do not claim an improvement from a single observation.
3. Confirm no classification can hide a protected branch, contract, migration, security, authorization or delivery change, and that every skip carries a reason.
4. Obtain the owner's authorization for the workflow change. Shadow evidence alone does not authorize promotion.

## Lockstep files if promoted

Promotion changes the authoritative job set, so these files must be updated and reviewed together in one change:

- `.circleci/config.yml` (`validation-gate` requirements and any conditional job graph);
- `scripts/ci/circleci-evidence.mjs` (required job sets per workflow);
- `scripts/delivery/circleci-collector.mjs` (execution and job-set collection expectations);
- `scripts/delivery/evidence-contract.test.mjs`;
- `scripts/tests/ci-config.test.mjs`.

`protected-branch-validation` for `develop` and `main` stays 100% full forever. It must never select a plan from this detector, including when the detector would classify the change as documentation-only.

## Current limits

- The detector reads Git only. Uncommitted working-tree changes are outside the plan, as are uncommitted files; commit before evaluating an MR.
- Path segment matching is intentionally broad. A file such as `apps/web/src/lib/auth/session.ts` or `apps/api/src/database/database.service.ts` forces full validation even when a narrower plan might be defensible.
- The plan covers the six validation jobs only. Any future required job must be added to `VALIDATION_JOBS`, the fail-closed tests and the reconciliation expectations before it can be skipped safely.
