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
the `production` job guard in [GymTrack release](../.github/workflows/release.yml) (`push` to `main` only,
`PRODUCTION_ENABLED`, and not `dependabot[bot]`). Repository secrets are unavailable to fork PRs
and are not referenced outside the production job.

[Dependency review](../.github/workflows/dependency-review.yml) runs on pull requests to `develop`
and `main` with read-only tokens. [CodeQL](../.github/workflows/codeql.yml) scans
`javascript-typescript` on push and pull request to those branches and on a weekly schedule.

## GitHub cutover

Two workflows validate PR merge commits and pushes on standard GitHub-hosted `ubuntu-24.04` runners without
containers: [GymTrack CI](../.github/workflows/ci.yml) for develop and
[GymTrack release](../.github/workflows/release.yml) for main. Both call the shared
[validation jobs](../.github/workflows/validation.yml). Every step uses `bash` with `pipefail`, so a failing
command in a pipeline fails its step.

| Job | Checks | Runs for |
|---|---|---|
| `validation / app-validation` | Web and API lint, types, unit tests and builds, then a start of the built API | develop and main |
| `validation / delivery-validation` | Diff standards, unused code, API contracts, script tests, migration history, E2E lint and types, API HTTP tests | develop and main |
| `validation / database-validation` | PostgreSQL 17 acceptance on two runners: `suites` (most files and the SQL catalogs) and `policies` (policy comparison, security and the [release rehearsal](production/database-release.md#2-rehearse-the-migration-before-touching-prod)) | develop and main |
| `candidate` | main receives a merge commit of develop, with exactly the files of that develop commit | main |
| `browser-tests` | Four browser shards plus the sign-in and access smoke test | main |
| `previous-app` | The app that main serves today passes its own browser journeys on a database with the new migrations | main |
| `validation-gate` | Every job above that applies to the branch passed | develop and main |
| `release-gate` | Every job above passed. Only the release workflow reports it | main |

### Required checks

Require `validation-gate` on develop and `release-gate` on main. A pull request from develop to main has the
same head commit as the last push to develop, and GitHub matches a required check by name only. That push has
already reported `validation-gate` without browser tests, so on main this name proves nothing. The release
workflow still reports it, so that main accepts merges until its rule names `release-gate`. The `production`
job needs `release-gate` whatever the rule says.

### Browser tests

[Browser tests](../.github/workflows/browser-tests.yml) is a reusable workflow. It builds its own web and
API output, runs four shards and checks the receipts: every selected test must pass exactly once. Two
workflows call it:

- GymTrack release, for pull requests to main and pushes to main.
- [Daily browser tests](../.github/workflows/daily-browser-tests.yml), every day at 06:07 UTC against the
  latest develop commit. A failed scheduled run opens the issue `Daily browser tests are failing on develop`
  or comments on the open one. Close it once a later run passes.

The daily run never tests main: started from main, by the schedule or by hand, it takes the latest develop
commit. To test a branch before merge, run `gh workflow run daily-browser-tests.yml --ref <branch>` or the
affected journey locally. GitHub reads the schedule only from the default branch, `main`, and it can start a
scheduled run hours late. To start a full daily run on time from elsewhere, run
`gh workflow run daily-browser-tests.yml --ref develop -f daily=true`. It reports failures and prepares the
release like the scheduled run.

### Release pull request

[Release pull request](../.github/workflows/release-pr.yml) prepares `develop` → `main` with
[release-pr.mjs](../scripts/delivery/release-pr.mjs): the next version, the merged pull requests, the waiting
migrations and the risks found in the changed files. It never merges.

- A passing daily run opens it, and so does **Run workflow** on that page. Every push to develop updates an open one.
- Only the text between its two `release` markers is replaced. Notes outside them stay.
- Opening needs the repository setting **Allow GitHub Actions to create and approve pull requests**. Without it,
  the job shows a link and the text, a person opens it once, and later runs update it.
- GitHub holds the checks of a pull request opened by Actions until a person selects **Approve workflows to run**.
- While it is open, every push to develop also runs the full release gate.

Build and receipt artifacts are named by workflow run ID and overwritten on rerun, while receipts bind the
exact source SHA and run ID. You can rerun all jobs, failed jobs or one job; rerun `receipts` after
rerunning a browser shard.

Production stays off until the production environment is restricted to main, reviewers are configured,
all secrets listed under the production job are populated, and legacy production triggers are disabled.
Set repository variable `PRODUCTION_ENABLED=true` last. Only a validated main push can start the
[automated release](production/rollout.md#automated-release). Disabling the variable stops future releases only.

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
base and workflow run together, and require validation-gate on develop or release-gate on main.
Only develop can be released to main, and only with a merge commit: a fix for production goes through
develop first.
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
| Protected `main` branch rules | Required `release-gate`; production environment restricted to `main` |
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
- `PROD_SMOKE_STAFF_EMAIL`
- `PROD_SMOKE_STAFF_PASSWORD`
  ([the synthetic gym and its two accounts](production/rollout.md#browser-tests-in-a-release))
- `PROD_SUPABASE_PUBLISHABLE_KEY`
- `VERCEL_API_PROTECTION_BYPASS_SECRET`
- `VERCEL_WEB_PROTECTION_BYPASS_SECRET`
- `OPS_REPOSITORY`: `owner/name` of a **private** repository that receives failure alerts as issues
  and the encrypted database backups as releases. It needs at least one commit
- `OPS_TOKEN`: a fine-grained token for that repository only, with read and write access to issues and contents
- `BACKUP_PUBLIC_KEY`: the `age1...` public key of the owner. The private key never goes to GitHub
  ([create the key](production/database-release.md#automatic-backup))

The job also receives `GH_TOKEN` from `github.token` and a non-secret `PIPELINE_URL` for the workflow run.
Its first step stops when a secret is missing. Each later step receives only the secrets it needs.
