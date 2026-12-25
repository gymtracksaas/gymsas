---
name: review-mr
description: Perform an exact-SHA defect review of a Gymtrack MR or branch diff. Use when reviewing code changes, MRs, or running a pre-MR self-review.
---

# Review a Gymtrack MR

Follow [REVIEW.md](../../../REVIEW.md) and [CODE-STANDARDS.md](../../../CODE-STANDARDS.md) on the exact revision.

1. **Pin exact scope:** Resolve the MR's actual target (base) SHA and source (`HEAD`) SHA, confirm `HEAD` matches the MR, and diff those exact revisions (`git diff <base-sha>...<source-sha>`) — never assume `develop...HEAD` on a `develop` -> `main` release MR. Read the linked issue acceptance criteria, affected callers, and [MR template](../../../.github/pull_request_template.md).
2. **Inspect for high-impact defects:**
   - **Security & tenancy (`P0`/`P1`):** Submitted org/site/role IDs treated as entitlement; DB queries escaping identity-bound `tx`; missing `gymtrack_runtime`/RLS verification; custom-role `RBAC_CUSTOM_ROLE_ACTIONS` gaps; widened public responses missing explicit allowlists; leaked secrets or raw DB/provider errors.
   - **Correctness & SQL (`P1`/`P2`):** Non-atomic multi-step writes; float math on money or site-local date vs UTC mix-ups; edited or reapplied SQL migrations; API/OpenAPI/Web contract drift; missing failure or recovery handling.
   - **Quality & performance (`P2`):** N+1 loops, request waterfalls, unbounded lists, idle `setInterval` polling, `"use cache"` / `unstable_cache`, `revalidatePath("/", "layout")`, redundant `getContext()`, unreasoned `any` or lint suppressions, weakened assertions/grants/policies, or over-engineered abstractions. Check SQL/RLS and DB changes for raw `current_setting(...)` without a scalar `(SELECT ...)` InitPlan, repeated RLS-table references in one query, correlated `EXISTS` subplans on high-row tables, unnecessary `RETURNING` on RLS inserts, `SECURITY DEFINER` helpers on `SELECT` policies or missing credential-gate checks in definer helpers, lock-order inversion (`organization_mutex` must come first), assumed ordering between transaction timestamps (`reversed_at >= received_at`), `.prepare()` / `prepare: true` or `max > 4` on port `6543`, raw-SQL arrays missing `to_jsonb(...)`, `57014` timeouts mapped to `500`, deep `OFFSET` scans, or bypassed `dashboard_cash_*` projections.
   - **Boundary proof, tests & docs:** Verify applicable items in the [boundary evidence checklist](../verify/SKILL.md#boundary-evidence-checklist). Apply the [Testing Keep Bar](../../../docs/TESTING.md) — any request for a new permanent test must name the exact future regression and why types, schemas, lint, and existing tests would miss it. Flag flaky waits/retries (`pnpm lint:tests`). Confirm owning docs match the [docs impact trigger map](../../../docs/agents/workflow.md#docs-impact-trigger-map).
3. **Check the automated findings:** Read the CodeQL, Sonar and any CodeRabbit results for the exact head, and check that each has a truthful [disposition](../../../REVIEW.md#automated-findings). Form your own view of the diff first. Scanner output is not an independent review, and a missing result needs a recorded reason. Verify the [required attempt](../../../docs/agents/testing.md#coderabbit-review) on substantial PRs.
4. **Report only actionable findings:** Start with the count of substantive findings (or `No substantive findings found` with checks and limits). For each finding include severity (`P0`–`P3`), `file:line`, trigger, practical impact, and evidence. Keep unverified concerns as questions, exclude style nits, and separate missing CI/approval from code defects.

## Done when

Emit both required blocks from [REVIEW.md](../../../REVIEW.md#required-review-output-format):

1. **Code Verdict (`PASS` / `HOLD`):** exact reviewed source SHA, base SHA, and substantive findings (`HOLD` on `P0`–`P2` or acceptance-blocking `P3`).
2. **Merge checklist** Verify `validation-gate` for `develop` or `release-gate` for `main` on the current PR, complete evidence, and independent review or an explicit owner exception.
