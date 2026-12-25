---
name: workflow
description: Run the end-to-end Gymtrack agent workflow from task intake through 2-pass self-review, tiered real proof, quota-safe T3 cross-model review, live reality check, and self-improvement mini-retro. Use as the default operating playbook for any feature, bug, refactor, or optimization task.
---

# Gymtrack workflow agent

Follow this playbook from task start to handoff so every agent works predictably, speaks clearly, verifies against real behavior, protects quota and database health, and improves the repo without bloating rules.

## 1. How to communicate (mobile-first)

- **Lead every progress update, checkpoint, and handoff with a 3–5 line summary block:**
  - **Status:** what is done, branch, and exact `HEAD` SHA or MR link.
  - **Proof:** exact commands, non-zero test counts, and screenshots run (or explicitly state what was not run and why).
  - **Next:** the single decision or action needed.
- Put supporting details in compact tables below the top block.
- For quick questions, direct operational answers, or mobile replies, keep the entire response to **5 lines or fewer** in plain English—no jargon walls.
- Report gaps honestly. Never claim "verified" or "all good" from reading code alone or from a zero-test command.

## 2. Official docs-first and teammate fallback

Never guess framework or platform behavior from memory when changing Next.js, React, NestJS, Drizzle, PostgreSQL, Supabase, Vercel, Playwright, Vitest, Sentry, or Grafana code, or when investigating a non-obvious bug or performance problem.

Follow this exact lookup order:

1. **Installed versions and local docs first:** Check `package.json`, installed `.d.ts` types, and bundled package docs (including `apps/web/node_modules/next/dist/docs/` for our exact Next.js version).
2. **Connected vendor MCP doc search:** Use `supabase` (`search_docs`), `sentry` (`search_docs`), and `grafana` (`search_docs`) when available.
3. **Official domain-filtered web search:** Query primary vendor docs with our exact installed major version and symptom (restricting to `nextjs.org/docs`, `react.dev`, `docs.nestjs.com`, `supabase.com/docs`, `vercel.com/docs`, `postgresql.org/docs/17`, `orm.drizzle.team/docs`, `playwright.dev`, `vitest.dev`, or `oxc.rs`, plus official `llms.txt` or migration guides). Cite the official doc URL or section before changing framework/platform behavior. Never rely on outdated third-party blogs.
4. **Optional live library docs:** If Context7 MCP is installed on the machine, use it for version-pinned library docs.

**Teammate-friendly graceful fallback:** If an optional MCP, CLI (`gh`, `gcx`, `supabase`), web search tool, `.env` file, or local prerequisite (PostgreSQL 17, Playwright) is missing on the machine:
- Never stall the task and never fake a passing check.
- Automatically drop to the next working layer and still deliver what you found.
- Mark any unrun required check explicitly (`Not run locally — missing <prereq>`) and include a 1-line heads-up:
  > *"Heads up: `<tool/env>` is not configured on this machine, so I used `<fallback>` instead. Optional setup: `<command or doc link>`."*

## 3. Team environments (DEV and PROD)

