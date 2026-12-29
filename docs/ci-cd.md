# CI/CD, Git and shipping

## Discord notifications

[Discord notifications](../.github/workflows/discord.yml) uses separate repository secrets
`DISCORD_DEVELOP`, `DISCORD_OPENED`, `DISCORD_MERGED`, `DISCORD_FAILED`, `DISCORD_RECOVERED`,
`DISCORD_RELEASED` and `DISCORD_DEPLOY_FAILED`. Store raw Discord webhook URLs only in GitHub Secrets.
PR alerts cover develop and main. Recovery checks the previous decisive result for the same
workflow, event, repository and branch within 100 completed runs. Production alerts require
the production job to run. A successful release must match the deployed SHA.
The workflow must reach main for workflow completion events. Run routing tests with
`python3 -B -m unittest discover -s .github/scripts -p test_discord.py`.

## Dependabot and supply-chain automation

CI installs the pinned pnpm and Vercel CLIs with npm lifecycle scripts disabled. The PostgreSQL setup action accepts only HTTPS for the signing key and its redirects, then verifies the primary fingerprint before installing the key.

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
and `main` with read-only tokens.

### CodeQL

[CodeQL](../.github/workflows/codeql.yml) runs the `security-extended` suite on pull requests and pushes to
`develop` and `main`, and every Monday from `main`. Two parallel jobs scan `javascript-typescript` and `actions`
(workflow files) and upload separate results. That describes the file on `develop`: a push or schedule run uses
the file on its own branch, so `main` still runs the previous single-language default scan until a release
carries this file there (stage 3 below). It does not scan SQL: the PostgreSQL policy suites cover RLS and
migrations. **Today it is advisory: no rule requires its results.**

Handle every new alert: fix it, or dismiss it on GitHub with a written reason. Never disable a query to get a
clean result. The repository is public, so follow [SECURITY.md](../SECURITY.md) for a real vulnerability and do
not describe it in an issue or pull request.

Blocking merges comes in stages. Stages 2 and 3 change GitHub settings, and each needs the owner's separate approval:

| Stage | Before it starts | What changes |
|---|---|---|
| 1. Advisory | Now | Alerts appear on the pull request. Nothing is blocked |
| 2. `develop` | Both languages have results on `develop`, every alert is fixed or dismissed with a reason, and a normal and a Dependabot pull request pass | A branch rule on `develop` requires **code scanning results** from CodeQL: security alerts **High or higher**, other alerts **None** |
| 3. `main` | Stage 2 blocks a throwaway draft pull request with an unsafe sample, and a release has put this workflow and its results on `main` | The same rule covers `main` |

The rule also blocks a pull request while CodeQL is running, failed or missing. If CodeQL is down, only the owner
can lift the rule. `validation-gate` and `release-gate` do not change at any stage.

### SonarQube Cloud scan

[Sonar](../.github/workflows/sonar.yml) scans each same-repository pull request into `develop` on every
push, and `develop` after each merge. The result is advisory: `validation-gate` stays the only required check on `develop`, so a
failed scan or gate never blocks a merge. Record what you did with its findings on the pull request.
[sonar-project.properties](../sonar-project.properties) owns the scan scope.

- **No stored token:** the job signs in through GitHub OIDC. Only this job has `id-token: write`, and it checks
  out the pull request without installing or running its code.
- **Fork and Dependabot pull requests are skipped,** because they must not receive a sign-in token. A skipped
  scan is not a clean result.
- **Owner settings in SonarQube Cloud:** automatic analysis off, the project's main branch named `develop` (the
  Free plan only analyses pull requests into that branch), and secretless analysis on for GitHub Actions.

**Baseline:** pull requests are compared with the last `develop` scan. After a merge, open the `Sonar` push run
and check that the `develop` revision below equals the merged SHA. If the run failed, rerun it.

```bash
curl -s 'https://sonarcloud.io/api/project_branches/list?project=gymtracksaas_gymsas'
```

## Checks and merge gate

<a id="github-cutover"></a>

Two workflows validate PR merge commits and pushes on standard GitHub-hosted `ubuntu-24.04` runners without
containers: [GymTrack CI](../.github/workflows/ci.yml) for develop and
[GymTrack release](../.github/workflows/release.yml) for main. Both call the shared
[validation jobs](../.github/workflows/validation.yml). Every step uses `bash` with `pipefail`, so a failing
command in a pipeline fails its step.

