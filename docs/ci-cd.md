# Gymtrack CI/CD architecture

Verified on 2026-11-30 against the application repository’s `develop` and `main` configuration, the GitLab merge settings, and the recorded three-provider pilot.

**CircleCI runs default application validation.** GitLab hosts the application and enforces the pipeline result. GitHub Actions and Blacksmith ran part of the suite in a successful, limited pilot. Vercel Git deployments and configuration delivery have their own paths.

## Default application CI

```text
GitLab branch push
  → CircleCI runs application checks in parallel for that commit
  → CircleCI validation-gate
  → CircleCI workflow status on the GitLab pipeline
  → GitLab merge eligibility, alongside the team's final-SHA review
```

The [application repository](https://gitlab.com/trackgym101/gymsas) contains the web app, API, tests, and SQL migrations. Application merge requests target `develop`. `main` is the reviewed production release branch.

| Push | CircleCI workflow | Required validation |
| --- | --- | --- |
| Regular feature branch based on current `develop` | `pilot-validation` | Six validation jobs plus candidate catalog and the final gate |
| `develop` or `main` | `protected-branch-validation` | Six validation jobs plus the final gate |
| `ops/delivery-policy` or `ops/delivery-state` | No ordinary application workflow | Reserved for policy and controller writes |

Feature pushes run CI even before an MR is opened. Separate MR events and tag pushes select neither workflow. The branch's [CircleCI config](../.circleci/config.yml) defines its jobs. [GitLab CI config](../.gitlab-ci.yml) suppresses native GitLab runner jobs. For trigger checks, see [CircleCI routing](agents/circleci-cutover.md).

| Job | Coverage |
| --- | --- |
| `web-validation` | Web lint, type checks, tests, and build |
| `api-unit-validation` | API lint, type checks, unit tests, and build |
| `api-e2e-validation` | API HTTP tests |
| `delivery-validation` | Delivery contracts, delivery script tests, and migration/catalog history |
| `database-validation` | Disposable PostgreSQL acceptance, including access and RLS checks |
| `member-browser-validation` | E2E lint and type checks, plus the bounded Member Playwright journey in a disposable app environment |
| `candidate-catalog` | Regenerates candidate catalogs and checks reproducibility for feature validation |
| `validation-gate` | Aggregates the workflow’s required jobs |

Executable validation jobs check the exact checkout revision. The lockfile and declared Node and pnpm versions keep installs consistent. The database and browser checks use disposable environments. Coverage of other browser journeys follows the [testing guide](agents/testing-debugging.md).

### Verify an MR or diagnose a failure

1. Get the MR’s current source SHA, source ref, and selected pipeline ID from GitLab.
2. Follow the CircleCI status link on that pipeline. Check the workflow revision, the full required job set, and the final gate. Recheck after a new push.
3. Use `pnpm ci:status`, `pnpm ci:logs`, and `pnpm ci:evidence` for CircleCI diagnostics. See [the shipping guide](agents/git-ci-shipping.md#verify-circleci-from-a-local-checkout) for the evidence procedure.
4. Record the current-head CI evidence and final-SHA review in the MR. GitLab requires a passing pipeline and disallows merging on a skipped pipeline. An external preview status provides deployment evidence for that preview. The CircleCI result supplies application validation.

## Verified three-provider pilot

```text
GitLab push for the pilot commit
  → CircleCI starts in parallel
      ├─ API HTTP, delivery and migration history, candidate catalog
      └─ Dispatch GitHub Actions for the same GitLab ref and SHA
           ├─ GitHub-hosted runners: web checks and API unit tests
           └─ Blacksmith: isolated PostgreSQL and four Member Playwright shards
         GitHub Actions validation gate
  → CircleCI verifies the exact dispatched run and its own jobs
  → CircleCI final gate reports success to GitLab
```

The pilot used the [Gymtrack CI workflow repository](https://github.com/EGA-BUILDS/gymtrack-ci-cd). GitHub Actions orchestrated the remote jobs. Blacksmith ran the database and browser jobs, with a separate disposable app and database for each browser shard. CircleCI waited for the exact dispatched Actions run and checked its identity and conclusion before its own gate passed. Direct Actions-to-GitLab status reporting was disabled for this pilot.

| Evidence | Result |
| --- | --- |
| Pilot source commit | `90d08d6050369e1bf4de4660a88d860264bdaaa2` on `ci/shared-validation-pilot` |
| [GitLab pipeline 3133087254](https://gitlab.com/trackgym101/gymsas/-/pipelines/3133087254) | Success for the pilot commit and ref |
| [CircleCI pilot workflow](https://app.circleci.com/workflow/d46994ab-e0ea-4eac-8ea4-88c11b313580) | All required jobs and gate passed. Retry wall time **3m 06s**, with API HTTP, delivery, and catalog reused from the first attempt |
| [GitHub Actions run](https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/runs/46451545658) | Web, API unit, isolated PostgreSQL, four browser shards, and gate passed in **2m 42s** |
| [Browser receipts](https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/runs/46451545658#artifacts) | All four receipts identify the pilot SHA. Shard wall times ranged from **1m 18s to 2m 13s** |
| [Default develop baseline](https://app.circleci.com/workflow/9fb30bd4-8686-490f-ae86-75f524718ed2) | **6m 46s** on a different commit. The Member browser job took **6m 41s** and determined the finish time |

The pilot proves the split can pass end to end. **3m 30s** is the target for a fresh split run. A fresh benchmark is still needed to measure full wall time and runner-minute usage. The dispatch credential was restricted to the exact pilot commit. Default rollout requires trusted dispatch for each new MR head and a fresh end-to-end verification before removing duplicate CircleCI jobs. CircleCI remains the required GitLab gate in the verified design.

## Deployments, configuration, and SQL

| Path | What runs today |
| --- | --- |
| Application previews | Vercel Git integration can build and deploy web and API previews independently of CircleCI. Confirm the deployment and its revision using provider evidence. |
| Application release | The application repository’s active GitLab YAML has no preparation, migration, or deployment jobs. Reviewed provider release actions follow the [delivery runbook](agent-delivery-runbook.md) and its authorization rules. |
| Environment configuration | The separate [configuration repository](https://github.com/trackgym101/-gymsas-config) runs GitHub Actions validation. Its DEV config sync and redeploy workflow is gated by `CONFIG_DEV_DELIVERY_ENABLED=true`. Verify live activation in that repository. |
| SQL migrations | Authorized DEV migrations follow the guarded manual procedure. Production SQL follows the reviewed release procedure. CI validates migration history and disposable PostgreSQL. |

Use the [delivery guide](simple-delivery.md) for current publishing routes and the [migration runbook](database-migrations.md) for database procedures. A passing validation result certifies the tested source revision. Deployment receipts and hosted acceptance establish what was released and how it behaves.
