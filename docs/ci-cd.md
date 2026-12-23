# CI/CD, Git and shipping

## Dependabot and supply-chain automation

[`.github/dependabot.yml`](../.github/dependabot.yml) opens **routine version update** PRs against
`develop` for npm (pnpm lockfile at the repo root) and GitHub Actions. Grouped PRs combine patch/minor
npm updates separately for runtime versus development dependencies; major semver bumps stay ungrouped. GitHub **Dependabot security updates**
(repo setting) still target the **default branch** (`main`) and are not overridden by
`target-branch` in this file.

pnpm monorepos: Dependabot may not refresh every transitive edge without manual lockfile work
([dependabot-core #15766](https://github.com/dependabot/dependabot-core/issues/15766)). Treat
security-driven lockfile PRs as authoritative; coordinate with the parallel dependency-remediation
workstream when routine bumps fail CI.

Dependabot and fork pull requests run the same validation workflows as other PRs. They never satisfy
the `production` job guard in [GymTrack CI](../.github/workflows/ci.yml) (`push` to `main` only,
`PRODUCTION_ENABLED`, and not `dependabot[bot]`). Repository secrets are unavailable to fork PRs
and are not referenced outside the production job.

[Dependency review](../.github/workflows/dependency-review.yml) runs on pull requests to `develop`
and `main` with read-only tokens. [CodeQL](../.github/workflows/codeql.yml) scans
`javascript-typescript` on push and pull request to those branches and on a weekly schedule.

[Sonar](../.github/workflows/sonar.yml) scans same-repository pull requests into `develop` on every
push, and `develop` after each merge. Fork and Dependabot pull requests are skipped. The result is
advisory: `validation-gate` stays the only required check. [sonar-project.properties](../sonar-project.properties)
owns the scan scope. The job signs in through GitHub OIDC, so no Sonar token is stored. It depends on
three SonarQube Cloud settings: automatic analysis off, the project's main branch named `develop`
(the Free plan only analyses pull requests into that branch), and secretless analysis on for GitHub Actions.

## GitHub cutover

[GymTrack CI](../.github/workflows/ci.yml) validates PR merge commits and pushes to develop and main on
standard GitHub-hosted `ubuntu-24.04` runners without containers. Every step uses `bash` with `pipefail`,
so a failing command in a pipeline fails its step. Require `validation-gate` on both protected branches.

| Job | Checks | Runs for |
|---|---|---|
| `app-validation` | Web and API lint, types, unit tests and builds, then a start of the built API | develop and main |
| `delivery-validation` | Diff standards, unused code, API contracts, script tests, migration history, E2E lint and types, API HTTP tests | develop and main |
| `database-validation` | PostgreSQL 17 acceptance on two runners: `suites` (most files and the SQL catalogs) and `policies` (policy comparison, security and release rehearsal) | develop and main |
| `browser-tests` | Four browser shards plus the sign-in and access smoke test | main only |
| `validation-gate` | Every job above passed. It accepts skipped browser tests only when the target is not main | develop and main |

### Browser tests

[Browser tests](../.github/workflows/browser-tests.yml) is a reusable workflow. It builds its own web and
API output, runs four shards and checks the receipts: every selected test must pass exactly once. Two
workflows call it:

- GymTrack CI, for pull requests to main and pushes to main.
- [Daily browser tests](../.github/workflows/daily-browser-tests.yml), every day at 06:07 UTC against the
  latest develop commit. A failed scheduled run opens the issue `Daily browser tests are failing on develop`
  or comments on the open one. Close it once a later run passes.

GitHub starts schedules and manual runs only from workflow files on main, and it can start a scheduled run
hours late. To test a branch before merge, run `gh workflow run daily-browser-tests.yml --ref <branch>`
or the affected journey locally.

Build and receipt artifacts are named by workflow run ID and overwritten on rerun, while receipts bind the
exact source SHA and run ID. You can rerun all jobs, failed jobs or one job; rerun `receipts` after
rerunning a browser shard.

Production stays off until the production environment is restricted to main, reviewers are configured,
all secrets listed under the production job are populated, and legacy production triggers are disabled.
Set repository variable `PRODUCTION_ENABLED=true` last. Only a validated main push can start
[release.sh](../.github/scripts/release.sh). It tags, checks SQL, stages both services, verifies smoke
and domain state, then promotes API and web and records a GitHub release. On failure inspect the SQL
ledger, tag and both aliases before rerunning. Disabling the variable stops future releases only.

## Vercel Git deployments

Both versioned project configs enable automatic Git deployments only for `develop`.
Feature branches, including slash-named branches, and `main` do not trigger Git
deployments. Protected `develop` receives changes through merge; both web and API
then build for DEV. The GitHub merge gate remains required. Existing failed statuses on earlier commits are historical and are not
cleared by this policy.

After rollout, verify that a new feature revision creates no failing web or API
Vercel deployment check and that both projects deploy the resulting merged
`develop` SHA. The policy is versioned configuration, not proof of hosted behavior.
To restore the prior branch policy, revert the configuration change on both
projects through a reviewed MR; retain `main` Git suppression and the manual
paired PROD staging procedure. See [Vercel Git configuration](https://vercel.com/docs/project-configuration/git-configuration).

## Full GitHub validation

Open a pull request to develop or a release pull request from develop to main.
GitHub Actions automatically validates the merge commit. Check the current head,
base and workflow run together, and require validation-gate. A pull request to develop
skips `browser-tests`; a release pull request to main must pass it.
After merge, verify the separate push run on the resulting SHA.

Use `pnpm ci:status` for recent runs, `pnpm ci:evidence <run-id>` for details
and `pnpm ci:logs <run-id>` for failed steps. A manual `pnpm ci:run` checks
develop and cannot substitute for the pull request check.

## Record review or an owner exception

Record reviewer, commit, evidence and any explicit owner exception in the PR.
A merge exception grants no production deployment or database authority.

## Production enablement checklist (Phase 4.6 readiness)

Keep repository variable `PRODUCTION_ENABLED` unset until every item below is verified.
Contributors need only `gh` and GitHub Actions evidence.

| Prerequisite | Verification |
|---|---|
| Protected `main` branch rules | Required `validation-gate` on pushes; production environment restricted to `main` |
| Vercel controls | `autoAssignCustomDomains` OFF and no competing deploy hooks on web and API projects ([rollout](production/rollout.md)) |
| Legacy production triggers | No legacy production workflows, hooks or deploy triggers remain enabled |
| Repository variable | `PRODUCTION_ENABLED=true` set **last** after secrets exist |

### GitHub `production` environment secrets

Populate these in the GitHub **production** environment (names only — never commit values):

- `PROD_MIGRATION_CA_PEM_B64`
- `PROD_MIGRATION_DATABASE_URL`
- `PROD_RUNTIME_DATABASE_URL`
- `VERCEL_TOKEN`
- `VERCEL_ORG_ID`
- `VERCEL_WEB_PROJECT_ID`
- `VERCEL_API_PROJECT_ID`
- `PROD_SMOKE_OWNER_EMAIL`
- `PROD_SMOKE_OWNER_PASSWORD`
- `PROD_SUPABASE_PUBLISHABLE_KEY`
- `VERCEL_API_PROTECTION_BYPASS_SECRET`
- `VERCEL_WEB_PROTECTION_BYPASS_SECRET`

The job also receives `GH_TOKEN` from `github.token` and a non-secret `PIPELINE_URL` for the workflow run.
Secret presence is validated through `scripts/delivery/release-guards.mjs assert-secrets` before `release.sh` runs.
