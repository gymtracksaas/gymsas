# E2E and CI verification decision, 1 December 2026

Pilot the 63-case anonymous-access smoke sequentially on Member shard 3 using the harness’s verified build reuse. That shard finished 106 seconds before PostgreSQL, the last required matrix job. The same smoke took 38 seconds locally with verified builds. This is a placement hypothesis from one run. Benchmark it on Blacksmith before changing shard balance, images or runner ownership.

## Why develop ran twice

The baseline was `refs/heads/develop` at `7b1f640dc83b2537720ea40662dad4ea376f1e09`. One webhook created CircleCI pipeline 55 (`d6fa6403-3be4-442b-b691-a1981b0ac068`). Its first workflow ran API HTTP and delivery successfully. Bridge job 406 was unauthorized, had no start timestamp or retrievable step log, and its gate never ran. The second workflow in **the same pipeline** carries CircleCI’s tag `rerun-workflow-from-beginning`. Job 410 printed the dispatch receipt for Actions run 46472182781. Only that matching downstream run was observed. GitLab reported 457 seconds between pipeline creation and completion, including the first attempt and the interval before the rerun. [GitLab pipeline](https://gitlab.com/trackgym101/gymsas/-/pipelines/3133783691) · [First attempt](https://app.circleci.com/workflow/24d7b9d0-eee4-44e8-8c4b-394faf87975c) · [Rerun](https://app.circleci.com/workflow/df9a7ae1-e4eb-4e3d-86f1-07d6465e9027)

Keep the trigger configuration. The two workflows are explained by the rerun. Which authorization restriction denied the original bridge and who or what initiated the rerun remain unknown. Check the restricted context’s audit history at 17:16 UTC on 30 November. The successful rerun demonstrates access at 17:20 UTC. Account-wide trigger settings were not verified. CircleCI’s documented trigger-list endpoint has limited provider support. [CircleCI API](https://circleci.com/docs/api/v2/) · [Rerun semantics](https://circleci.com/docs/guides/toolkit/api-v1-migration-guide/)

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

## Pilot and decision criteria

1. In the CI repository, run this smoke after shard 3 under the same unprivileged account and Chromium installation. Use a fresh output directory, verified local build reuse, one worker and a separate database lifecycle. Discover the two specs for the three named projects before execution. Require each project/spec pair, distinct IDs, exactly one passing result per expected ID, matching SHA and successful cleanup. Upload only sanitized IDs/counts and timings in a separate smoke receipt. Keep the four Member receipts and their existing union comparison. The trusted aggregate must reject absent, duplicated, skipped, failed and stale smoke evidence. Publish the coordinated workflow revision and update the app bridge pin together. [Journey runner](../../scripts/qa/run-journeys.mjs) · [Bridge](../../scripts/ci/github-shared-validation.mjs) · [Playwright CI guidance](https://playwright.dev/docs/ci)
2. Repeat the same head, runner class and inventory with sequential smoke and a separate required smoke job if placement adds material time. Record the sample size, queue, cache state, commit-to-green, receipt timings, total runner minutes and failed attempts. Use medians across comparable successful attempts. Keep sequential placement only if it preserves coverage and beats the standalone job on time or cost. A shared build producer would add queue, transfer and provenance checks to every shard. The measured critical path gives no reason to introduce that dependency now.
3. Pilot one allowlisted same-project feature MR only after the smoke gate is verified. A protected dispatcher must resolve the MR IID, source project/ref/current SHA and selected GitLab pipeline independently, then dispatch that exact head and verify the returned run ID, approved CI SHA, seven matrix jobs, database evidence, four Member receipts and smoke receipt. Keep the bridge credential out of feature-supplied config, scripts and caches. Scope checkout credentials to source fetch. CircleCI retains API HTTP, delivery/migration history, candidate catalog and the single aggregate status. Keep normal features on the full CircleCI route and prove the selected head takes exactly one route.
4. Record a passing head, deliberate check failure, missing receipt and new push after prior green against GitLab’s selected head pipeline. Restore the full CircleCI feature route if evidence is weaker or timing/cost regresses without an accepted benefit. Preserve native GitLab suppression and release gate #22 on the actual merged main SHA. The feature pilot, its negative controls and a production rollout have not been executed. [Release gate](https://gitlab.com/trackgym101/gymsas/-/issues/22) · [Shipping evidence procedure](../agents/git-ci-shipping.md)
5. Keep web and API verification in place. A separate web Oxlint proposal needs rule-parity fixtures for both JSON access syntaxes and the unknown exception, Next/React/Hooks/a11y coverage, ignores, severities, and cold/repeat timings against ESLint. Retain web typegen, typecheck, tests, build and the server-only compiler regression for boundary changes. Retain API type-aware lint, typecheck, Nest build, unit/HTTP tests and real PostgreSQL acceptance.
