---
name: review-mr
description: Perform an exact-SHA defect review of a Gymtrack pull request (PR or MR) or branch diff. Use when reviewing code changes or running a pre-PR self-review.
---

# Review a Gymtrack pull request

[REVIEW.md](../../../REVIEW.md) owns the review policy, finding format and output. **Before reading a diff that touches SQL, API or web requests, read the [performance and database rules](../../../CODE-STANDARDS.md#3-performance-by-default).** They are the checklist for those lines.

1. **Pin the revision.** Resolve the real base and head SHAs, confirm that the head matches the PR, and diff them with `git diff <base-sha>...<head-sha>`. Do not assume `develop...HEAD`: a release PR targets `main`. Read the issue's acceptance criteria and the affected callers. Review the code and existing evidence; the [local verification rule](../../../AGENTS.md#local-verification) applies to reviewers too.
2. **Look for high-impact defects:**
   - **Security and tenancy (`P0`/`P1`):** submitted IDs treated as entitlement; queries outside the identity-bound `tx`; missing RLS or `gymtrack_runtime` proof; `RBAC_CUSTOM_ROLE_ACTIONS` gaps; responses without an allowlist; leaked secrets or raw provider errors.
   - **Correctness and SQL (`P1`/`P2`):** writes that are not atomic; float money; local dates mixed with UTC; edited or reapplied migrations; API, OpenAPI and web drift; missing failure or recovery handling.
   - **Performance and quality (`P2`):** any breach of the performance and database rules; unreasoned `any` or suppressions; weakened assertions, grants or policies; needless abstraction.
   - **Proof and docs:** missing items from the [boundary checklist](../verify/SKILL.md#boundary-evidence-checklist), flaky waits, or owning docs missed by the [docs impact map](../../../docs/agents/workflow.md#docs-impact-trigger-map). A request for a new permanent test must meet the [Testing Keep Bar](../../../docs/TESTING.md).
   - **Undisclosed decisions:** behavior, scope, data or security choices in the diff that neither the issue nor the PR names.
3. **Check the automated findings** for the exact head after you form your own view. Each needs a truthful [disposition](../../../REVIEW.md#automated-findings).
4. **Report** in the [REVIEW.md format](../../../REVIEW.md#report-findings-people-can-act-on). Keep unverified concerns as questions, and name runtime proof that did not run. Missing local runtime proof alone is not a defect, but required CI, SQL and release gates still apply.

## Done when

Both blocks of the [required output](../../../REVIEW.md#required-review-output-format) are written, with the exact head and base SHAs.