| Job | Checks | Runs for |
|---|---|---|
| `validation / app-validation` | Web and API lint, types, unit tests and builds, then a start of the built API | develop and main |
| `validation / delivery-validation` | Diff standards, documentation links and metadata, unused code, API contracts, script tests, migration history, E2E lint and types, API HTTP tests | develop and main |
| `validation / database-validation` | PostgreSQL 17 acceptance on three runners: `suites` (most files and the SQL catalogs), `policies` (policy comparison) and `release` (database security and the [release rehearsal](production/database-release.md#2-rehearse-the-migration-before-touching-prod)) | develop and main |
| `candidate` | main receives a merge commit of develop, with exactly the files of that develop commit | main |
| `browser-tests` | Four browser shards plus the sign-in and access smoke test | main |
| `previous-app` | The app that main serves today passes its own browser journeys on a database with the new migrations | main |
| `validation-gate` | Every job above that applies to the branch passed | develop and main |
| `release-gate` | Every job above passed. Only the release workflow reports it | main |

### Required checks

**Policy:** `validation-gate` on develop and `release-gate` on main, for the exact head and base. GitHub enforces less on main. A pull request from develop to main has the same head commit as the last push to develop, and GitHub matches a required check by name only. That push has already reported `validation-gate` without browser tests, so on main this name proves nothing. The release workflow still reports it, so that main accepts merges until its rule names `release-gate`. The `production` job needs `release-gate` whatever the rule says. [How to check it](production/main-release-gate.md) before a release.

### Policy and GitHub enforcement

A green merge button is not permission, and it does not prove the policy. The middle column was read on 2026-12-27; read it again before you rely on it.

| Topic | GitHub enforces, on develop and main unless named | Policy, which you must check |
|---|---|---|
| CI | `validation-gate` from GitHub Actions. Nobody can bypass it | develop: `validation-gate`. main: `release-gate`. Both on the current head and base |
| Current base | Not enforced: an outdated base can merge | `pnpm pr:status` says PASSED, so CI tested the current head with the current base |
| Review | develop: no approval. main: one approval, and a new push dismisses it. A repository admin can bypass this rule on a pull request | develop: the author's self-review. main: independent review of the final SHA, or the [owner's explicit OK](#record-review-or-an-owner-exception) |
| Review threads | All resolved. The same admin bypass skips this too | Each one is fixed or answered before the merge, also when a bypass is authorized |
| CodeQL and Sonar | Nothing | Every finding on the final SHA has a [recorded decision](../REVIEW.md#automated-findings) |
| Merge method | Merge, squash and rebase are all allowed | main: a merge commit only, because `candidate` fails for the others after the merge. develop: a merge commit too, because the release pull request lists only those |
| DEV SQL | Nothing links a merge to the DEV database | Applied and verified on DEV [before the merge](database-migrations.md#author-and-apply) |
| Production | The `production` environment accepts only `main`. It asks nobody for approval | The owner's [authority for that release](../AGENTS.md#standing-authorization), before the merge |
| `prod-v*` tags | Cannot be moved or deleted. Anyone with write access can create one | Only an authorized release creates one |

```bash
gh api repos/gymtracksaas/gymsas/rules/branches/develop   # or main
gh api repos/gymtracksaas/gymsas/rulesets                 # then /rulesets/<id> for bypass_actors
gh api repos/gymtracksaas/gymsas/environments/production --jq .protection_rules
```

Changing a rule is an owner decision and never part of a merge or a release.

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

### Issue status

[Issue status](../.github/workflows/issue-status.yml) runs [issue-status.mjs](../scripts/ci/issue-status.mjs) when a pull request into `develop` opens, becomes ready or draft, or closes. It reads the issue number from the branch name and keeps the [status label](agents/workflow.md#claim-the-issue-first) correct. It can write issues only, skips forks and Dependabot, and no rule requires it.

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
- Opening it runs the full gate, and merging it can deploy production on its own. Follow the [automated release](production/rollout.md#automated-release).

Build and receipt artifacts are named by workflow run ID and overwritten on rerun, while receipts bind the
exact source SHA and run ID. You can rerun all jobs, failed jobs or one job; rerun `receipts` after
rerunning a browser shard.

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
projects through a reviewed pull request; retain `main` Git suppression, because only the
[automated release](production/rollout.md#automated-release) may deploy `main`. See [Vercel Git configuration](https://vercel.com/docs/project-configuration/git-configuration).

## Full GitHub validation

Open a pull request to develop or a release pull request from develop to main.
GitHub Actions automatically validates the merge commit. Check the current head,
base and workflow run together, and require validation-gate on develop or release-gate on main.
Only develop can be released to main, and only with a merge commit: a fix for production goes through
develop first.
After merge, verify the separate push run on the resulting SHA.

Use `pnpm pr:status <number>` instead of separate `gh pr view`, `gh pr checks` and `gh run view` calls. It prints the
exact commit, the gate, checks by result, the end of each failed log, open code scanning alerts and unresolved threads.
It reports PASSED only when CI tested the current head merged into the current base. If the base moved, the result is
UNVERIFIED: update the branch and let CI run again. For a merged pull request it reads the push run on the merge commit.
`--wait` returns when the gate passes, at the first failed job in its workflow, or when the head or base moves, for up to
20 minutes. Prefer the pull request watch of your agent app when it has one. Exit codes: 0 passed, 1 failed,
2 unverified, 3 pending. Only the gate decides the result, so read CodeQL and `pnpm sonar:pr <number>` separately.

Use `pnpm ci:status` for recent runs, `pnpm ci:evidence <run-id>` for details
and `pnpm ci:logs <run-id>` for failed steps. A manual `pnpm ci:run` checks
develop and cannot substitute for the pull request check.

## Record review or an owner exception

**`develop`: no approval is needed.** The owner removed that rule on 2026-12-27 so finished work merges faster. [Standing authorization](../AGENTS.md#standing-authorization) lets an agent merge its own pull request. Before the merge:

1. `pnpm pr:status <number>` says PASSED for the current head and base, and the fail-closed self-review passed on that head.
2. Every review thread and automated finding is settled, and required DEV SQL is applied and verified.
3. The review field of the pull request names the reviewer and commit, or says "no human review". Never present an agent review as a human approval.
4. Merge with `gh pr merge <number> --merge --match-head-commit <tested-sha>`. Never add `--admin` on `develop`: it also skips the thread rule.

After the merge, verify `validation-gate` of the push run on the merge commit. A failure is reported and fixed forward before you call the change merged and verified.

**`main`: one approval, or the owner's explicit OK.** The owner gives it in the conversation, for example "OK, you can handle the work". It covers the release pull request that ships this work, and an agent may then merge it with `--admin` in place of the missing approval. Before that merge:

1. `release-gate` passed for the exact head and base. No OK replaces it, and GitHub does not check it for you.
2. Every review thread is answered, because `--admin` skips that rule too.
3. You told the owner what the release contains. It ships everything on `develop`, including other people's merged work.
4. The pull request records who gave the OK, its scope and the exact SHA, with "no human review" when that is true.

The OK does not carry over to other work or another release. It grants no manual SQL, provider or setting change. The release follows the [automated release](production/rollout.md#automated-release).

## One-time production setup

Set these up once. Read their live values before each release, and change them only with the owner's authorization. The steps of a routine release are in the [automated release](production/rollout.md#automated-release).

| Setting | Expected | Where to look |
|---|---|---|
| `production` environment | Accepts only `main` and holds the secrets below | GitHub **Settings → Environments** |
| `main` branch rules | Target: require `release-gate` and one review. The rule still named `validation-gate` on 2026-12-27 ([enforcement](#policy-and-github-enforcement)). While it does, follow the [gate policy](production/main-release-gate.md#1-policy-and-the-github-rule) and report it | GitHub **Settings → Rules** |
| Vercel projects | Automatic production domains are OFF and there are no deploy hooks, for web and API | The [readiness check](production/rollout.md#readiness-check) tests both |
| Other triggers | Nothing else deploys `main`: `git.deploymentEnabled` in both `vercel.json` files turns it off | [Vercel Git deployments](#vercel-git-deployments) |
| `PRODUCTION_ENABLED` | `true`. Set it last when you set up a new repository. Turning it off stops future releases, not a running one | `gh variable get PRODUCTION_ENABLED` |

### GitHub `production` environment secrets

Populate these in the GitHub **production** environment (names only — never commit values):

- `PROD_MIGRATION_CA_PEM_B64`
- `PROD_MIGRATION_DATABASE_URL`
- `PROD_RUNTIME_DATABASE_URL`
- `VERCEL_TOKEN`
- `VERCEL_ORG_ID`
- `VERCEL_WEB_PROJECT_ID`
- `VERCEL_API_PROJECT_ID`

The job also receives `GH_TOKEN` from `github.token` and a non-secret `PIPELINE_URL` for the workflow run.
Its first step stops when a secret is missing. Each later step receives only the secrets it needs.
