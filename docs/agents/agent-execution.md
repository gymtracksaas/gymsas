# Agent execution on Windows and Linux

These rules apply to solo agents and explicitly requested subagents on native Windows and Linux workstations and shared hosts. WSL is not a supported execution route: do not invoke it directly or through a Windows Bash launcher. Start with one heavy job at a time per resource-constrained machine across participating tasks, repositories and worktrees; increase concurrency only after a representative CPU/memory benchmark. Independent developers' machines do not share a heavy-job slot. Shared DEV fixtures and migration ownership still need coordination across the team. CircleCI's separate executors retain their existing parallel jobs.

## Subagents are opt-in

Work alone unless the human request or user-supplied task prompt explicitly asks for subagents, delegation or multiple agents. Silence means no subagents. Task complexity, a tool's availability, this guide, a generic skill/template or a requirement for independent review does not grant permission. Do not ask routinely to enable subagents; perform the authorized task yourself and report any independent review still outstanding.

When requested, stay within the requested count, roles and task. A worker may not spawn more workers unless recursive delegation is explicitly included. The coordination and handoff rules below apply only to authorized delegation; they are not a standing instruction to spawn agents.

Before starting any requested subagent, ask the user which model to use and wait for their answer unless they already specified the model for that delegation. Confirm a model for each role when multiple roles use different models. Do not choose a default, silently inherit the parent model or substitute another model/provider when the requested one is unavailable. Report unavailable models and ask for a replacement; continue independent solo work while waiting. This model-selection requirement is an explicit exception to routine autonomous implementation decisions.

## Recover routine local failures

Diagnose missing prerequisites, shell/path issues and focused-check failures before handing them back to the owner. Within task authority, use the pinned toolchain, load approved env files as data, and start tracked local services needed for acceptance. Install dependencies only when needed and after establishing checkout ownership and acquiring the required heavy slot. Preserve unrelated edits and processes.

After a failure, inspect its actual result and relevant inputs, fix the cause and rerun the smallest affected check. Do not repeat an unchanged failing command, weaken a gate or bypass the host's resource controls. If recovery needs missing authority or an owner-only operation, report that specific blocker and continue independent work. Existing authorization remains valid across retries, but recheck the target and state before retrying a shared write with an uncertain outcome.

## Delegate an outcome, not duplicate ownership

- When delegation is explicitly requested, the parent assigns each subagent a bounded outcome, acceptance criteria, owned files, relevant guidance, dependencies and the allowed verification scope. Split only independent work within that request.
- Assign one writer per file at a time. If changes overlap, sequence them or use isolated worktrees and let the parent integrate. Separate worktrees do not provide separate CPU, RAM or external test data.
- The parent owns integration, focused final local verification and checking complete final-SHA CI evidence. Subagents run the smallest relevant checks and return evidence; neither workers nor the parent run complete local app/repository suites by default. An independent review remains required and is not replaced by the parent's self-review.
- Expand a subagent's checks when its changes or a failure justify it. Required database acceptance, security checks and final-SHA CI are never waived by delegation.

Use this task handoff only for an explicitly requested subagent:

```text
Outcome and acceptance criteria:
Base/source revision and working directory:
Human request/task-prompt authorization; allowed worker count and roles:
OS, shell/version and shared-machine identity:
Owned files; files owned by other agents:
Existing helpers and guidance to read:
Dependencies and blockers:
Focused checks to run; heavy-command slot owner/mechanism:
Do not touch:
Return: changed files, source identity, checks/results/skips, log location,
remaining blockers and any owned processes or fixtures still active.
```

## Coordinate heavy commands per machine

- Coordinate dependency installs, builds, full app/repository suites, isolated PostgreSQL acceptance and other measured CPU/memory-heavy commands on the same machine. Cheap reads, edits and small focused checks can continue while a heavy job runs; account for existing dev servers and watchers before starting it. Record the chosen limit rather than applying the audited 2-vCPU VM's measurements to every developer's computer.
- Use the host's established shared execution mechanism when available. All participating tasks on that machine must use the same slot across worktrees and repositories; a per-worktree lock does not solve host contention. Never acquire the same slot again from an already guarded child command.
- If no shared mechanism exists, record that enforcement is unavailable. The task owner sequences its commands and any authorized workers, and coordinates with other active task owners on that machine before heavy execution. Do not claim machine-wide enforcement, silently bypass a busy slot, or create competing lock paths. A busy slot is waiting, not a failed test.
- Bound workers inside each job too. Benchmark one versus two workers on an otherwise idle host before changing runner settings; more workers can increase memory use and slow a constrained VM. Preserve test isolation, selection and assertions.
- This guide does not install a host wrapper or change global agent configuration. A future wrapper must prove mutual exclusion across worktrees, bounded acquisition, child exit propagation, cancellation/owned-child cleanup and slot release after success, failure and timeout on each supported OS before rollout. Locking coordinates participating commands only; it does not stop commands that bypass it.

## Match the OS and shell

Record the actual OS, shell/version and working directory before adapting a command. Prefer existing `pnpm`/Node entrypoints. Windows execution stays native; missing Unix capabilities are reported as gaps or validated in the Linux CI lane. Do not install a Linux compatibility environment to bypass a missing capability.

