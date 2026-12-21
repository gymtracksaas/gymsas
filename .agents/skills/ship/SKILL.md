---
name: ship
description: Prepare, validate, and ship a Gymtrack MR to develop safely through GitLab and GitHub Actions CI. Use when opening an MR, running CI gates, or merging.
---

# Ship a Gymtrack MR

Follow [docs/ci-cd.md](../../../docs/ci-cd.md) and [workflow.md](../../../docs/agents/workflow.md).

1. **Pre-flight before pushing:**
   - Confirm clean `git status`, valid branch name (`<type>/<iid>-<description_with_underscores>` using a real GitLab issue IID; never invent one), and focused commits.
   - Complete the [verify skill](../verify/SKILL.md) locally (`pnpm checks:changed --with-lint` plus applicable boundary checks) and pass the [fail-closed pre-MR self-check](../../../docs/agents/workflow.md#fail-closed-pre-mr-self-check).
2. **Open or update the GitLab MR targeting `develop`:**
   - Complete [Default.md](../../../.gitlab/merge_request_templates/Default.md): `Refs #<iid>` (use `Closes #<iid>` only when merge satisfies the full completion boundary), `## Outcome` evidence table, `## Docs impact`, exact `HEAD` SHA, local checks/screenshots, and the 5-line `## Mini-retro` (plus 1 compact entry in [retro-log.md](../../../docs/agents/retro-log.md) on non-trivial tasks). Add the MR URL to the linked issue.
   - Keep the MR as **Draft** while still iterating — draft pushes do not automatically dispatch CI. **Do not run iterative `--no-report` full CI loops on Draft MRs:** validate locally first, rebase on `develop`, finish self-review, mark the MR **Ready**, then run `pnpm ci:run --mr <iid> --watch` once (use `pnpm ci:run --no-report --watch` only for an explicit standalone draft evidence need).
3. **Run exact-head CI once when Ready:**
   - Push the branch, inspect with `pnpm ci:run --mr <iid> --dry-run`, then run `pnpm ci:run --mr <iid> --watch` once (pass `--with-browser` when the MR changes browser journeys, since feature-MR `run_browser` defaults to `false`; default `--provider avrea`, and **do not pass `--provider blacksmith` while Avrea is below 80% of its monthly free allowance** — switch only at/above 80% or for failover). If an exact-SHA passing `--no-report` run with a live `plan-policy-1` artifact already exists, `pnpm ci:run --mr <iid> --watch` automatically publishes its verified status via `publish-verified-status.yml` (~15 s, 0 managed-runner minutes) instead of re-running full CI. Note that the hosted CI planner classifies the full diff independently (`.agents/**/*.md` docs skip managed stages; non-Markdown files fail closed).
   - Confirm **both** the reported GitHub Actions run (recording its actual observed workflow SHA) **and** the selected GitLab pipeline + `Blacksmith / Gymtrack validation` status match the exact current MR `HEAD` SHA. Re-verify after every new push; a Vercel preview check alone is never sufficient.
4. **Respect merge and release authority:**
   - Merge readiness alone never authorizes a merge. Require independent human review at the exact SHA — or explicit owner-authorized autonomous `develop` merge recorded per [ci-cd.md](../../../docs/ci-cd.md#record-review-or-an-owner-exception).
   - Never merge into `main` or execute PROD deployment/SQL without explicit per-release owner authorization under [standing authorization](../../../AGENTS.md#standing-authorization) and [rollout.md](../../../docs/production/rollout.md).
5. **Post-merge verification and live reality check (after authorized `develop` merge):**
   - Verify `glab api projects/86933795` shows `merge_method: "ff"` and squash was not used — when both hold, the merged `develop` tip is the exact SHA already validated on the MR, so skip redundant post-merge `develop` dispatch for FF-merged feature MRs. Run full unskipped `pnpm ci:run --watch` on `develop` before `develop` → `main` release candidates and after any non-FF or squashed merge.
   - After DEV deploys, verify real live DEV behavior (health endpoints, affected user path, and Sentry/Grafana telemetry when available)—green CI alone does not prove live DEV health.

## Done when

- MR URL, exact final `HEAD` SHA, green GitHub Actions run URL + actual workflow SHA, matching selected GitLab pipeline/status, and review/merge authority are recorded in the MR.
- Fast-forward exact-SHA merge verified (or post-merge `develop` validation completed after a non-FF merge).
