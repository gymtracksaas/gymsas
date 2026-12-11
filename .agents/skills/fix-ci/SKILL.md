---
name: fix-ci
description: Diagnose and fix a failing Gymtrack CI run cleanly without over-engineering or weakening gates. Use when GitHub Actions, Blacksmith, or CircleCI fails.
---

# Fix a failing Gymtrack CI run

1. **Read the exact failing job and log first:** Inspect the failing job in the GitHub Actions / Blacksmith run (or run `pnpm ci:status` and `pnpm ci:logs` for protected `main` CircleCI). Never guess or blindly re-dispatch CI.
2. **Classify the failure:**
   - **Real branch defect:** lint, typecheck, `lint:standards`, `lint:tests`, `knip`, OpenAPI contract, unit/HTTP/DB test, or browser journey failure caused by the diff.
   - **Sync mismatch:** unregistered migration catalog/checksum (`pnpm db:register`), stale lockfile, or mismatched pinned workflow SHA.
   - **External flake/infra:** runner outage or transient GitHub/network error (prove from logs before retrying).
3. **Reproduce that single check locally:** Map the failing CI job to its local command (`pnpm lint:standards`, `pnpm lint:tests`, `pnpm check:contract`, `pnpm checks:changed --test <file>`, `pnpm test:database`, or targeted `pnpm qa:journeys --ephemeral-ports`). Never "debug by push" across repeated CI runs.
4. **Apply the smallest root-cause fix — hard bans:**
   - Never weaken test assertions, loosen lint/tsconfig rules, add retries/sleeps/timeout overrides, or skip tests without `// quarantine: #<iid> <reason>`.
   - Never weaken DB grants, constraints, or RLS policies to pass database validation.
   - Never rewrite `.circleci/config.yml` or CI scripts to mask an application defect.
5. **Re-verify locally, then dispatch once:** Re-run the exact failed check plus `pnpm checks:changed --with-lint`, push one clean fix commit, and run `pnpm ci:run --mr <iid> --watch`. Remember that every new push invalidates prior CI and review evidence.

## Done when

- Exact failing job/error is quoted and root cause is fixed minimally.
- Local reproduction passed before pushing, and the new exact `HEAD` SHA is green on CI with zero weakened checks.
