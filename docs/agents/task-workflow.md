# Agent task workflow

## 1. Establish the sprint slice and current phase

Read root/app guidance, [CODE-STANDARDS.md](../../CODE-STANDARDS.md) and [CONTEXT.md](../../CONTEXT.md), then the approved sprint issue, acceptance criteria and blockers. Inspect git status, current branch, target branch, affected code, tests and contracts. Use `pnpm doctor` for offline prerequisite diagnosis. Resume an existing authorized branch without discarding unrelated edits; for new application work start from updated `develop`. Config changes belong in the active GitHub config repo targeting `main`. For tracker conventions, see [GitLab tasks](gitlab-tasks.md).

State the user-visible outcome, affected boundaries and smallest useful verification before editing. Keep CI, runner, delivery and unrelated cleanup out of feature scope unless they directly block that outcome or have their own approved issue. Resolve unknown behavior from code and version-matched docs. Ask about an unresolved product decision only when it changes correctness; continue independent authorized work. Never infer feature completeness from an existing table, route or page.

Use [standing authorization](../../AGENTS.md#standing-authorization) throughout the task. Choose routine implementation details from existing patterns and acceptance criteria, then implement and verify them without asking the owner to choose each step. Carry the task through its authorized finish boundary; a plan, partial patch or passing unit check alone is not completion.

| Surface or phase | What it means here | Why it matters |
|---|---|---|
| Product/domain | Organizations, staff/site access, custom roles, members, plans and memberships; inspect current implementation/tests | Undecided behavior must not be invented |
| Focused validation | Unit, HTTP and contract checks via `pnpm checks:changed` plus lint/typecheck | Fast proof of changed logic and contracts |
| Isolated DB acceptance | Disposable PostgreSQL 17 via `pnpm test:database` | Proves real SQL, constraints, grants and RLS under `gymtrack_runtime` |
| Disposable browser acceptance | Local web + API + disposable PG via `pnpm qa:journeys` | Default local end-to-end proof while shared DEV auth is blocked |
| Browser regression proof | `pnpm qa:prove` with the [required arguments](../../tests/e2e/README.md#prove-an-application-regression) | Shows the targeted assertion failing on base and passing on head |
| Shared DEV schema / checks | Authorized pre-merge DEV migration under [migration procedure](../database-migrations.md#author-and-apply); shared DEV app checks only when unblocked and required | DEV writes affect others and DEV may temporarily be ahead of `develop` |
| MR / integration | Exact-head CircleCI evidence and [review evidence](git-ci-shipping.md#record-review-or-an-owner-exception), then post-merge protected validation | Source checks do not prove the eventual merged revision |
| Hosted acceptance | Owner verifies provider deployment, environment and hosted smoke by default (or an agent executing reviewed PROD smoke under [standing authorization](../../AGENTS.md#standing-authorization)) | Local and disposable proof never establishes hosted acceptance |

Before implementation, apply the [Ready checklist](gitlab-tasks.md#unified-issue-writing-standard). Confirm scope, testable acceptance criteria, dependencies, permissions and completion boundary.

## 2. Implement a small complete vertical slice

Work alone unless the human request or task prompt explicitly requests delegation; do not spawn agents just because a task has independent parts. Before starting a requested subagent, ask which model to use and wait unless already specified. Follow [delegation boundaries](agent-execution.md#subagents-are-opt-in). Coordinate heavy commands across tasks on the same machine and follow the [Windows/Linux shell rules](agent-execution.md#match-the-os-and-shell).

Build one observable vertical slice at a time (Red → Green → Refactor): reproduce the defect or write one failing behavior test through the real changed boundary, write the minimal code to pass, then refine. Trace the changed journey across UI, API, verified identity, database and config as applicable. For architectural or performance changes, follow [architecture and design](architecture-and-design.md) and state the measured constraint and target before adding machinery. Preserve existing API transport, validators, transaction helpers and error contracts; update callers, contracts and tests together.

Before calling a feature complete, walk every applicable surface and record coverage in the MR:

| Surface | Check |
|---|---|
| Entry points and callers | List, detail, create and edit routes, plus every existing caller of the changed operation |
| Identity and lifecycle | Owner, Manager, Custom-role (`role: "custom"` — both stored grant and `RBAC_CUSTOM_ROLE_ACTIONS` activation) and Platform Admin; assigned/unassigned sites, revocation and suspension |
| State transitions | Entry, permitted reversal or recovery, refresh/persistence and failure without false success |
| Contract and data | Web validator/transport, API input/output allowlists, SQL/RLS and relevant config agree |
| UI and accessibility *(when UI changes)* | Real-browser pass checking desktop layout, mobile viewport, keyboard/focus order and loading, empty, error and denied states |

This is a change-impact check, not a request to invent new behavior. If reversal or role semantics are undecided, surface that question instead of guessing.

Before moving to verification, run a quick **solo 4-lens cleanup pass** over your diff (do not spawn subagents unless explicitly requested):

1. **Reuse:** Replace duplicated logic with the nearest existing helper.
2. **Quality:** Remove redundant state, deep nesting, stringly-typed values and dead code (check `git blame` before deleting existing guards).
3. **Efficiency:** Eliminate N+1 queries, unnecessary request waterfalls, unbounded lists and silent catches.
4. **Altitude:** Verify you fixed the root mechanism instead of layering a caller-specific band-aid; if the deeper fix is out of scope, flag it explicitly as a follow-up.

For any business-table access change, read [database security](database-security.md) and require isolated PostgreSQL acceptance. API-only work using existing schema needs no SQL apply or migration-slot claim. If schema, grants or RLS change, follow [migrations](../database-migrations.md#author-and-apply): claim SQL ownership, check pending DEV candidates, run required pre-apply CI/review for risky SQL, preview with `pnpm db:plan:dev` and apply interactively with `pnpm db:apply:dev` (`APPLY DEV`).

## 3. Verify the boundary that changed

Use the pinned toolchain and frozen installs. Pick the exact required checks from the [verification path table](testing-debugging.md#choose-your-verification-path) and run [focused local checks](testing-debugging.md#focused-checks) during editing and before handoff (`pnpm checks:changed`, relevant lint/typecheck, `pnpm lint:standards`, plus `pnpm test:database` or `pnpm qa:journeys` when those boundaries changed). Full app/repository suites (`check:web`, `check:api`, `check`) stay in CI; broaden locally only for an explicit request or a documented diagnostic reason. Docs-only changes need link, anchor, command and consistency checks rather than a full app build.

Follow [completion and validation handling](agent-execution.md#observe-completion-instead-of-sleeping): wait for actual completion and inspect exit status. Starting a check is not a pass. A mocked HTTP test is not real database proof; a skipped PostgreSQL test is not a pass.

**Recovery checkpoint:** After any failed, timed-out or interrupted write or migration, inspect live state (git refs, DB history/catalog, owned fixtures) before retrying. Never blindly replay a mutation or migration.

When blocked, stop only the dependent action and continue independent authorized work. Before asking for help, inspect local configuration and the owning guide without printing secrets, then report the failed prerequisite, observed evidence, safe recovery attempted and smallest owner action needed.

## 4. Self-review, docs impact and merge readiness

### Docs impact trigger map

Before pushing or opening an MR, check whether your changed paths touch any documented behavior and update the owning doc in the **same MR** (also surfaced as a `REVIEW` item by `node scripts/dev/checks-changed.mjs --plan`):

| Changed paths | Owning docs to check and update |
|---|---|
| `.circleci/config.yml`, `.gitlab-ci.yml`, `scripts/ci/*` | [docs/ci-cd.md](../ci-cd.md), [git-ci-shipping.md](git-ci-shipping.md), [docs/production/main-release-gate.md](../production/main-release-gate.md) |
| `supabase/migrations/*`, `scripts/db/*` | [docs/database-migrations.md](../database-migrations.md), [docs/production/database-release.md](../production/database-release.md), and `reviewedSelectColumns` in `scripts/db/runtime-contract.mjs` |
| `package.json` scripts or `scripts/dev/*` | Root [AGENTS.md](../../AGENTS.md) (`## Commands`), [testing-debugging.md](testing-debugging.md) |
| `apps/api/src/modules/*` (routes, DTOs, auth, contracts) | Matching OpenAPI / domain contract in `docs/*-api*.yaml` or `docs/*.md`, plus [CONTEXT.md](../../CONTEXT.md) when domain scope changes |
| `apps/web/src/app/*` or UI patterns | [apps/web/AGENTS.md](../../apps/web/AGENTS.md), [docs/UI-UX.md](../UI-UX.md), or affected journey doc |
| `apps/*/vercel.json`, `docs/environments.json`, production scripts | [docs/production/rollout.md](../production/rollout.md), [docs/production/vercel-controls.md](../production/vercel-controls.md) |

Run a **fail-closed pre-MR self-check** on your exact diff before pushing or requesting review:

- [ ] No hardcoded secrets, tokens, credentials or env dumps in diff or logs.
- [ ] Every changed endpoint/action authorizes first, verifies live tenant/site/role entitlement and uses explicit input/write/output allowlists.
- [ ] No debug logs, unreasoned `any`, explanatory code comments or unrelated edits.
- [ ] Affected owning docs are updated in this same MR (or explicitly verified `None` with reason in the MR `## Docs impact` section).
- [ ] Every acceptance criterion has concrete observed evidence (or a named blocker) in the MR `## Outcome` table.

Open or update the MR using [.gitlab/merge_request_templates/Default.md](../../.gitlab/merge_request_templates/Default.md). Every issue MR must include `Refs #<iid>` (or full cross-project URL), and the agent must add the MR URL to the issue. Use `Closes #<iid>` only when merge satisfies the full completion boundary (never assume automatic closure into `develop`). Use [Git/CI shipping](git-ci-shipping.md) as the canonical merge gate:

- Complete applicable CircleCI workflow and canonical job set succeed for the exact final source SHA (`pnpm ci:status` / `pnpm ci:evidence`). A gate-only or Vercel-only green is insufficient.
- Exact-SHA [review evidence](git-ci-shipping.md#record-review-or-an-owner-exception) is recorded. Any later push invalidates prior CI and review evidence.
- Applicable migration ownership, checksums, receipt, compatibility and DEV-ahead evidence is complete; unresolved blockers keep the MR draft.
- Merge conflicts and blocking discussions are resolved.

Ready for review, merge-ready and authorization to merge are separate. Do not merge or release without task authorization. When the owner explicitly authorizes autonomous `develop` merging in the conversation, the agent may merge into `develop` after exact-head CircleCI validation and the pre-MR self-review pass without waiting for an external independent review, recording that authorization and exact SHA in the MR evidence (see [owner-authorized autonomous `develop` merges](git-ci-shipping.md#owner-authorized-autonomous-develop-merges); never applies to `main`).

## 5. Handoff without losing state

Keep multi-session and final handoff state inside the existing GitLab issue or MR — never create a parallel status ledger in the repository, and never mark an acceptance criterion passed without observed evidence. Omit tokens, credentials and private fixture data.

Use this concise handoff structure (and always verify live git/MR/CI state before trusting prior notes):

```text
Branch / MR: <branch> (!<mr-iid>) targeting develop
Exact HEAD SHA: <sha> (clean / dirty details)
Status: <code complete | CI green | reviewed | merged | hosted acceptance pending>
Acceptance table: AC1 -> <evidence>, AC2 -> <evidence or blocker>
Checks run: <exact commands + pass/fail/duration>; omitted: <full suites left to CI>
Owned state: <active processes or synthetic fixtures, or None>
Next concrete action: <single unambiguous next step>
```