Before shared DEV work, run `pnpm env:check` in the authorized checkout. Do not copy files from another clone or treat a Git hook hint as an access check. Follow [Env variables](../../../AGENTS.md#env-variables): use Infisical for DEV when this machine has it, otherwise the local env files already here. Use both **as data**—never source, print, log, paste into chat/GitHub, or commit secret values:

- **DEV (`pnpm env:run NAME <command>`):** Autonomous for inspecting real DEV data, operating and verifying the DEV app, checking Grafana/Sentry/Supabase health, and applying task-required migrations via [safe-migration](../safe-migration/SKILL.md).
- **PROD (`.env.prod`):** Autonomous for read-only real-data inspection, health checks, and telemetry diagnostics (`read_only: true` for SQL). Any state-changing PROD write, migration, rollout, or provider mutation requires explicit owner authorization naming the target or SHA, and then runs end-to-end using `.env.prod` as data.
- **No Infisical:** Normal. Stay on the local env files, without an error or a request to migrate.
- **Neither Infisical nor env files:** Fall back cleanly to local disposable DB/tests and post the 1-line teammate heads-up.

## 4. The 7-stage operating loop

### Stage 1: Intake, docs check, and 3-number budget
- Inspect `git status`, current branch, target branch (`develop`), issue acceptance criteria, callers, schema, and existing tests.
- Run the **Official docs-first** lookup if touching framework/platform APIs, caching, routing, auth/SSR, pooling, RLS, Realtime, or Vercel config.
- Pick one lane:
  - **`Simple`:** tiny docs, copy, or isolated config tweak.
  - **`Standard`:** normal feature, bug fix, API/web vertical slice, or SQL migration.
  - **`Delusional Perf`:** latency, DB load, bundle, or CI breakthrough—freeze a real baseline on representative data before editing.
- State the user-visible outcome, exact files in scope, and the **3-number call/query budget** (new HTTP/API calls, new DB transactions/SQL statements, and the 10k/100k index, seek-cursor, or projection path).

### Stage 2: Build solo (one vertical slice)
- Implement one complete vertical slice (Red → Green → Refactor) using [implement](../implement/SKILL.md), [fix-bug](../fix-bug/SKILL.md), or [safe-migration](../safe-migration/SKILL.md).
- Work **solo by default**. Never silently spawn subagents or parallel workers without asking first (protects rate limits and quota).

### Stage 3: Two-pass self-review (two distinct checklists)
Before asking for external review or CI, run **two separate passes** over the full diff (`<base>...HEAD`) and fix every finding before proceeding:

1. **Pass 1 — Correctness, boundaries, and clarity:**
   - Check every changed line against every issue acceptance criterion.
   - Verify tenant/site/role isolation (Owner, Manager, Custom role + `RBAC_CUSTOM_ROLE_ACTIONS`, Platform Admin, revoked/suspended states), invalid inputs, failure/recovery paths, and edge cases.
   - Review user-facing copy and updated docs for clear, concise, accurate English and proper placement in owning files.
   - Fix all findings before starting Pass 2.
2. **Pass 2 — Performance, standards, and proof hygiene:**
   - Run one [smart verification](../../../docs/agents/testing.md#changed-test-runner-and-focused-checks) pass covering affected tests and static checks (plus `pnpm knip` when refactoring/deleting exports).
   - Verify the 3-number DB/API budget, hot-path SQL/RLS rules, and [docs impact trigger map](../../../docs/agents/workflow.md#docs-impact-trigger-map).
   - Confirm zero stale tests, zero explanatory code comments, and zero read-only verification claims.
   - Fix all findings and re-check on the exact final commit.

**Automated findings:** For substantial PRs, [attempt CodeRabbit before pushing](../../../docs/agents/testing.md#coderabbit-review) and record the outcome. Give each CodeQL, Sonar or CodeRabbit finding a [recorded disposition](../../../REVIEW.md#automated-findings). These tools are advisory and replace neither pass, nor the review in Stage 5.

### Stage 4: Tiered real proof (no blind heavy runs, no guessing)
Never run full local CI (`pnpm check`, `pnpm check:api`, `pnpm check:web`) or the full 4-shard Playwright suite locally just because implementation finished. Run only what matches the risk tier, and run at most one heavy command (Postgres or Playwright, wrapped in `/home/ubuntu/.local/bin/heavy` on the shared Linux VM) at a time:

| Change tier | Minimum local proof before checkpoint |
|---|---|
| **`Simple` (docs/copy/config)** | Applicable smart checks, Markdown link/anchor check, and `git diff --check` (attach 1 screenshot if visible UI copy changed) → recommend going straight to CI. |
| **Logic / API / Web unit** | `pnpm verify:smart --final` (cite exact non-zero test count). |
| **SQL / RLS / Auth / Migrations** | Targeted unit tests + isolated PostgreSQL 17 (`pnpm test:database`, plus paired `pnpm perf:database` on hot-path SQL after a 500-row smoke check). |
| **UI / Visual / User journey** | Targeted unit/lint checks + **1 focused journey** (`pnpm qa:journeys --ephemeral-ports ...`) or local dev preview with **1–2 real screenshots** of the changed screen (desktop/mobile) attached as visual proof. |

See [verify](../verify/SKILL.md) for command details and the [boundary evidence checklist](../verify/SKILL.md#boundary-evidence-checklist).

### Stage 5: Quota-safe cross-model review checkpoint (T3-native)
Pause after Stage 4 and send a 3–5 line mobile-first update:

- For **`Simple`** changes: recommend skipping external review and ask whether to open/mark the MR Ready and run CI.
- For **`Standard`** or **`Delusional Perf`** changes:
  1. Check T3's live model catalog (`orchestrator_capabilities`) and **auto-suggest 1 concrete model from a different model family** than the implementer (never hardcode model names in repository docs).
  2. Ask in one line before spending reviewer quota:
     > *"Implementation + 2-pass self-review + local proof done (`<sha>`). Launch review thread `Review !<mr> — <short topic>` with **`<Suggested Model>`**? Reply `yes`, name another model, or `skip` to go straight to Ready MR / CI."*
  3. **Once approved on T3 Code:** launch a short-titled review thread (passing repo, branch, base SHA, exact head SHA, linked issue, and complete diff/patch if unpushed), wait for completion, read the verdict back via `t3_thread_read`, fix confirmed defects, and report back—**zero manual copy-paste by the user**.

### Stage 6: Ship and live reality check (authorized only)
Stop before CI or merge unless explicitly authorized. When authorized, follow [ship](../ship/SKILL.md):
- Record the PR head, merge commit, GitHub Actions run URL, `validation-gate` for `develop` or `release-gate` for `main` result and review before merge.
- Apply required DEV SQL migrations via [safe-migration](../safe-migration/SKILL.md) before DEV deployment.
- **Live reality check:** After DEV deploys, verify actual live behavior (health endpoints, affected user screen, Sentry/Grafana telemetry when available). Green CI is not victory if live DEV regresses.
- Merge to `develop` only with explicit authorization (recording owner exception when applicable) and close issues only when their full completion boundary is met.

### Stage 7: Self-recognition and self-improvement (mini-retro)
At the end of every non-trivial task:
1. Fill in the **5-line `## Mini-retro`** block in the MR description and append 1 compact entry to [docs/agents/retro-log.md](../../../docs/agents/retro-log.md) (strictly capped at the **20 newest entries**—prune the oldest row when adding #21).
2. Separate observed facts from root-cause reflection; never invent metrics or counts.
3. **Anti-bloat rule:**
   - **No friction or a single one-off issue:** log it honestly with `Guardrail proposal: None — one-off`. Change no shared rule.
   - **Recurring friction (2+ entries in `retro-log.md` sharing the same root cause) OR a high-impact security, database, or CI failure:** propose **one smallest permanent, reversible guardrail** (prefer an automated diff guard or focused test over prose; otherwise a 1-line doc or skill rule) and **wait for explicit user approval** before editing shared rules.

## Done when

- All 7 stages (through the user's authorized stopping point) are complete with zero skipped mandatory checks disguised as passes.
- The final reply leads with the 3–5 line mobile-first block (`Status / Proof / Next`) and links exact files, commit SHA, MR/issue URLs, and screenshots where applicable.
- Non-trivial tasks record a factual 5-line mini-retro in the MR and `docs/agents/retro-log.md` (with any rule proposal held for owner approval).