| Environment | Execution rule |
|---|---|
| PowerShell on Windows | Capture a native command's `$LASTEXITCODE` immediately and propagate non-zero status from wrappers, including when logging with `Tee-Object`. `$ErrorActionPreference` alone is not a portable native-command failure gate. `&&` and the OR pipeline-chain operator require PowerShell 7; do not paste those shell chains into Windows PowerShell 5.1. Existing package scripts still use pnpm's configured script shell. |
| Windows process tracking | Prefer provider-owned sessions or a tracked process object/PID. `Wait-Process -Timeout` limits waiting but does not terminate the command. Windows `timeout.exe` pauses execution; it is not GNU `timeout`. Deadlines need separately verified owned-process cleanup. |
| Git Bash on Windows | Use it for the repository's existing Bash wrappers after checking their prerequisites. Git Bash does not establish Linux filesystem, PostgreSQL, `flock`, GNU-timeout or process-group parity. Report unavailable isolated acceptance; never point it at shared DEV as a workaround. |
| Linux | Verify Bash/GNU utilities before using their flags. Keep Linux dependency installations separate from native Windows; do not share or symlink installed `node_modules` across OS environments. |

Use platform-appropriate paths and quoting, including paths containing spaces. Do not fix local shell issues by weakening execution policy or changing machine-wide settings. On every platform, stop only tracked processes owned by the task; verify child cleanup rather than assuming a parent exit killed its descendants. Include OS/shell and unverified platform behavior in the handoff. See [official shell references](official-documentation.md#windows-and-process-handling).

## Install and validate only when needed

Use the [changed-test runner](testing-debugging.md#changed-test-runner) for routine agent testing. Run added/modified tests or explicit cases locally; full suites stay in CI. Preview with the direct Node entrypoint before installing anything. The pnpm dependency gate reports stale dependencies instead of initiating an automatic installation.

- Inspect the checkout's dependency state first. Use the pinned toolchain and `pnpm install --frozen-lockfile` when dependencies are absent, incompatible or changed; do not install before every validation. A new worktree may still need its own installation even when the download store is warm.
- Do not install into, delete or mutate another agent's dependency tree. In particular, an install through a shared `node_modules` symlink can disrupt other worktrees; coordinate dependency ownership rather than treating cache presence as proof the tree is valid.
- Check prerequisites before expensive work using `pnpm doctor` and the relevant command's documented requirements. The doctor reports capabilities; missing optional capabilities do not block unrelated checks. Diagnose missing environment names without printing values. Never add dummy credentials, use migration credentials in runtime, or change build initialization solely to hide an environment failure.
- Use [focused checks](testing-debugging.md#focused-checks) during edits and before handoff. The task owner (the parent when delegation was requested) verifies affected behavior and integration locally, then checks complete final-SHA CI evidence before merge. Do not run full local suites or aggregate check pipelines by default; broaden only for an explicit request or a documented diagnostic/change-impact reason. Relevant local browser/DEV acceptance and real PostgreSQL/security proof remain required. Repeat affected checks when changed inputs, failures or unresolved concerns justify it. A new commit alone is not proof that every check needs repeating, and an absent editor event is not proof that nothing changed.
- Identify inputs using source/dirty state, dependency/toolchain/configuration state and relevant environment or external database state. Do not reuse a pass merely because HEAD matches. Never cache shared DEV acceptance based on source identity alone.

## Observe completion instead of sleeping

- Prefer the provider's tracked process/session completion and inspect the actual exit status. Resume immediately on completion. Do not detach finite checks with `&` or `nohup` unless the chosen mechanism retains completion, exit status and process ownership.
- When completion notifications are unavailable, poll the tracked local status about every 10 seconds with an overall deadline. For remote CI, use a supported watcher or the service's permitted interval, respect rate limits/backoff and stop on success, failure, cancellation or timeout. Do not add a fixed sleep before a check that already finished or launch a duplicate while waiting.
- Log inactivity alone does not prove completion or a hang. Inspect process/session state and the result. A timeout is not success; diagnose before retrying or extending a deadline.
- For dev servers and watchers, wait for readiness, not process exit. Keep their tracked handle/port and stop only processes owned by this task. Independent work may proceed while a command runs; do not serialize all agent activity behind a heavy check.

## Keep validation honest

The existing `check:web`, `check:api` and `check` scripts already sequence checks with `&&`; retain their failure behavior. Do not recreate a full validation sweep in an untracked `/tmp` script.

Any authorized wrapper must stream output, preserve a complete private local log, bound each gate and the overall run, preserve child and outer timeout/cancellation status, and stop on the first required failure. Preserve the failing command's status through logging pipelines; do not rely on Bash `set -e` or PowerShell error preferences alone, or mask status with a later successful command. Print a partial summary on failure/cancellation when possible. Keep secrets out of commands and logs; do not commit logs.

Diagnose the failed gate before rerunning a larger suite. Reproduce an intermittent timeout in isolation before changing its threshold; do not relax correctness/performance assertions to obtain a pass. Baseline failures remain failures to report, not successful validation.

## Evidence and rollout boundary

Record the command, OS/shell, working directory, source SHA and relevant dirty state, start/end or duration, exit/failure/timeout/cancellation, meaningful skips and log location. Separate slot waiting from execution time. Record whether heavy execution was coordinated manually or by a verified shared mechanism. Handoff active owned processes and fixtures explicitly.

This repository uses Node `--test` for web units and Vitest for API tests. Do not apply another project's jsdom profile or 22-gate wrapper here. No compiler migration, worker-count change, host service change or CI serialization is implied by this guide. Measure the actual changed repository before proposing those changes.
