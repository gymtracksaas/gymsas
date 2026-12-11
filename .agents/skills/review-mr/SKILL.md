---
name: review-mr
description: Perform an exact-SHA defect review of a Gymtrack MR or branch diff. Use when reviewing code changes, MRs, or running a pre-MR self-review.
---

# Review a Gymtrack MR

Follow [REVIEW.md](../../../REVIEW.md) and [CODE-STANDARDS.md](../../../CODE-STANDARDS.md) on the exact revision.

1. **Pin exact scope:** Record the reviewed `HEAD` SHA and base (`develop`). Confirm the SHA matches the MR head. Read the linked issue acceptance criteria, diff (`git diff develop...HEAD`), affected callers, and [MR template](../../../.gitlab/merge_request_templates/Default.md).
2. **Inspect for high-impact defects:**
   - **Security & tenancy (`P0`/`P1`):** Submitted org/site/role IDs treated as entitlement; DB queries escaping identity-bound `tx`; missing `gymtrack_runtime`/RLS verification; custom-role `RBAC_CUSTOM_ROLE_ACTIONS` gaps; widened public responses missing explicit allowlists; leaked secrets or raw DB/provider errors.
   - **Correctness & SQL (`P1`/`P2`):** Non-atomic multi-step writes; float math on money or site-local date vs UTC mix-ups; edited or reapplied SQL migrations; API/OpenAPI/Web contract drift; missing failure or recovery handling.
   - **Quality & performance (`P2`):** N+1 loops, request waterfalls, unbounded lists, unreasoned `any` or lint suppressions, weakened assertions/grants/policies, or over-engineered abstractions.
   - **Tests & docs:** Apply the [Testing Keep Bar](../../../docs/TESTING.md) — any request for a new permanent test must name the exact future regression and why types, schemas, lint, and existing tests would miss it. Flag flaky waits/retries (`pnpm lint:tests`). Confirm owning docs match the [docs impact trigger map](../../../docs/agents/workflow.md#docs-impact-trigger-map).
3. **Report only actionable findings:** Start with the count of substantive findings (or `No substantive findings found` with checks and limits). For each finding include severity (`P0`–`P3`), `file:line`, trigger, practical impact, and evidence. Keep unverified concerns as questions, exclude style nits, and separate missing CI/approval from code defects.

## Done when

Emit both required blocks from [REVIEW.md](../../../REVIEW.md#required-review-output-format):

1. **Code Verdict (`PASS` / `HOLD`):** exact reviewed SHA, base, and substantive findings (`HOLD` on `P0`–`P2` or acceptance-blocking `P3`).
2. **Merge Checklist (`READY` / `BLOCKED`):** exact-head GitHub Actions/Blacksmith CI green + GitLab status association, MR evidence complete, and independent human review (or explicit owner exception).
