# Agent workflow, execution and GitLab tasks

## 1. Establish the sprint slice

1. Read root/app `AGENTS.md`, [CODE-STANDARDS.md](../../CODE-STANDARDS.md),
   [CONTEXT.md](../../CONTEXT.md), and the approved GitLab issue, acceptance
   criteria, and blockers. Inspect `git status`, current branch, target branch,
   and affected code/tests/contracts. Use `pnpm run doctor` for offline checks.
2. Resume an existing authorized branch without discarding unrelated edits;
   start new application work from updated `develop`. Config changes belong in
   `trackgym101/-gymsas-config` (`main`).
3. State the user-visible outcome, affected boundaries, **3-number call/query budget** (new HTTP/API calls, new DB transactions/SQL statements, and 10k/100k index/cursor/projection path), and smallest useful verification before editing. Keep CI, runner, delivery, and unrelated cleanup out of feature scope unless they directly block the outcome.
4. Apply [standing authorization](../../AGENTS.md#standing-authorization):
   complete authorized work without repeated confirmation; stop only for a
   missing product decision or missing authority.

## 2. Implement one vertical slice

Build one observable slice at a time (Red → Green → Refactor): trace the
journey across UI, API, verified identity, database, and config as applicable.
Extend the nearest existing helper, validator, mapper, or transaction helper
rather than creating a parallel path.

Before calling a feature complete, walk every applicable surface:

| Surface | Check |
| --- | --- |
| Entry points & callers | List, detail, create, edit routes and every existing caller |
| Identity & lifecycle | Owner, Manager, Custom-role (both stored grant and `RBAC_CUSTOM_ROLE_ACTIONS` activation), Platform Admin; assigned/unassigned sites, revocation, suspension |
| State transitions | Entry, permitted reversal/recovery, refresh/persistence, failure without false success |
| Contract & data | Web validator/transport, API input/output allowlists, SQL/RLS, and config agree |
| UI & accessibility *(if UI changed)* | Real-browser desktop/mobile layout, keyboard/focus order, and loading/empty/error/denied states |

Run a quick **solo 4-lens pass** over your diff before verification:
1. **Reuse:** replace duplicated logic with the nearest helper.
2. **Quality:** remove redundant state, deep nesting, dead code (check `git blame` before deleting guards).
3. **Efficiency:** eliminate N+1 queries, request waterfalls (start independent reads together and defer `await`), unbounded lists, idle polling (`setInterval`), and silent catches. In SQL, wrap `current_setting(...)` in `(SELECT ...)`, reference each RLS table once, prefer uncorrelated `IN` over correlated `EXISTS` on high-row tables, omit `RETURNING` on RLS inserts when values are known, keep `organization_mutex` before `FOR UPDATE`, use `to_jsonb(...)` for raw-SQL arrays under `fetch_types: false`, map `57014` timeouts to `503`, and preserve `dashboard_cash_*` projections and Caisse seek pagination. In web code, skip `getContext()` when the primary read returns `result.organization`, never use `"use cache"` or `revalidatePath("/", "layout")`, and keep `prefetch={false}` on dynamic list rows and primary navigation.
4. **Altitude:** fix the root mechanism rather than adding a caller-specific band-aid.

For business-table access changes, read [database security](architecture.md#database-and-authorization-boundary)
and require isolated PostgreSQL acceptance (`pnpm test:database`). For schema,
grant, or RLS changes, follow [database-migrations.md](../database-migrations.md#author-and-apply).

## 3. Execution, delegation and shell rules

### Subagents are opt-in

Work alone unless the human request or task prompt explicitly asks for
subagents or delegation. Before starting any requested subagent, ask which
model to use and wait for the answer unless the user already specified it —
never silently inherit, choose, or substitute another model. Assign one writer
per file; the parent owns integration and final verification.

### Heavy commands and OS/shell rules

- Run one CPU/memory-heavy command at a time per constrained machine (installs,
  builds, isolated PostgreSQL, full suites) using the host's shared slot if
  available. Cheap reads, edits, and small tests can run alongside.
- Use `pnpm install --frozen-lockfile` only when dependencies are absent or
  changed; never mutate another worktree's `node_modules` or share
  `node_modules` across Windows and Linux.
- WSL is not a supported execution route. On Windows PowerShell, capture
  `$LASTEXITCODE` immediately; do not use `&&` in Windows PowerShell 5.1.
- Observe actual process completion and exit status rather than sleeping; wait
  for readiness on dev servers and stop only processes you started.
- After any failed, timed-out, or interrupted write/migration, inspect live
  state before retrying.

## 4. Self-review, docs impact and merge readiness

### Docs impact trigger map

Update affected owning docs in the **same MR** (also surfaced by
`node scripts/dev/checks-changed.mjs --plan`):

| Changed paths | Owning docs to check and update |
| --- | --- |
| `.circleci/config.yml`, `.gitlab-ci.yml`, `scripts/ci/*` | [docs/ci-cd.md](../ci-cd.md), [docs/production/main-release-gate.md](../production/main-release-gate.md) |
| `supabase/migrations/*`, `scripts/db/*` | [docs/database-migrations.md](../database-migrations.md), [docs/production/database-release.md](../production/database-release.md), `reviewedSelectColumns` in `scripts/db/runtime-contract.mjs` |
| `package.json` scripts or `scripts/dev/*` | [AGENTS.md](../../AGENTS.md) (`## Commands`), [docs/agents/testing.md](testing.md) |
| `apps/api/src/**` (routes, DTOs, auth, contracts) | Matching OpenAPI in `docs/*-api*.yaml`, [docs/api-notes.md](../api-notes.md), [CONTEXT.md](../../CONTEXT.md) |
| `apps/web/src/app/**` or UI patterns | [apps/web/AGENTS.md](../../apps/web/AGENTS.md), [docs/UI-UX.md](../UI-UX.md) |
| `apps/*/vercel.json`, `docs/environments.json`, prod scripts | [docs/production/rollout.md](../production/rollout.md), [docs/production/vercel-controls.md](../production/vercel-controls.md) |

### Fail-closed pre-MR self-check

- [ ] No secrets, tokens, credentials, or env dumps in diff or logs.
- [ ] Every changed endpoint/action authorizes first, verifies live tenant/site/role entitlement, and uses explicit allowlists.
- [ ] No debug logs, unreasoned `any`, explanatory code comments, or unrelated edits.
- [ ] Affected owning docs updated in this MR (or verified `None` with reason in `## Docs impact`).
- [ ] Hot-path SQL/RLS and screen-request budgets checked (no raw `current_setting(...)`, repeated RLS-table refs, correlated `EXISTS` on high-row tables, `.prepare()` / `max > 4`, `57014` → `500`, lock-order inversions, async waterfalls, N+1 loops, `setInterval` polling, `"use cache"`, `revalidatePath("/", "layout")`, deep `OFFSET`, or redundant `getContext()` calls).
- [ ] Every acceptance criterion has observed evidence (or a named blocker) in `## Outcome`.

Run exact-head GitHub Actions validation (`pnpm ci:run --mr <iid> --watch`,
after local `pnpm checks:changed` passes and the MR is ready). With
fast-forward-only (`ff`) merges into `develop`, skip redundant post-merge
`develop` CI for FF-merged feature MRs (keep full unskipped `pnpm ci:run --watch`
on `develop` for `develop` → `main` release candidates and any non-FF commit),
and follow review rules in
[docs/ci-cd.md](../ci-cd.md#record-review-or-an-owner-exception).

## 5. GitLab issues, branches and handoff

- **Templates:** [Agent Task](../../.gitlab/issue_templates/Agent%20Task.md),
  [Bug](../../.gitlab/issue_templates/Bug.md), and
  [MR Default](../../.gitlab/merge_request_templates/Default.md).
- **Branches & linkage:** `<type>/<iid>-<description_with_underscores>` using
  the real GitLab `iid` (never invent one). Include `Refs #<iid>` in every
  issue MR and add the MR URL to the issue. Use `Closes #<iid>` only when merge
  satisfies the full completion boundary (never rely on auto-closure into
  `develop`). Split large initiatives into bounded, independently verifiable MRs.
- **Shared DEV migration slot:** Coordinate the single applied-but-unmerged DEV
  migration slot in the GitLab issue/MR before applying SQL per
  [database-migrations.md](../database-migrations.md#shared-dev-coordination).
- **Handoff:** Keep handoff state inside the GitLab issue/MR (never a parallel
  repo ledger) with branch/MR, exact `HEAD` SHA, status, acceptance table,
  exact checks run/omitted, owned processes/fixtures, and next concrete action.
