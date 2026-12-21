---
name: triage
description: Triage Gymtrack GitLab issues, detect duplicates, verify claims, set labels/priorities, and prepare agent-ready briefs. Use when organizing the backlog or grooming an issue.
---

# Triage Gymtrack GitLab issues

Follow [GitLab task rules](../../../docs/agents/workflow.md#5-gitlab-issues-branches-and-handoff) and use `glab` with the repository's existing GitLab labels and templates ([Agent Task](../../../.gitlab/issue_templates/Agent%20Task.md), [Bug](../../../.gitlab/issue_templates/Bug.md)).

## Gymtrack label vocabulary

- **Status (pick exactly one; flag conflicts before editing):** `status::backlog`, `status::ready`, `status::in-progress`, `status::in-review`, `status::blocked`.
- **Priority (for actionable work):** `priority::p0-blocker`, `priority::p1-high`, `priority::p2-normal`, `priority::p3-low`.
- **Category / resolution:** `bug`, `enhancement`, `feat`, `performance`, `documentation`, `accessibility`, `observability`, `area::ci`, `ci`, `ci-optimization`, `release-pipeline`, `type::workflow`, `duplicate`, `invalid`, `wontfix`, `question`.

## Workflow

1. **Backlog scan (when asked what needs attention or what is next):**
   - Query open issues (`glab issue list --per-page 50`) and open MRs (`glab mr list`) when relevant.
   - Group into three concise buckets with counts and one-line summaries: **(a)** untriaged (missing `status::*` or `priority::*`), **(b)** `status::blocked` (check whether blockers cleared), and **(c)** `status::ready` ordered by priority (`p0-blocker` -> `p1-high` -> `p2-normal`). Let the user choose what to work on.
2. **Inspect and verify a specific issue (`#<iid>` or new request):**
   - Read the full issue and comments (`glab issue view <iid> --comments`) plus [CONTEXT.md](../../../CONTEXT.md). Do not re-ask questions already answered in comments.
   - Check the codebase by **domain concept** (not just title wording) and scan open issues/MRs for **already-implemented behavior**, **duplicates**, or conflicts with security/tenancy boundaries; report the exact files or `#<iid>` checked.
   - For a bug, trace the code path or reproduce the symptom on the real boundary before scoping. Label unverified hypotheses clearly and never invent issue IDs.
3. **Clarify gaps before editing:**
   - If the goal, acceptance criteria, tenant/role behavior, dependencies, or a product decision are missing, ask focused, concrete questions one round at a time instead of guessing.
4. **Recommend and apply changes with confirmation:**
   - Present the proposed category, priority, status transition, dependencies, and any comment/edit/close action, and confirm with the user before mutating GitLab (unless explicitly authorized for batch triage).
   - For an actionable issue, align its body with [Agent Task](../../../.gitlab/issue_templates/Agent%20Task.md) or [Bug](../../../.gitlab/issue_templates/Bug.md) (Goal, Context/evidence, In/Out of scope, testable ACs, Ownership/dependencies, Risk/failure cases, Verification plan, Completion boundary).
   - Move to `status::ready` only when the [Ready checklist](../../../.gitlab/issue_templates/Agent%20Task.md#ready-checklist) is satisfied and scope fits **one reviewable MR** (propose splitting larger initiatives into bounded issues).
   - For already-implemented, `duplicate`, `invalid`, or `wontfix` issues, explain the exact code path, duplicate `#<iid>`, or reason before closing.

## Done when

- Codebase/duplicate check is completed with exact files or `#<iid>` references reported.
- Proposed or applied labels carry at most one `status::*` label plus clear category and priority, with user confirmation before any GitLab mutation.
- Any issue marked `status::ready` has bounded single-MR scope, testable acceptance criteria, verified dependencies/blockers, and a realistic verification plan with zero secrets or invented IDs.
