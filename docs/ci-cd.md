# CI/CD, Git and shipping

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

## Dependabot and repository security workflows

[Dependabot](../.github/dependabot.yml) opens weekly version-update pull requests against `develop` for the pnpm workspace at `/`, GitHub Actions at `/`, and Dockerfiles under `/.github/docker`. The Docker ecosystem matches any filename containing `dockerfile`, so `ci.Dockerfile` is in scope. Patch and minor npm updates are grouped separately for runtime and development dependencies; major npm updates stay ungrouped. GitHub Actions and Docker updates are grouped.

Dependabot reads `.github/dependabot.yml` from the default branch (`main`). Version updates start only after that file is present on `main`. `target-branch: develop` applies to version updates only. Dependabot security updates always target the default branch `main` and keep a separate open-PR limit of 10. After a security fix lands on `main`, merge or cherry-pick it into `develop` through the normal review path.

Upstream [dependabot-core #15766](https://github.com/dependabot/dependabot-core/issues/15766) can leave a pnpm transitive security update as a silent no-op (`security_update_not_possible`) when `pnpm update <pkg>@<version>` does not rewrite a lockfile pin that already satisfies the parent range. Treat a failed or missing transitive security PR as requiring a manual lockfile update; do not assume Dependabot covered every advisory.

Dependabot pull requests use the unprivileged `pull_request` workflow path. They cannot read production environment secrets or start the `production` job, which runs only on a validated `main` push. Workflows do not use `pull_request_target`.

[Dependency review](../.github/workflows/dependency-review.yml) runs on pull requests to `develop` and `main`. [CodeQL](../.github/workflows/codeql.yml) analyzes `javascript-typescript` on pushes and pull requests to those branches and on a weekly schedule. Both workflows pin Actions to commit SHAs, use least-privilege permissions, and store no production secrets.

Report vulnerabilities privately as described in [SECURITY.md](../SECURITY.md). [CODEOWNERS](../.github/CODEOWNERS) names the repository admins for workflow, license, lockfile, database-script, and delivery-script paths.
