---
name: ship
description: Prepare, validate, and ship a Gymtrack MR to develop safely through GitLab and Blacksmith CI. Use when opening an MR, running CI gates, or merging.
---

# Ship a Gymtrack MR

Follow [docs/ci-cd.md](../../../docs/ci-cd.md) and [workflow.md](../../../docs/agents/workflow.md).

1. **Pre-flight before pushing:**
   - Confirm clean `git status`, valid branch name (`<type>/<iid>-<description_with_underscores>` using a real GitLab issue IID; never invent one), and focused commits.
   - Complete the [verify skill](../verify/SKILL.md) locally (`pnpm checks:changed --with-lint` plus applicable boundary checks) and pass the [fail-closed pre-MR self-check](../../../docs/agents/workflow.md#fail-closed-pre-mr-self-check).
2. **Open or update the GitLab MR targeting `develop`:**
   - Complete [Default.md](../../../.gitlab/merge_request_templates/Default.md): `Refs #<iid>` (use `Closes #<iid>` only when merge satisfies the full completion boundary), `## Outcome` evidence table, `## Docs impact`, exact `HEAD` SHA, and local checks. Add the MR URL to the linked issue.
   - Keep the MR as **Draft** while still iterating — draft pushes do not automatically dispatch CI (use `pnpm ci:run --no-report --watch` only when standalone draft evidence is needed).
3. **Run exact-head CI once when Ready:**
   - Push the branch, inspect with `pnpm ci:run --mr <iid> --dry-run`, then run `pnpm ci:run --mr <iid> --watch`. Note that the hosted CI planner classifies the full diff independently (paths outside its docs allowlist, including skill directories, run full Blacksmith validation).
   - Confirm **both** the reported GitHub Actions/Blacksmith run (recording its actual observed workflow SHA) **and** the selected GitLab pipeline + `Blacksmith / Gymtrack validation` status match the exact current MR `HEAD` SHA. Re-verify after every new push; a Vercel preview check alone is never sufficient.
4. **Respect merge and release authority:**
   - Merge readiness alone never authorizes a merge. Require independent human review at the exact SHA — or explicit owner-authorized autonomous `develop` merge recorded per [ci-cd.md](../../../docs/ci-cd.md#record-review-or-an-owner-exception).
   - Never merge into `main` or execute PROD deployment/SQL without explicit per-release owner authorization under [standing authorization](../../../AGENTS.md#standing-authorization) and [rollout.md](../../../docs/production/rollout.md).
5. **Post-merge verification (after authorized `develop` merge):**
   - Run `pnpm ci:run --watch` on the merged `develop` SHA for app, SQL, or tooling merges. Skip redundant post-merge dispatch after pure docs-only or CI-script/pin-only merges (note it as a planned skip while the MR is still open).

## Done when

- MR URL, exact final `HEAD` SHA, green GitHub Actions/Blacksmith run URL + actual workflow SHA, matching selected GitLab pipeline/status, and review/merge authority are recorded in the MR.
- Post-merge `develop` validation is completed (or skipped with pure-docs/CI-pin reason) after merge.
