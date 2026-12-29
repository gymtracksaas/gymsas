# Contributing to Gymtrack

Start with [local setup](README.md#develop-locally) and the [documentation map](docs/README.md).

## Before you start

- Open or pick a GitHub issue using one of the [issue forms](.github/ISSUE_TEMPLATE) (bug report, feature request, or engineering task).
- Never paste secrets, tokens, credentials, or private member data into issues, pull requests, commits, or screenshots.

## Branching

- Claim the issue with `pnpm issue:start <number>`. It assigns you and opens a worktree from the latest `develop` ([details](docs/agents/workflow.md#claim-the-issue-first)). If someone else has the issue, pick another one.
- Name the branch `<type>/<issue-number>-<short_description>`, for example `fix/229-web_proxy_hardening`, using the real issue number.
- Open pull requests against `develop`. `main` is reserved for production releases.

## Linking issues

- Reference the issue in the PR description with `Refs #<issue-number>`.
- Use `Closes #<issue-number>` only when merging the PR satisfies the issue's entire completion boundary. PRs merged into `develop` do not close issues automatically.

## Local checks

Run from the repository root with the Node and pnpm versions declared in `package.json`:

```bash
pnpm install --frozen-lockfile  # only for absent or stale dependencies
pnpm verify:smart --plan
```

The plan only lists checks. Run the static checks and focused unit tests that fit your change. Contributors can also run `pnpm verify:smart --quick` while editing and `--final` before handoff; both can start runtime checks such as builds, databases or browsers.

Agents follow [local verification](AGENTS.md#local-verification): code quality and performance checks only, unless the owner explicitly requests a runtime activity. They finish and merge work into `develop` [without asking](docs/agents/workflow.md#work-without-asking). List checks you did not run in the pull request. Leave full suites to CI unless diagnosing a wider failure. See the [verification guide](docs/agents/testing.md).

## Pull requests, review, and CI

- Use the [PR template](.github/pull_request_template.md) to record the issue, changes, evidence and remaining gaps. Check the [documentation impact map](docs/agents/workflow.md#docs-impact-trigger-map).
- Follow the [review criteria](REVIEW.md) and [CI gates](docs/ci-cd.md) for the final commit. Record any applicable owner exception explicitly.
- `develop` needs green CI and no approval. `main` needs an approval or the owner's explicit OK ([rules](docs/ci-cd.md#record-review-or-an-owner-exception)).
- Follow the [migration procedure](docs/database-migrations.md) for database changes.

## Security

Report vulnerabilities [privately](SECURITY.md). Do not include sensitive details in public issues.
