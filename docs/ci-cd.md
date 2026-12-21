# CI/CD, Git and shipping

## Dependabot and supply-chain automation

[`.github/dependabot.yml`](../.github/dependabot.yml) opens **routine version update** PRs against
`develop` for npm (pnpm lockfile at the repo root), GitHub Actions, and the CI container under
`.github/docker`. Grouped PRs combine patch/minor npm updates separately for runtime versus
development dependencies; major semver bumps stay ungrouped. GitHub **Dependabot security updates**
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

## GitHub cutover

[GymTrack CI](../.github/workflows/ci.yml) validates PR merge commits and pushes to develop and main.
The scheduled run checks develop at 06:00 UTC once the workflow reaches main.
App, database and delivery start together. Four browser shards reuse the app build.
Require `validation-gate` on both protected branches after a successful run. Rerun all jobs together
because receipts and build artifacts are scoped to a run attempt. The [image publisher](../.github/workflows/ci-image.yml)
builds both architectures on main. Review and update the manifest digest in all four jobs after image changes.

Production stays off until the production environment is restricted to main, reviewers are configured,
all secrets listed under the production job are populated, and the old production trigger is disabled.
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
base and workflow run together. Inspect all four browser shards and validation-gate.
After merge, verify the separate push run on the resulting SHA.

Use `pnpm ci:status` for recent runs, `pnpm ci:evidence <run-id>` for details
and `pnpm ci:logs <run-id>` for failed steps. A manual `pnpm ci:run` checks
develop and cannot substitute for the pull request check.

## Record review or an owner exception

Record reviewer, commit, evidence and any explicit owner exception in the PR.
A merge exception grants no production deployment or database authority.
