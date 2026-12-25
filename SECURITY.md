# Security policy

## Reporting a vulnerability

**Do not** open a public GitHub issue for security vulnerabilities.

Use [GitHub private vulnerability reporting](https://github.com/gymtracksaas/gymsas/security/advisories/new) on this repository (Private vulnerability reporting is enabled for `gymtracksaas/gymsas`). Include reproduction steps, affected branches, and impact. We will acknowledge receipt and coordinate fixes outside the public issue tracker.

For urgent matters you may also contact repository administrators listed in [CODEOWNERS](.github/CODEOWNERS).

## Supported branches

| Branch | Maintenance |
| --- | --- |
| `main` | Production release line; security fixes are prioritized here. |
| `develop` | Integration branch; security fixes are backported or merged toward `main` per release practice. |

Feature branches and forks are not supported lines unless explicitly agreed for a coordinated disclosure.

## Response expectations

- We aim to acknowledge private reports within **5 business days**.
- We will share a remediation timeline when scope is understood; critical issues on supported branches are treated as highest priority.
- Coordinated disclosure is preferred once a fix is available on a supported branch.

## Public repository notice

This project is **public on GitHub** under a proprietary **All Rights Reserved** [LICENSE](LICENSE). Public visibility does **not** grant a license to copy, redistribute, or self-host the software beyond GitHub’s Terms of Service mechanics (viewing and forking on GitHub.com).

**This repository must never contain** production secrets, API keys, database credentials, signing keys, or private environment configuration. Configuration values and credentials live in Infisical (local DEV), the separate private config repository and GitHub / Vercel / Supabase secret stores—not in git history here.

If you believe secret material was committed, report it immediately through private vulnerability reporting so we can rotate credentials and purge exposure.