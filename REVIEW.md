# Review guidance

Find defects that could break the change's intended behavior. Read the linked issue, [CODE-STANDARDS.md](CODE-STANDARDS.md), relevant contracts and changed callers. [Git/CI shipping](docs/ci-cd.md) owns merge gates and approval policy; [agent delivery](docs/delivery.md) owns delivery coordination. This guide does not authorize a merge, deployment or subagent.

## Review the exact change

- Record the reviewed SHA and base. Confirm the SHA matches the MR head.
- Scale depth to impact. Read authorization, tenancy, payments, SQL, credentials, CI and release changes closely. For docs, check that instructions are true, usable and consistent with their owning source.
- Look for submitted IDs treated as entitlement, work escaping identity-bound `tx` (direct `database.db` calls), weakened RLS/grants/tests, expanded migration authority or a disabled delivery path described as active. Check SQL/RLS and DB changes for raw `current_setting(...)` without a scalar `(SELECT ...)` InitPlan, repeated RLS-table references in one query, correlated `EXISTS` subplans on high-row tables (`payments`, `membership_periods`), unnecessary `RETURNING` on RLS inserts, `SECURITY DEFINER` helpers on `SELECT` policies or missing credential-gate checks in definer helpers, lock-order inversion (`organization_mutex` must come first), assumed ordering between transaction timestamps (`reversed_at >= received_at`), `.prepare()` / `prepare: true` or `max > 4` on port `6543`, raw-SQL arrays missing `to_jsonb(...)` under `fetch_types: false`, Postgres `57014` timeouts mapped to `500`, deep `OFFSET` scans, or bypassing `dashboard_cash_*` projections. Check web changes for idle `setInterval` polling, `"use cache"` / `unstable_cache`, `revalidatePath("/", "layout")`, or redundant `getContext()` calls.
- Check the affected existing entry points, callers and failure/recovery paths. A passing mock or skipped database test is not live proof.
- Apply the [Testing Keep Bar](docs/TESTING.md): any reviewer requesting a new permanent test must name the exact future regression and why existing checks (types, schemas, lint, current tests) would miss it; authors may decline cosmetic or exotic-edge coverage nits.
- Verify the issue acceptance boundary, [MR template](.gitlab/merge_request_templates/Default.md), exact-revision evidence and recovery method. Separate code readiness, merge readiness and operational readiness. Use `Closes` only when the issue's completion boundary is met.

## Report findings people can act on

Start with the number of substantive findings, or say "No substantive findings found" and state the checks and limits. Each finding needs severity, file/line, trigger, practical impact and evidence. Prefer a small reproduction or failing check. An unverified concern is a question, not a confirmed defect.

Report the whole bug class and affected instances together. Exclude style preferences, speculative machinery and unrelated pre-existing defects from the blocking list. Track unrelated defects separately when authorized. Missing CI, approval or provider evidence belongs in a separate readiness list, not disguised as a code defect.

## Required review output format

Every review must emit two blocks:

1. **Code Verdict (`PASS` / `HOLD`):** `HOLD` for P0–P2 defects and any P3 finding that violates a mandatory acceptance criterion; record non-blocking P3 follow-ups in GitLab without triggering an unnecessary correction cycle. Re-reviews inspect only the delta plus previously open findings.
2. **Merge Checklist (`READY` / `BLOCKED`):** exact-head GitHub Actions (Avrea or Blacksmith) validation green (`pnpm ci:run --mr <iid>` + GitLab `Blacksmith / Gymtrack validation` status), MR evidence complete, and independent human approval or explicit owner exception.

## Fix and converge

Authors fix each substantive finding or record why it does not apply. Recheck the reproduction and affected callers after a fix. Later passes review the changed diff, unresolved findings and regressions caused by the fix; do not restart an unrelated whole-repository audit.

When automated reviewers are explicitly requested, use fresh context and bounded scope. After three fix/review rounds, stop repeating patches and reassess the approach with the task owner. Do not install review automation or spawn agents merely because review is required.

Independent human approval is the default for the exact final revision. Follow [Git/CI shipping](docs/ci-cd.md#record-review-or-an-owner-exception) to record the reviewer or an explicit owner exception. Record agent review separately from human approval. Every later push needs renewed evidence.
