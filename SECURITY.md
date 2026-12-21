# Security policy

## Supported branches

| Branch | Role | Security coverage |
| --- | --- | --- |
| `main` | Reviewed production release branch and GitHub default branch | Dependabot security updates, CodeQL on push/PR, and production release gates |
| `develop` | Integration branch for application changes | Routine Dependabot version updates, CodeQL on push/PR, and pull-request validation |

Unsupported snapshots, forks, and unreleased feature branches are out of scope.

## Report a vulnerability privately

Do not open a public issue, pull request, or discussion for a suspected vulnerability.

Use GitHub Private Vulnerability Reporting:

1. Open [Report a vulnerability](https://github.com/gymtracksaas/gymsas/security/advisories/new).
2. Include the affected branch or commit, impact, and a minimal reproduction that contains no live credentials, tokens, or member data.
3. Keep the report in that private advisory until maintainers coordinate disclosure.

If the private form is unavailable, contact a repository administrator through GitHub and still avoid public disclosure.

## Response expectations

Maintainers aim to acknowledge a private report within 3 business days and to share a remediation plan or status update within 10 business days. Critical production issues on `main` are prioritized. Please allow a coordinated disclosure window before publishing details.

## Public repository notice

This repository is publicly visible and licensed under a proprietary All Rights Reserved [LICENSE](LICENSE). Public visibility does not technically prevent viewing or copying the source. The license still withholds permission to copy, modify, redistribute, self-host, or use the software.

No production secrets, credentials, tokens, private keys, or private environment configs are stored in this repository. Runtime and migration secrets live outside git. Never paste secrets into issues, pull requests, logs, screenshots, or commits.

## Scope notes

- Application authorization, tenant isolation, and SQL/RLS defects are in scope.
- Dependency or GitHub Actions supply-chain issues are in scope.
- Social-engineering requests, denial-of-service against production, and reports that require live customer data are out of scope.
