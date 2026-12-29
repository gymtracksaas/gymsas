---
name: triage
description: Triage Gymtrack GitHub issues, detect duplicates, verify claims, set labels/priorities, and prepare agent-ready briefs. Use when organizing the backlog or grooming an issue.
---

# Triage Gymtrack GitHub issues

Follow [GitHub task rules](../../../docs/agents/workflow.md#5-github-issues-branches-and-handoff) and use `gh` with the repository's existing GitHub labels and templates ([Engineering task](../../../.github/ISSUE_TEMPLATE/03-task.yml), [Bug report](../../../.github/ISSUE_TEMPLATE/01-bug.yml), [Feature request](../../../.github/ISSUE_TEMPLATE/02-feature.yml)).

## Gymtrack label vocabulary

- **Status (pick exactly one; flag conflicts before editing):** `status::backlog`, `status::ready`, `status::in-progress`, `status::in-review`, `status::blocked`.
- **Priority (for actionable work):** `priority::p0-blocker`, `priority::p1-high`, `priority::p2-normal`, `priority::p3-low`.
- **Category / resolution:** `bug`, `enhancement`, `feat`, `chore`, `performance`, `documentation`, `accessibility`, `observability`, `area::ci`, `ci`, `ci-optimization`, `release-pipeline`, `type::workflow`, `duplicate`, `invalid`, `wontfix`, `question`.
- **Release (only when the owner has assigned one):** the matching `release::v<version>`.

The live list is `gh label list`. Do not create a label without the owner's agreement.

## Workflow

1. **Backlog scan (when asked what needs attention or what is next):**
   - Query open issues (`gh issue list --limit 50`) and open pull requests (`gh pr list`) when relevant.
   - Group into three concise buckets with counts and one-line summaries: **(a)** untriaged (missing `status::*` or `priority::*`), **(b)** `status::blocked` (check whether blockers cleared), and **(c)** `status::ready` ordered by priority (`p0-blocker` -> `p1-high` -> `p2-normal`). Let the user choose what to work on.
2. **Inspect and verify a specific issue (`#<issue-number>` or new request):**
   - Read the full issue and comments (`gh issue view <issue-number> --comments`) plus [CONTEXT.md](../../../CONTEXT.md). Do not re-ask questions already answered in comments.
   - Check the codebase by **domain concept** (not just title wording) and scan open issues and pull requests for **already-implemented behavior**, **duplicates**, or conflicts with security/tenancy boundaries; report the exact files or `#<issue-number>` checked.
   - For a bug, trace the code path before scoping. Runtime reproduction follows the [local verification rule](../../../AGENTS.md#local-verification). Label unverified hypotheses clearly and never invent issue IDs.
3. **Clarify gaps before editing:**
   - If the goal, acceptance criteria, tenant/role behavior, dependencies, or a product decision are missing, ask focused, concrete questions one round at a time instead of guessing.
4. **Recommend and apply changes with confirmation:**
   - Present the proposed category, priority, status transition, dependencies, and any comment/edit/close action, and confirm with the user before mutating GitHub (unless explicitly authorized for batch triage, or when you [claim your own task](../../../docs/agents/workflow.md#claim-the-issue-first)).
   - For an actionable issue, align its body with [Engineering task](../../../.github/ISSUE_TEMPLATE/03-task.yml) or [Bug report](../../../.github/ISSUE_TEMPLATE/01-bug.yml) (Goal, Context/evidence, In/Out of scope, testable ACs, Ownership/dependencies, Risk/failure cases, Verification plan, Completion boundary).
   - Move to `status::ready` only when the [Ready checklist](../../../.github/ISSUE_TEMPLATE/03-task.yml) is satisfied and scope fits **one reviewable pull request** (propose splitting larger initiatives into bounded issues).
   - For already-implemented, `duplicate`, `invalid`, or `wontfix` issues, explain the exact code path, duplicate `#<issue-number>`, or reason before closing.

## Done when

- Codebase/duplicate check is completed with exact files or `#<issue-number>` references reported.
- Proposed or applied labels carry at most one `status::*` label plus clear category and priority, with user confirmation before any GitHub mutation.
- Any issue marked `status::ready` has bounded single-PR scope, testable acceptance criteria, verified dependencies/blockers, and a realistic verification plan with zero secrets or invented IDs.
