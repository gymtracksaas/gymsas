# Agent task workflow

## 1. Establish the outcome and current phase

Read root/app guidance and `CONTEXT.md`, then the linked issue, acceptance criteria and blockers. Inspect git status, the target branch, affected code, tests and contracts. Use `pnpm doctor` for local prerequisite diagnosis; it does not connect to services or establish hosted readiness. Resume an existing authorized branch without discarding unrelated edits. For new application work start from updated `develop`; config work belongs in the active GitHub config repo targeting `main`. For tracker conventions and the pending Linear-to-GitLab migration handoff, see [GitLab tasks](gitlab-tasks.md).

State the user-visible outcome, affected boundaries and smallest useful verification. Resolve unknown behavior from code and official version-matched docs. Ask about an unresolved product decision only when it changes correctness; continue independent authorized work. Do not infer feature completeness from an existing table, route or page.

Use the [standing authorization](../../AGENTS.md#standing-authorization-for-project-work) throughout the task. Choose routine implementation details from existing patterns and acceptance criteria, then implement and verify them without asking the owner to choose each step. Carry the task through its authorized finish boundary; a plan, partial patch or passing unit check alone is not completion. Reuse explicit authorization already given in the conversation instead of requesting it again.

| Surface or phase | What it means here | Why it matters |
|---|---|---|
| Product/domain | Organizations, staff/site access, members, plans and memberships; inspect current implementation/tests | Financial/calendar features and other journeys need their own implementation evidence; undecided behavior must not be invented |
| Local implementation | Local Next.js and NestJS against shared DEV for real journeys | No local DB setup prerequisite, but DEV writes affect others |
| Isolated validation | Unit/HTTP checks and disposable PostgreSQL acceptance | Repeatable permission/constraint testing without changing hosted data |
| Shared DEV schema | Authorized agent or owner applies versioned SQL under the migration procedure and records receipt before integration | DEV may temporarily be ahead of `develop`; compatibility is required |
| MR/integration | Current-source CI and [review evidence](git-ci-shipping.md#record-review-or-an-owner-exception), then protected validation after merge | Source checks do not prove the eventual merged revision |
| Local acceptance | Local web/API against shared Supabase DEV with restricted runtime credentials | Record local results as local; they do not establish a hosted deployment or hosted acceptance |
| Provider/hosted acceptance | Owner verifies provider deployment, environment and hosted smoke | Agents do not manage provider projects or use hosted acceptance endpoints |

Before implementation, apply the [unified issue-writing standard and Ready checklist](gitlab-tasks.md#unified-issue-writing-standard). Confirm scope, testable acceptance, dependencies, permissions and the completion boundary. Resolve blocking product decisions without repeating authorization already given.

## 2. Implement a small complete slice

Work alone unless the human request or user-supplied task prompt explicitly requests delegation; do not spawn agents just because a task has independent parts. Before starting a requested subagent, ask which model to use and wait for the answer unless the user already specified it for that delegation. Follow the [subagent handoff and execution rules](agent-execution.md#subagents-are-opt-in), including bounded count/roles, model selection and file ownership. The task owner integrates and validates the final candidate. Coordinate heavy commands across participating tasks on the same machine and follow the [Windows/Linux shell rules](agent-execution.md#match-the-os-and-shell).

Trace the changed journey through UI, API, verified identity, database and config as applicable. For architectural or performance work, follow [design and optimization rules](architecture-and-design.md) and name the current constraint, alternatives and observable target before implementing machinery. Preserve the existing API transport, validators, transaction helpers and error contracts. Prefer explicit types and small domain functions; avoid speculative abstractions, broad formatting changes or dependency upgrades. Change callers and contracts together. Add behavior tests for meaningful logic or a regression, including denial cases when access changes.

Before calling a feature complete, record only the applicable coverage in the MR:

| Boundary | Check |
|---|---|
| Entry points and callers | List/detail/create/edit routes and every existing caller of the changed operation |
| Identity and lifecycle | Owner/manager/platform-admin distinctions; assigned/unassigned sites, revocation and suspension |
| State transitions | Entry, permitted reversal or recovery, refresh/persistence, and failure without false success |
| Contract and data | Web validator/transport, API input/output, SQL/RLS and relevant config agree |

This is a change-impact check, not a request to add new product behavior. If reversal semantics are undecided, surface that decision instead of inventing them.

For all business-table access changes, read [database security](database-security.md) and require isolated PostgreSQL acceptance. API-only work using existing schema does not require SQL application or a migration-ownership claim. If schema/grants/RLS change, follow [migrations](../database-migrations.md): claim SQL ownership, check pending DEV candidates and apply the risk-specific review/validation required by the runbook and issue. Follow its commit/push, MR/CI, preview/apply, local acceptance, receipt and compatibility procedure; do not reconstruct migration commands from memory. Standing authorization covers task-required migrations to the verified designated DEV database under that procedure; other hosted writes require their own authorization.

## 3. Verify the boundary that changed

Use pinned toolchain declarations and frozen installs. Follow [focused local checks](testing-debugging.md#focused-checks) during editing and before handoff, including changed callers/shared helpers and relevant lint/types. Full app/repository test suites and `check:web`/`check:api`/`check` are not default local handoff requirements; broaden only for an explicit request or a documented diagnostic/change-impact reason. Required CI still runs its full jobs on the exact final candidate before merge. Business-table access and SQL/auth/RLS changes need isolated real PostgreSQL acceptance, even without a migration. Test changed web journeys locally against the local API and shared DEV when authorized; provider deployment and hosted acceptance remain owner-owned. Docs-only changes need link, command and consistency checks rather than a full build.

Follow [completion and validation handling](agent-execution.md#observe-completion-instead-of-sleeping): wait for actual completion, inspect exit/result, and use bounded status polling only when completion notifications are unavailable. Starting a check is not a pass. Record command, revision/dirty state, environment, duration, outcome, meaningful skips and log location. A mocked HTTP test is not real database proof; a skipped PostgreSQL test is not a pass. Keep unrelated baseline failures separate. If access/tooling is unavailable, complete the safe work and report the exact missing evidence; do not weaken checks or claim success.

When blocked, stop only the dependent action. Continue implementation, focused checks and documentation that do not depend on the missing decision or access. Before asking for help, inspect the relevant local configuration and owning guide without exposing secrets. Report the failed prerequisite, evidence, safe recovery attempted and the smallest owner action needed. Do not treat optional tooling or an unrelated baseline failure as a blocker for the whole task.

## 4. Review and decide merge readiness

Self-review the diff for acceptance criteria, unauthorized fields, tenant/site denial, secrets, compatibility, unrelated changes and stale docs. Open/update the MR description with outcome, scope, test evidence and remaining blockers. Use the repository MR template when available. Every issue implementation MR must include `Refs #<iid>` or the full cross-project issue URL; add the MR URL to the issue and maintain acceptance evidence there. Use `Closes` only when merge meets the entire issue completion boundary, and do not assume automatic closure into `develop`. Use [Git/CI shipping](git-ci-shipping.md) as the canonical merge gate:

- All applicable required checks in the candidate's CI configuration succeed, including the complete applicable CircleCI workflow's canonical job set for the final source SHA, as defined in [Git/CI shipping](git-ci-shipping.md) and checked by the existing `scripts/ci/circleci-evidence.mjs` validator when invoked, with correct workflow/config and MR pipeline/ref association. A gate-only green is insufficient. Vercel-only success is insufficient.
- Apply the [review requirement](git-ci-shipping.md#record-review-or-an-owner-exception) to the exact final SHA. Every later push needs fresh CI and review evidence.
- Applicable migration ownership, checksum/receipt, compatibility and DEV-ahead evidence is complete; unresolved acceptance or activation blockers keep the MR draft.
- Merge conflicts and blocking discussions are resolved. Recheck the current head and gates immediately before any authorized merge.

Ready for review, merge-ready and permission to merge are separate. Do not merge or release without task authorization. Post-merge protected validation remains required; provider deployment and hosted acceptance follow owner procedures in [delivery](../simple-delivery.md). This documentation change does not enable CI-gated DEV releases.

## 5. Handoff without losing state

Report the branch/MR and exact commit, what changed and why, checks passed/failed/skipped, and the next concrete blocker or action. Distinguish code complete, CI passed, reviewed, merged, deployed and hosted acceptance passed. For multi-session work, keep a compact acceptance table in the existing issue/MR: criterion, current evidence and unresolved gap. Before handoff or compaction, preserve the target, branch/head, changed files, checks/links, owned fixture/process state and next action. The next agent checks current git/MR/CI state before trusting old notes. Do not create a parallel feature ledger in the repository or mark a criterion passed without its evidence. Omit tokens, credentials and private fixture data.
