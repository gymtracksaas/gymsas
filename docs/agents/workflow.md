# Agent workflow, execution and GitHub tasks

This guide defines how Gymtrack agents execute work, communicate, verify changes, delegate reviews, and capture recurring lessons. Use the [workflow skill](../../.agents/skills/workflow/SKILL.md) as the default step-by-step playbook.

## 1. Establish the sprint slice

1. Read root/app `AGENTS.md`, [CODE-STANDARDS.md](../../CODE-STANDARDS.md), [CONTEXT.md](../../CONTEXT.md), and the approved GitHub issue, acceptance criteria, and blockers. Inspect `git status`, current branch, target branch, and affected code, tests, and contracts. Use `pnpm run doctor` for offline checks.
2. Check the [repository and DEV setup](../../AGENTS.md#start-here) before relying on local tracking refs. For shared DEV, follow [Env variables](../../AGENTS.md#env-variables). Resume an existing authorized branch without discarding unrelated edits; start new application work from updated `develop`. Hosted config changes belong in `trackgym101/-gymsas-config` (`main`).
3. **Check official docs before guessing:** Whenever changing Next.js, React, NestJS, Drizzle, PostgreSQL, Supabase, Vercel, Playwright, Vitest, Sentry, or Grafana behavior—or investigating a non-obvious bug or performance issue—verify in order: (1) exact `package.json` versions, installed `.d.ts` types, and local bundled docs (`apps/web/node_modules/next/dist/docs/`), (2) connected vendor MCP `search_docs` (`supabase`, `sentry`, `grafana`), (3) domain-filtered official vendor web docs (`nextjs.org/docs`, `react.dev`, `docs.nestjs.com`, `supabase.com/docs`, `vercel.com/docs`, `postgresql.org/docs/17`, `orm.drizzle.team/docs`), or (4) Context7 MCP if installed. If an optional local tool, MCP, CLI, or `.env` file is missing on a teammate's machine, fall back automatically to the next working layer, still deliver what you found, and include a 1-line setup heads-up.
4. Pick a lane (`Simple`, `Standard`, or `Delusional Perf`—freeze a real baseline on representative data before optimizing) and state the user-visible outcome, affected boundaries, **3-number call/query budget** (new HTTP/API calls, new DB transactions/SQL statements, and 10k/100k index, seek-cursor, or projection path), and smallest useful verification before editing. Keep CI, runner, delivery, and unrelated cleanup out of feature scope unless they directly block the outcome.
5. Apply [standing authorization](../../AGENTS.md#standing-authorization): complete authorized work without repeated confirmation; stop only for a missing product decision or missing authority.

## 2. Implement one vertical slice

Build one observable slice at a time (Red → Green → Refactor): trace the journey across UI, API, verified identity, database, and config as applicable. Extend the nearest existing helper, validator, mapper, or transaction helper rather than creating a parallel path.

Before calling a feature complete, walk every applicable surface:

| Surface | Check |
| --- | --- |
| Entry points & callers | List, detail, create, edit routes and every existing caller |
| Identity & lifecycle | Owner, Manager, Custom-role (both stored grant and `RBAC_CUSTOM_ROLE_ACTIONS` activation), Platform Admin; assigned/unassigned sites, revocation, suspension |
| State transitions | Entry, permitted reversal/recovery, refresh/persistence, failure without false success |
| Contract & data | Web validator/transport, API input/output allowlists, SQL/RLS, and config agree |
| UI & accessibility *(if UI changed)* | Real-browser desktop/mobile layout, keyboard/focus order, and loading/empty/error/denied states |

### Two-pass self-review

Run **two distinct review passes** over the full diff (`<base>...HEAD`) and fix findings before asking for external review or CI:

1. **Pass 1 — Correctness, boundaries, and clarity:** Check every changed line against every acceptance criterion, tenant/site/role isolation, failure/recovery paths, edge cases, and clear, concise English in user-facing copy and updated docs. Fix all findings before Pass 2.
2. **Pass 2 — Performance, standards, and proof hygiene:** Run the 4-lens check (Reuse, Quality, Efficiency, Altitude) plus one [smart verification](testing.md#changed-test-runner-and-focused-checks) pass covering affected tests and static checks (`pnpm knip` when deleting/refactoring). Eliminate N+1 queries, request waterfalls (start independent reads together and defer `await`), unbounded lists, idle polling (`setInterval`), and silent catches. In SQL, wrap `current_setting(...)` in `(SELECT ...)`, reference each RLS table once, prefer uncorrelated `IN` over correlated `EXISTS` on high-row tables, omit `RETURNING` on RLS inserts when values are known, keep `organization_mutex` before `FOR UPDATE`, use `to_jsonb(...)` for raw-SQL arrays under `fetch_types: false`, map `57014` timeouts to `503`, and preserve `dashboard_cash_*` projections and Caisse seek pagination. In web code, skip `getContext()` when the primary read returns `result.organization`, never use `"use cache"` or `revalidatePath("/", "layout")`, and keep `prefetch={false}` on dynamic list rows and primary navigation. Fix all findings and re-check on the final commit.

### Tiered local proof

- Never run full local CI (`pnpm check`) or full 4-shard Playwright locally just because implementation finished.
- **`Simple` (docs/copy/config):** applicable smart checks + Markdown link/anchor check (attach 1 screenshot if visible UI copy changed) → recommend going straight to CI.
- **Logic / API / Web unit:** `pnpm verify:smart --final` with exact non-zero test counts.
- **SQL / RLS / Auth / Business-table access:** read [database security](architecture.md#database-and-authorization-boundary) and require isolated PostgreSQL 17 acceptance (`pnpm test:database`). For schema, grant, or RLS changes, follow [database-migrations.md](../database-migrations.md#author-and-apply).
- **UI / Visual changes:** run 1 focused journey (`pnpm qa:journeys --ephemeral-ports ...`) or local dev preview and attach **1–2 real screenshots** of the changed screen (desktop/mobile). Never claim "verified" from reading code alone.

## 3. Execution, delegation and shell rules

### Subagents are opt-in

Work alone by default—never silently spawn subagents or burn quota. Before launching any subagent or independent cross-model review thread, check T3's live model catalog (`orchestrator_capabilities`), **auto-suggest one concrete model from a different model family** than the implementer (never hardcode model names in git), and wait for the user's confirmation unless the user already specified it.

When the user approves a cross-model review on T3 Code, launch a short-titled review thread (for example `Review !<mr> — <short topic>`) with exact repo, branch, base SHA, head SHA, linked issue, and complete diff/patch if unpushed, then read the verdict back via `t3_thread_read` and fix confirmed defects—avoiding manual copy-paste by the user. Assign one writer per file; the parent owns integration and final verification.

### Heavy commands and OS/shell rules

- Run one CPU/memory-heavy command at a time per constrained machine (installs, builds, isolated PostgreSQL, Playwright) using the host's shared slot according to host guidance. Inspect the plan and coordinate the outer command once when it includes heavy jobs. Cheap reads, edits, and small tests can run alongside.
- Use `pnpm install --frozen-lockfile` only when dependencies are absent or changed; never mutate another worktree's `node_modules` or share `node_modules` across Windows and Linux.
- WSL is not a supported execution route. On Windows PowerShell, capture `$LASTEXITCODE` immediately; do not use `&&` in Windows PowerShell 5.1.
- Observe actual process completion and exit status rather than sleeping; wait for readiness on dev servers and stop only processes you started.
- After any failed, timed-out, or interrupted write/migration, inspect live state before retrying.

## 4. Self-review, docs impact and merge readiness

### Docs impact trigger map

Update affected owning docs in the **same MR** (also surfaced by `node scripts/dev/checks-changed.mjs --plan`):

| Changed paths | Owning docs to check and update |
| --- | --- |
| `.agents/skills/*` | [AGENTS.md](../../AGENTS.md), [docs/agents/workflow.md](workflow.md) |
| `.github/workflows/*`, `.github/actions/*`, `scripts/ci/*` | [docs/ci-cd.md](../ci-cd.md), [docs/production/main-release-gate.md](../production/main-release-gate.md) |
| `supabase/migrations/*`, `scripts/db/*` | [docs/database-migrations.md](../database-migrations.md), [docs/production/database-release.md](../production/database-release.md), `reviewedSelectColumns` in `scripts/db/runtime-contract.mjs` |
| `package.json` scripts or `scripts/dev/*` | [AGENTS.md](../../AGENTS.md) (`## Commands`), [docs/agents/testing.md](testing.md) |
| `scripts/dev/infisical.mjs`, `.githooks/*`, `apps/*/.env.example` | [README.md](../../README.md#develop-locally), [AGENTS.md](../../AGENTS.md#env-variables) |
| `apps/api/src/**` (routes, DTOs, auth, contracts) | Matching OpenAPI in `docs/*-api*.yaml`, [docs/api-notes.md](../api-notes.md), [CONTEXT.md](../../CONTEXT.md) |
| `apps/web/src/app/**` or UI patterns | [apps/web/AGENTS.md](../../apps/web/AGENTS.md), [docs/UI-UX.md](../UI-UX.md) |
| `apps/*/vercel.json`, `docs/environments.json`, prod scripts | [docs/production/rollout.md](../production/rollout.md), [docs/production/vercel-controls.md](../production/vercel-controls.md) |

### Fail-closed pre-MR self-check

- [ ] No secrets, tokens, credentials, or env dumps in diff or logs.
- [ ] Every changed endpoint/action authorizes first, verifies live tenant/site/role entitlement, and uses explicit allowlists.
- [ ] No debug logs, unreasoned `any`, explanatory code comments, or unrelated edits.
- [ ] Affected owning docs updated in this MR (or verified `None` with reason in `## Docs impact`).
- [ ] Hot-path SQL/RLS and screen-request budgets checked (no raw `current_setting(...)`, repeated RLS-table refs, correlated `EXISTS` on high-row tables, `.prepare()` / `max > 4`, `57014` → `500`, lock-order inversions, async waterfalls, N+1 loops, `setInterval` polling, `"use cache"`, `revalidatePath("/", "layout")`, deep `OFFSET`, or redundant `getContext()` calls).
- [ ] Every automated finding on the final SHA has a [recorded disposition](../../REVIEW.md#automated-findings), or the tool that gave no result is named.
- [ ] Both self-review passes completed on the final SHA; every acceptance criterion has real observed proof (commands + non-zero counts, plus 1–2 screenshots for UI changes) or a named blocker in `## Outcome`.

Verify the current GitHub pull request `validation-gate` for `develop` or `release-gate` for `main`, then check the separate post-merge push run.

## 5. GitHub issues, branches and handoff

- **Templates:** [Engineering task](../../.github/ISSUE_TEMPLATE/03-task.yml), [Bug report](../../.github/ISSUE_TEMPLATE/01-bug.yml), [Feature request](../../.github/ISSUE_TEMPLATE/02-feature.yml), and [PR default](../../.github/pull_request_template.md).
- **Branches & linkage:** `<type>/<iid>-<description_with_underscores>` using the real GitHub `iid` (never invent one). Include `Refs #<iid>` in every issue MR and add the MR URL to the issue. Use `Closes #<iid>` only when merge satisfies the full completion boundary (never rely on auto-closure into `develop`). Split large initiatives into bounded, independently verifiable MRs.
- **Shared DEV migration slot:** Coordinate the single applied-but-unmerged DEV migration slot in the GitHub issue/MR before applying SQL per [database-migrations.md](../database-migrations.md#shared-dev-coordination).
- **Handoff:** Keep handoff state inside the GitHub issue/MR (never a parallel repo ledger) with branch/MR, exact `HEAD` SHA, status, acceptance table, exact checks run/omitted, owned processes/fixtures, and next concrete action.

### Communication and mobile-first updates

- Lead every checkpoint and handoff message with a 3–5 line summary (**Status / Proof / Next**), put details in compact tables below, and cap quick Q&As at 5 lines in plain English.

### Self-recognition and self-improvement (mini-retro)

- On every non-trivial task, fill the 5-line `## Mini-retro` in the MR and append 1 compact entry to [retro-log.md](retro-log.md) (strictly capped at the 20 newest entries; prune oldest when adding #21). Log one-off friction with no rule change; propose one smallest permanent guardrail (automated guard/test first, or a 1-line doc rule) for owner approval only when a root cause recurs (`2+` entries) or causes a high-impact security, database, or CI defect.
