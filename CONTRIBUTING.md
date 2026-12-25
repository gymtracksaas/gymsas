# Contributing to Gymtrack

Thanks for contributing. This guide is a short overview; the full engineering rules live in [AGENTS.md](AGENTS.md), [docs/agents/workflow.md](docs/agents/workflow.md), [REVIEW.md](REVIEW.md), and [docs/ci-cd.md](docs/ci-cd.md).

## Before you start

- Open or pick a GitHub issue using one of the [issue forms](.github/ISSUE_TEMPLATE) (bug report, feature request, or engineering task).
- Never paste secrets, tokens, credentials, or private member data into issues, pull requests, commits, or screenshots.

## Branching

- Start new work from an updated `develop` branch.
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
pnpm verify:smart --quick       # while editing
pnpm verify:smart --final       # once before handoff
```

Complete applicable boundary checks. Leave full suites to CI unless diagnosing a wider failure. See the command table in [AGENTS.md](AGENTS.md).

To run the apps, use Infisical if you have access, or the local env files you already have. See [Develop locally](README.md#develop-locally).

## Pull requests, review, and CI

- Fill in [.github/pull_request_template.md](.github/pull_request_template.md), including the acceptance evidence table, docs impact, final source SHA, and checks run.
- Every PR must pass the required GitHub Actions checks on its current head commit.
- Every PR needs an independent review of the exact final SHA, or an explicit owner exception recorded for that PR and SHA.
- Do not merge or release without authorization. Hosted acceptance stays with the owner.
- Database changes follow [docs/database-migrations.md](docs/database-migrations.md).

## Security

Report suspected vulnerabilities privately as described in [SECURITY.md](SECURITY.md), or through [private vulnerability reporting](https://github.com/gymtracksaas/gymsas/security/advisories/new). Do not open a public issue for security problems.
