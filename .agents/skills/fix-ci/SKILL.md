---
name: fix-ci
description: Diagnose and fix a failing Gymtrack CI run cleanly without over-engineering or weakening gates. Use when GitHub Actions fails.
---

# Fix a failing Gymtrack CI run

1. **Read the exact failed SHA, job, and runner first:** Run `pnpm pr:status <number>` for the failed job and the end of its log, then open the full log of that exact GitHub Actions run if needed (`pnpm ci:status` lists recent runs and `pnpm ci:logs <run-id>` shows failed steps). Never guess or blindly re-dispatch CI.
2. **Classify the failure:**
   - **Real branch defect:** lint, typecheck, `lint:standards`, `lint:tests`, `knip`, OpenAPI contract, unit/HTTP/DB test, or browser journey failure caused by the diff.
   - **Sync mismatch:** unregistered migration catalog/checksum (`pnpm db:register`), stale lockfile, or mismatched pinned workflow SHA.
   - **External flake/infra:** runner outage or transient GitHub/network error (prove from logs before re-dispatching).
   - **Advisory scan:** `sonar-scan`, SonarQube Cloud and CodeQL are [not required checks today](../../../docs/ci-cd.md#codeql). Handle their findings under [REVIEW.md](../../../REVIEW.md#automated-findings). Report an outage and continue, and never change a scan's scope to make it green.
3. **Reproduce that single check when it is safe:** under the [local verification rule](../../../AGENTS.md#local-verification), run the matching static check (`pnpm lint:standards`, `pnpm lint:tests`, `pnpm check:contract`, lint or types) or one isolated unit file. For a failed build, HTTP, database or browser job, diagnose from the log and the code. Run its local command only when the owner explicitly requests that activity. Never "debug by push" across repeated CI runs.
4. **Apply the smallest root-cause fix — hard bans:**
   - Never weaken test assertions, loosen lint/tsconfig rules, add retries/sleeps/timeout overrides, or skip tests without `// quarantine: #<issue-number> <reason>`.
   - Never weaken DB grants, constraints, or RLS policies to pass database validation.
   - Never rewrite `.github/workflows/ci.yml` or CI scripts to mask an application defect.
5. **Re-verify locally, then route re-validation by branch:**
   - Before pushing, repeat the safe checks selected with the [verify skill](../verify/SKILL.md). If the failed job did not run locally, say so; the fresh CI run is its proof. Every new push invalidates prior CI and review evidence.
   - Verify the automatic pull request run and the separate push run after merge. For a failed run on `main` or a stopped `production` job, use the [resume table](../../../docs/production/rollout.md#resume-an-interrupted-release) before any rerun.

## Done when

- Exact failed SHA, runner, and job error are quoted and root cause is fixed minimally.
- Safe local checks passed before pushing, any job not reproduced locally is named, and the branch-appropriate fresh CI run is green on the new exact `HEAD` SHA with zero weakened checks.
