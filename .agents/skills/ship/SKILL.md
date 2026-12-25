---
name: ship
description: Prepare, validate, and ship a Gymtrack MR to develop safely through GitHub Actions CI. Use when opening an MR, running CI gates, or merging. Also routes requests to assess, prepare, ship or resume a production release.
---

# Ship a Gymtrack MR

**Production, `main` or a `prod-v*` version?** Stop here and follow the [automated release](../../../docs/production/rollout.md#automated-release). The checklist below only covers changes into `develop`.

Follow [docs/ci-cd.md](../../../docs/ci-cd.md) and [workflow.md](../../../docs/agents/workflow.md).

1. **Pre-flight before pushing:**
   - Confirm clean `git status`, valid branch name (`<type>/<iid>-<description_with_underscores>` using a real GitHub issue IID; never invent one), and focused commits.
   - Reuse current successful evidence for identical inputs. Complete outstanding steps in the [verify skill](../verify/SKILL.md) locally (`pnpm verify:smart --final` plus applicable boundary checks) and pass the [fail-closed pre-MR self-check](../../../docs/agents/workflow.md#fail-closed-pre-mr-self-check).
2. **Open or update the GitHub MR targeting `develop`:**
   - Complete [Default.md](../../../.github/pull_request_template.md): `Refs #<iid>` (use `Closes #<iid>` only when merge satisfies the full completion boundary), `## Outcome` evidence table, `## Docs impact`, exact `HEAD` SHA, local checks/screenshots, and the 5-line `## Mini-retro` (plus 1 compact entry in [retro-log.md](../../../docs/agents/retro-log.md) on non-trivial tasks). Add the MR URL to the linked issue.
   - GitHub runs validation automatically. Verify the current merge commit and validation-gate before merging.
4. **Settle the automated findings:** Record the CodeRabbit attempt, reviewed SHA and result or skip reason for substantial PRs. On the current head, read CodeQL and `pnpm sonar:pr <number>`, and record each [disposition](../../../REVIEW.md#automated-findings) in the MR. If an advisory tool is down, stale or skipped, name it and continue. It never replaces `validation-gate` or the review.
5. **Respect merge and release authority:**
   - Merge readiness alone never authorizes a merge. Require independent human review at the exact SHA — or explicit owner-authorized autonomous `develop` merge recorded per [ci-cd.md](../../../docs/ci-cd.md#record-review-or-an-owner-exception).
   - Never merge into `main` or execute PROD deployment/SQL without explicit per-release owner authorization under [standing authorization](../../../AGENTS.md#standing-authorization) and the [automated release](../../../docs/production/rollout.md#automated-release).
6. **Post-merge verification and live reality check (after authorized `develop` merge):**
   - Verify the push run on the actual merged develop commit.
   - Check that the [Sonar baseline](../../../docs/ci-cd.md#sonarqube-cloud-scan) moved to that commit. A failed scan is reported, not a reason to revert.
   - After DEV deploys, verify real live DEV behavior (health endpoints, affected user path, and Sentry/Grafana telemetry when available)—green CI alone does not prove live DEV health.

## Done when

- MR URL, exact final `HEAD` SHA, green GitHub Actions run URL + actual workflow SHA, validation-gate result, and review/merge authority are recorded in the MR.
- Fast-forward exact-SHA merge verified (or post-merge `develop` validation completed after a non-FF merge).
