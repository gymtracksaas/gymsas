---
name: workflow
description: Run a Gymtrack task from intake to handoff - scope, build, self-review, proof, checkpoint and authorized shipping. Use as the default playbook for any feature, bug, refactor or optimization task.
---

# Gymtrack task workflow

This skill owns the task loop. The other skills own their step, [workflow rules](../../../docs/agents/workflow.md) owns self-review, delegation, shells, docs impact and issue rules, and [standing authorization](../../../AGENTS.md#standing-authorization) owns what you may do. Follow the links instead of copying their rules.

## 1. Communicate briefly

- Lead each checkpoint and handoff with 3 to 5 plain lines: **Status** (what is done, branch, exact SHA or PR), **Proof** (what ran, with test counts, and what did not run) and **Next** (what you do next, or what only the owner can do). Put longer details below.
- Answer quick questions in 5 lines or fewer.
- **Disclose decisions.** Name each choice you made that the issue did not settle and that changes behavior, scope, data, security or cost: what you chose, why, and how to undo it. For work into `develop`, [decide instead of asking](../../../docs/agents/workflow.md#work-without-asking). Leave out routine coding choices.
- Never claim "verified" from reading code alone or from a command that ran zero tests.

## 2. Official docs-first and teammate fallback

Do not guess framework or platform behavior. Look it up when you change it, or when a bug or performance problem is not obvious:

1. **Installed version:** `package.json`, installed `.d.ts` types and bundled docs, such as `apps/web/node_modules/next/dist/docs/`.
2. **Connected vendor documentation search:** the Supabase, Sentry and Grafana `search_docs` tools.
3. **Official vendor site** for the installed major version. Cite the page. Do not rely on third-party blogs.

**When a tool, key or local prerequisite is missing:** use the next working source, continue independent work and say so in one line with the setup link. Report a required check as `Not run locally — missing <prerequisite>`. Never fake a pass or substitute PROD. See [Env variables](../../../AGENTS.md#env-variables).

## 3. The task loop

### Stage 1: Intake

- Check `git status`, the branch, the remote and the target. Read the issue, its acceptance criteria and blockers. Trace the callers, contracts and tests.
- [Claim the issue](../../../docs/agents/workflow.md#claim-the-issue-first) before you edit. If someone else has it, take another.
- Pick a lane:
  - **`Simple`:** docs, copy or an isolated setting.
  - **`Standard`:** a feature, bug fix or migration.
  - **`Delusional Perf`:** latency, database load, bundle or CI time. Record the current call count, query shape and code path before you edit. Measure a baseline only when the owner explicitly requests benchmarking.
- State the user-visible outcome, what is in and out of scope, and the smallest useful code-level proof. For application or SQL work also state the **3-number call/query budget**: new HTTP calls, new transactions or SQL statements, and the index, seek or projection path at 10k/100k rows.

### Stage 2: Build one vertical slice

Use [implement](../implement/SKILL.md), [fix-bug](../fix-bug/SKILL.md) or [safe-migration](../safe-migration/SKILL.md). Work alone: [delegation is opt-in](../../../docs/agents/workflow.md#subagents-are-opt-in).

### Stage 3: Review your own diff

Complete the [two-pass self-review](../../../docs/agents/workflow.md#two-pass-self-review) and fix what it finds.

### Stage 4: Prove it

Follow the [local verification rule](../../../AGENTS.md#local-verification) and the [verify skill](../verify/SKILL.md): code quality and performance checks by default. Do not stop to ask permission for the runtime proof you skipped; report it. Full suites stay in CI.

### Stage 5: Checkpoint

Send the Status / Proof / Next block. Continue through the pull request and the merge into `develop` without waiting for a reply ([standing authorization](../../../AGENTS.md#standing-authorization)). Skip what is owner only, and report it at the end. For `Standard` and `Delusional Perf` work you may offer one independent review, following the [delegation rules](../../../docs/agents/workflow.md#subagents-are-opt-in). Offer it in the final report, and start it only after the owner agrees.

### Stage 6: Ship

Follow [ship](../ship/SKILL.md) for `develop`. Production follows the [automated release](../../../docs/production/rollout.md#automated-release) and needs its own authority.

### Stage 7: Retro, only by exception

Most tasks need none. Record one when a [retro trigger](../../../docs/agents/workflow.md#retro-by-exception) applies.

## Done when

- The work reached the authorized stopping point, and every acceptance criterion has observed proof, or its unrun proof or blocker is named.
- Skipped checks, open decisions and choices you made are visible in the handoff.
- The final reply leads with **Status / Proof / Next** and links the commit, PR, issue and any requested screenshots.
