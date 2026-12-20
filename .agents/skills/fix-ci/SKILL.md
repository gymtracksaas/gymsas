---
name: fix-ci
description: Diagnose and fix a failing Gymtrack CI run cleanly without over-engineering or weakening gates. Use when GitHub Actions (Avrea or Blacksmith) or CircleCI fails.
---

# Fix a failing Gymtrack CI run

1. **Read the exact failed SHA, job, and provider first:** Inspect the failing job log from the exact GitHub Actions (Avrea or Blacksmith) run (or run `pnpm ci:status` and `pnpm ci:logs` for protected `main` CircleCI). Never guess or blindly re-dispatch CI.
2. **Classify the failure:**
   - **Real branch defect:** lint, typecheck, `lint:standards`, `lint:tests`, `knip`, OpenAPI contract, unit/HTTP/DB test, or browser journey failure caused by the diff.
   - **Sync mismatch:** unregistered migration catalog/checksum (`pnpm db:register`), stale lockfile, or mismatched pinned workflow SHA.
   - **External flake/infra:** runner outage or transient GitHub/network error (prove from logs before re-dispatching).
3. **Reproduce that single check locally:** Map the failing CI job to its local command (`pnpm lint:standards`, `pnpm lint:tests`, `pnpm check:contract`, `pnpm checks:changed --test <file>`, `pnpm test:database`, or targeted `pnpm qa:journeys --ephemeral-ports`). Never "debug by push" across repeated CI runs.
4. **Apply the smallest root-cause fix — hard bans:**
   - Never weaken test assertions, loosen lint/tsconfig rules, add retries/sleeps/timeout overrides, or skip tests without `// quarantine: #<iid> <reason>`.
   - Never weaken DB grants, constraints, or RLS policies to pass database validation.
   - Never rewrite `.circleci/config.yml` or CI scripts to mask an application defect.
5. **Re-verify locally, then route re-validation by branch:**
   - Re-run the exact failed check plus `pnpm checks:changed --with-lint` before pushing. Every new push invalidates prior CI and review evidence.
   - **Ready feature MR:** push one clean fix commit and trigger a **fresh** `pnpm ci:run --mr <iid> --watch` (pass `--with-browser` when re-validating a failed browser shard or browser-journey change, since feature-MR `run_browser` defaults to `false`; GitHub reruns are diagnostic only, and required status publication requires a first-attempt run, including after a confirmed transient flake).
   - **Draft feature MR (standalone evidence only):** avoid iterative `--no-report` loops; validate locally first and run `pnpm ci:run --no-report --watch` only when standalone draft evidence is explicitly needed.
   - **`develop`:** land the fix through the reviewed workflow, then run `pnpm ci:run --watch` (`--mr` is rejected on protected branches).
   - **Protected `main` (CircleCI):** inspect the exact failed SHA and job and route any fix through the authorized release workflow in [main-release-gate.md](../../../docs/production/main-release-gate.md#3-merged-main-ci) — never push casually to `main`, which triggers the production release pipeline.

## Done when

- Exact failed SHA, provider, and job error are quoted and root cause is fixed minimally.
- Local reproduction passed before pushing, and the branch-appropriate fresh CI run is green on the new exact `HEAD` SHA with zero weakened checks.
