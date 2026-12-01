# E2E and CI verification decision, 1 December 2026

The 63-case anonymous-access smoke passed on Member shard 3 with verified build reuse. The four-vCPU PostgreSQL job finished in 71 seconds, and Member shard 2 became the slowest required job.

## Why develop ran twice

The baseline was `refs/heads/develop` at `7b1f640dc83b2537720ea40662dad4ea376f1e09`. One webhook created CircleCI pipeline 55 (`d6fa6403-3be4-442b-b691-a1981b0ac068`). Its first workflow ran API HTTP and delivery successfully. Bridge job 406 was unauthorized, had no start timestamp or retrievable step log, and its gate never ran. The second workflow in **the same pipeline** carries CircleCI’s tag `rerun-workflow-from-beginning`. Job 410 printed the dispatch receipt for Actions run 46472182781. Only that matching downstream run was observed. GitLab reported 457 seconds between pipeline creation and completion, including the first attempt and the interval before the rerun. [GitLab pipeline](https://gitlab.com/trackgym101/gymsas/-/pipelines/3133783691) · [First attempt](https://app.circleci.com/workflow/24d7b9d0-eee4-44e8-8c4b-394faf87975c) · [Rerun](https://app.circleci.com/workflow/df9a7ae1-e4eb-4e3d-86f1-07d6465e9027)

The project, context list and context restrictions were readable through the CircleCI API. The current `gymtrack-actions-pilot` context has group and project restrictions and the expression `pipeline.git.branch == "develop" and not job.ssh.enabled`. The logs command returned HTTP 404 for job 406 and returned the source SHA and dispatch receipt for job 410. The project trigger-list request returned HTTP 404. The owner policy decision endpoint returned HTTP 403 for the incident window. Those readbacks show the current controls and the rerun outcome. An organization administrator needs the audit CSV for 30 November, around 17:16–17:20 UTC, to investigate the historical denial and rerun actor. Trigger settings were left in place. [CircleCI API](https://circleci.com/docs/api/v2/) · [Audit log export](https://circleci.com/docs/guides/security/audit-logs/)

## Required-path timings

| Observed metric | Full feature route, !205 head | Shared develop route, merged !205 |
|---|---:|---:|
| Pushes / workflow attempts / successful attempts | 1 / 1 / 1 | 1 / 2 / 1 |
| Commit timestamp to GitLab pipeline finish | 374 s | 460 s |
| Successful CircleCI workflow elapsed | 370 s | 257 s |
| CircleCI per-job queue median, measured jobs | 2.5 s (7) | 1.8 s (5 across both attempts) |
| CircleCI job runtime sum, successful attempt | 22.1 min | 9.1 min |
| Additional CircleCI job runtime in first attempt | — | 4.6 min |
| GitHub-hosted / Blacksmith job runtime sum, success | — | 4.4 / 13.2 min |
| Last required workload | Member browser, 366 s | PostgreSQL, 206 s |

The feature run was classified cold by the collector. Shared cache classification was unknown. Job-runtime sums are elapsed job minutes before billing multipliers or rounding. The CircleCI bridge includes waiting for GitHub. These are distinct revisions and workloads, including a feature-only candidate catalog. One observation per route establishes neither typical savings nor a cost reduction. [Feature MR](https://gitlab.com/trackgym101/gymsas/-/merge_requests/205) · [Feature workflow](https://app.circleci.com/workflow/6d262c9e-0f68-4ce1-a374-a0f990c04e24) · [Downstream jobs, logs and artifacts](https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/runs/46472182781)

The seven matrix jobs at approved workflow revision `6265718be1a9e588a0e07b8e3a49f9feb201588f` were web (133 s), API unit (113 s), database (206 s) and the four shards below. The last shard finished 14 seconds before database. The Actions gate took another 12 seconds. Report jobs were skipped as configured. [Pinned workflow](https://github.com/EGA-BUILDS/gymtrack-ci-cd/blob/6265718be1a9e588a0e07b8e3a49f9feb201588f/.github/workflows/gymtrack-validation.yml)

| Member shard | Tests passed | Job | Checkout | Toolchain and frozen install | API build | Web build | Playwright invocation | Receipt upload |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 27 | 161 s | 2 s | 14 s | 10 s | 31 s | 65 s | 2 s |
| 2 | 19 | 194 s | 2 s | 22 s | 14 s | 36 s | 75 s | 2 s |
| 3 | 26 | 104 s | 1 s | 10 s | 9 s | 24 s | 30 s | 1 s |
| 4 | 19 | 129 s | 5 s | 15 s | 9 s | 20 s | 43 s | 2 s |

All 91 Member IDs matched the unsharded inventory exactly once. Each receipt matched the application SHA and reported zero failed and skipped. The builds overlap. Chromium setup and template bootstrap sit inside the browser step and have no separate public receipt phase. On shard 3 the log places the completed Chromium headless download about 15 s after workspace install. Browser shards started 11–14 s after the planning job finished, including scheduling and startup. Raw phase boundaries and per-job timestamps are available from the linked run.

## Focused smoke

The existing local fixture harness ran the following selection on the clean baseline with Node 24.18.0, pnpm 11.15.0, PostgreSQL 17 and locked Playwright 1.64.1. The frozen install, E2E lint and E2E typecheck passed.

```sh
pnpm qa:journeys --project=chromium-desktop --project=chromium-mobile --project=api authentication.spec.ts authorization.spec.ts
```

| Project | Spec | Discovered / passed / failed / skipped |
|---|---|---:|
| chromium-desktop | authentication.spec.ts | 16 / 16 / 0 / 0 |
| chromium-mobile | authentication.spec.ts | 16 / 16 / 0 / 0 |
| api | authorization.spec.ts | 31 / 31 / 0 / 0 |

The first run took 95.0 s from manifest start to finish, including concurrent API/web builds (23.9/59.3 s), database bootstrap (3.2 s) and Playwright (31.8 s). A second invocation with `--reuse-build` and a fresh output directory took 37.8 s on the same checkout. Both discovered 63 unique IDs and verified cleanup. The authentication cases cover anonymous navigation, sign-in redirects and recoverable provider errors on two viewports. The API cases cover anonymous requests, malformed bearer rejection and process health. These runs exercised local fixture Auth. Hosted acceptance remains separate.


## Proposed workflow and verification

[CI workflow PR](https://github.com/EGA-BUILDS/gymtrack-ci-cd/pull/1) adds a sequential smoke step after Member shard 3 on four-shard runs. Discovery and execution inventories must match the result IDs exactly. Every result must pass on its only attempt. The aggregate requires one current-attempt receipt with the source SHA, successful cleanup, 63 distinct passing IDs and the exact three project/spec counts. The four Member receipts still have their independent inventory union check. Local verification at `1f6c512` ran Member shard 3 (26 passed in 117.7 s) followed by smoke (63 passed in 42.1 s, Playwright 37.1 s), with verified build reuse and successful database cleanup. The workflow's receipt generation and gate accepted that run. Fixture tests rejected absent, duplicated, stale, skipped and failed evidence.

The same PR moved `database-validation` from two to four Blacksmith vCPUs. [Run 46472182781 job logs](https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/runs/46472182781/job/142036780637) show 7 s for job/container start, 9 s for prerequisites, 2 s for checkout, 24 s for pinned toolchain and install (19.3 s for pnpm), 156 s for PostgreSQL acceptance, 2 s for upload and 6 s for teardown/accounting. Acceptance took about 2.7 s to reach the first Vitest start, then 125.06 s for 523 integration cases and 9.06 s for 38 security cases. Migration rehearsal and other acceptance commands used the remainder. The logs do not isolate per-file migration time or measure CPU contention. More cores may reduce contention during the concurrent integration batch. The hosted measurements below compare one run per revision.

## Hosted results after MR 209

[Actions run 46623607766](https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/runs/46623607766) passed in 185 s for application SHA `f3a12aa70458531689d522098b2987c7e0d2f622` and workflow SHA `b4ff63d21a4ff6b540fd2a2279d0cab0e09cd0fb`. The database job went from 206 s on the earlier two-vCPU run to 71 s on four vCPUs. Web validation took 126 s and API unit validation took 112 s. Shard 3 ran all 63 smoke cases in a 16 s step, including discovery and receipt generation, and took 129 s overall.

CircleCI pipeline 67 contained one `develop-shared-validation` workflow and one shared dispatch. Bridge job 489 failed while reading `attempts/1/jobs` immediately after the run completed. All 11 expected jobs were present on a later read, including the skipped `report-finish`. The bridge now allows five retries at three-second intervals only when `report-finish` is missing or a required job is `pending`, `queued`, or `in_progress` with a `null` conclusion. It fails immediately on any other omission or terminal mismatch and reports allowlisted job names, statuses and conclusions (using `unexpected` for unknown values). [CircleCI workflow](https://app.circleci.com/workflow/7521ba04-afb3-4e75-ab90-c79c224822c1)

| Member shard | Tests passed | Job | Toolchain and install | Install finish to Chromium headless download finish | API / web build (overlap) | Playwright runner |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 27 | 115 s | 8 s | 11 s | 4.8 / 13.8 s | 61.7 s |
| 2 | 19 | 159 s | 23 s | 32 s | 11.2 / 22.8 s | 54.6 s |
| 3 | 26 | 129 s | 21 s | 20 s | 8.3 / 19.6 s | 22.8 s |
| 4 | 19 | 125 s | 17 s | 19 s | 10.0 / 23.4 s | 39.1 s |

The hosted receipts matched all 91 unsharded Member IDs exactly once. Shard 2 ran six authenticated-interaction cases (9.2 s of reported case time), five Member picker cases (13.1 s), two membership validity cases (3.5 s) and one each for cash checkout (4.6 s), Member list (1.9 s), membership deadlines (6.9 s), membership recovery (2.9 s), the Owner journey (5.0 s) and plan lifecycle (3.7 s). Its 44 s gap over shard 1 came from work outside the Playwright runner. Its 34 s gap over shard 4 included about 15.5 s in the runner and about 19 s in the combined toolchain/install and browser setup interval. Those setup timings varied across runners through all four shards. The current split preserves the verified inventory and leaves shard 3 capacity for smoke. These measurements do not establish a faster split. [Shard 2 logs](https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/runs/46623607766/job/142559509082)

The bridge is pinned to merged GitHub `main` SHA `d2e629b4fa578a1974465fdadff001ec277c551d` ([PR #2](https://github.com/EGA-BUILDS/gymtrack-ci-cd/pull/2)). During any mismatch between the pinned SHA and GitHub `main`, the bridge rejects the workflow revision mismatch.

## Feature pilot prerequisites

The pilot is inactive. It needs an owner-selected same-project feature MR and a dispatcher that executes protected configuration independently of feature-controlled CircleCI config, code and caches. The live context restriction only permits `develop`. Adding a branch to the context or changing the job to fetch a trusted script would leave the feature-controlled job configuration able to use that context. Keep the dispatch token in the protected dispatcher and retain full CircleCI coverage until the trust boundary is verified. The ordinary feature route still requires `candidate-catalog` and `main` still uses `protected-branch-validation`.

Before activating the pilot, resolve the MR IID, same-project source ref, live SHA and GitLab-selected pipeline from the provider. Require the approved GitHub SHA, exact run ID and job set, database evidence, four Member receipts and smoke receipt. Confirm that API HTTP, delivery/migration history and candidate catalog still run in CircleCI, and run positive, failed-check, missing-receipt and new-push controls against the selected pipeline. Compare timing and cost using comparable successful samples. Preserve [release gate #22](https://gitlab.com/trackgym101/gymsas/-/issues/22).

## Web lint

`pnpm lint:web` runs the diff standards check and Oxlint 1.95.0, the version pinned by the API. The config keeps Next, React, Hooks, a11y and TypeScript checks at their existing levels. JavaScript rule adapters cover checks without an equivalent in the pinned engine. The local JSON rule rejects typed assignments using either property syntax and accepts `unknown`. The parity tests exercise both syntaxes, the exception and representative framework and TypeScript checks. Web typegen, typechecking, tests and build remain part of required CI.

On the same development VM with dependencies already installed, the first and immediate repeat runs of `pnpm lint:web` took 22.829 s and 19.579 s with ESLint, and 11.735 s and 11.689 s with Oxlint. These are single wall-clock samples that include the diff standards check. The first run used a fresh lint process without a filesystem cache reset.
