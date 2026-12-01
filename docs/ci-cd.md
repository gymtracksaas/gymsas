# Gymtrack CI/CD architecture

**CircleCI runs application validation and owns the required GitLab pipeline status.** GitLab hosts the application repository (`trackgym101/gymsas`) and enforces **Pipelines must succeed** (skipped pipelines disallowed). On `develop`, CircleCI dispatches web, API unit, isolated PostgreSQL, and sharded Member Playwright checks to GitHub Actions and Blacksmith while keeping API HTTP and delivery validation on CircleCI. Vercel deployments and configuration delivery run on separate paths.

The shared bridge checks the first dispatched attempt and exact job set. After the run completes, it retries the attempt’s job list up to five times at three-second intervals only when `report-finish` is missing or a required job is still `pending`, `queued`, or `in_progress` with a `null` conclusion. Any other omission or terminal mismatch fails immediately with allowlisted diagnostics. See the [verification handoff](ci/e2e-verification-handoff.md#hosted-results-after-mr-209) for hosted timings, smoke evidence and the workflow pin.

## Application CI workflows

The branch's [.circleci/config.yml](../.circleci/config.yml) selects the workflow by push target. [.gitlab-ci.yml](../.gitlab-ci.yml) suppresses native GitLab runner jobs. MR events, tags (`prod-v*`), and reserved delivery branches (`ops/delivery-policy`, `ops/delivery-state`) select no workflow.

| Push target | CircleCI workflow | Required validation |
| --- | --- | --- |
| Feature branch | `pilot-validation` | Six CircleCI validation jobs (`web-validation`, `api-unit-validation`, `api-e2e-validation`, `delivery-validation`, `database-validation`, `member-browser-validation`), `candidate-catalog`, and `validation-gate` (8 jobs) |
| `develop` | `develop-shared-validation` | `github-shared-validation` (dispatches exact GitLab SHA to [gymtrack-validation.yml](https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/gymtrack-validation.yml) on GitHub Actions + Blacksmith), `api-e2e-validation`, `delivery-validation`, and `validation-gate` (4 CircleCI jobs + verified Actions run & receipts) |
| `main` | `protected-branch-validation` | Six CircleCI validation jobs and `validation-gate` (7 jobs; `candidate-catalog` absent) |

### Job coverage

| Job | Coverage |
| --- | --- |
| `web-validation` | Web lint, type checks, tests, and build |
| `api-unit-validation` | API lint, type checks, unit tests, and build |
| `api-e2e-validation` | API HTTP tests |
| `delivery-validation` | Delivery contracts, delivery script tests, and migration/catalog history |
| `database-validation` | Disposable PostgreSQL 17 acceptance, including access and RLS checks |
| `member-browser-validation` | E2E lint and type checks, plus the bounded Member Playwright journey in a disposable app environment (sharded across 4 Blacksmith runners on `develop`) |
| `candidate-catalog` | Regenerates candidate catalogs and checks reproducibility (feature branches only) |
| `validation-gate` | Aggregates the workflow's required jobs and reports final status to GitLab |

### Verify an MR or branch from a local checkout

1. Get the current source SHA, ref, and selected pipeline ID from GitLab.
2. Run `pnpm ci:status`, `pnpm ci:logs`, and `pnpm ci:evidence` per [Git/CI shipping](agents/git-ci-shipping.md#verify-circleci-from-a-local-checkout).
3. For `develop`, verify both the 4 CircleCI jobs and the linked GitHub Actions run/receipts for the exact GitLab SHA.
4. Record exact-SHA CI evidence and review/authorization in the MR. A Vercel preview status is deployment evidence, not CI validation.

## Deployments, configuration, and SQL

| Path | What runs today |
| --- | --- |
| DEV previews | Vercel Git integration builds web and API previews independently of CircleCI. |
| PROD rollout | Authorized operator or rollout agent follows [docs/production/rollout.md](production/rollout.md): auto-assign OFF on `main`, `develop` → `main` merge, `protected-branch-validation`, `prod-v*` tag, PROD SQL apply, staged Vercel builds (`--skip-domain`), staged smoke, manual promotion, live smoke, and GitLab Release record. |
| Environment configuration | Separate [configuration repository](https://github.com/trackgym101/-gymsas-config) (`main`) validated by GitHub Actions; DEV config sync is gated by `CONFIG_DEV_DELIVERY_ENABLED=true`. |
| SQL migrations | DEV migrations follow [docs/database-migrations.md](database-migrations.md); PROD migrations follow [docs/production/rollout.md](production/rollout.md) and [docs/production/database-release.md](production/database-release.md). |

See [simple-delivery.md](simple-delivery.md) for active vs. retired publishing routes and [circleci-cutover.md](agents/circleci-cutover.md) for trigger checks.
