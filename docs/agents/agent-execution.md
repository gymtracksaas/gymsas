# Subagents and shared-VM execution

Keep independent reading and coding parallel; coordinate resource-heavy execution. The initial policy for a shared VM is one heavy job at a time across participating agents, repositories and worktrees. This is a local execution policy, not a change to required checks or CircleCI's separate executors.

## Delegate an outcome, not duplicate ownership

- The parent assigns each subagent a bounded outcome, acceptance criteria, owned files, relevant guidance, dependencies and the allowed verification scope. Delegate independent work; do not add agents just to increase their count.
- Assign one writer per file at a time. If changes overlap, sequence them or use isolated worktrees and let the parent integrate. Separate worktrees do not provide separate CPU, RAM or external test data.
- The parent owns integration and final-candidate validation. Subagents run the smallest relevant checks and return evidence; they do not each repeat the complete app or repository suite. An independent review remains required and is not replaced by the parent's self-review.
- Expand a subagent's checks when its changes or a failure justify it. Required database acceptance, security checks and final-SHA CI are never waived by delegation.

Use this task handoff when spawning a subagent:

```text
Outcome and acceptance criteria:
Base/source revision and working directory:
Owned files; files owned by other agents:
Existing helpers and guidance to read:
Dependencies and blockers:
Focused checks to run; heavy-command slot owner/mechanism:
Do not touch:
Return: changed files, source identity, checks/results/skips, log location,
remaining blockers and any owned processes or fixtures still active.
```

## Share one heavy-command slot

- Coordinate dependency installs, builds, full app/repository suites, isolated PostgreSQL acceptance and other measured CPU/memory-heavy commands. Cheap reads, edits and small focused checks can continue while a heavy job runs; account for existing dev servers and watchers before starting it.
- Use the host's established shared execution mechanism when available. All participating parents and subagents must use the same slot across worktrees and repositories; a per-worktree lock does not solve VM contention. Never acquire the same slot again from an already guarded child command.
- If no shared mechanism exists, record that enforcement is unavailable. The parent sequences its own agents and coordinates with other active task owners before heavy execution. Do not claim VM-wide enforcement, silently bypass a busy slot, or create competing lock paths. A busy slot is waiting, not a failed test.
- Bound workers inside each job too. Benchmark one versus two workers on an otherwise idle host before changing runner settings; more workers can increase memory use and slow a constrained VM. Preserve test isolation, selection and assertions.
- This guide does not install a host wrapper or change global agent configuration. A future wrapper must prove mutual exclusion across worktrees, bounded acquisition, child exit propagation, cancellation/owned-child cleanup and slot release after success, failure and timeout before rollout. Locking coordinates participating commands only; it does not stop commands that bypass it.

## Install and validate only when needed

- Inspect the checkout's dependency state first. Use the pinned toolchain and `pnpm install --frozen-lockfile` when dependencies are absent, incompatible or changed; do not install before every validation. A new worktree may still need its own installation even when the download store is warm.
- Do not install into, delete or mutate another agent's dependency tree. In particular, an install through a shared `node_modules` symlink can disrupt other worktrees; coordinate dependency ownership rather than treating cache presence as proof the tree is valid.
- Check prerequisites before expensive work using `pnpm doctor` and the relevant command's documented requirements. The doctor reports capabilities; missing optional capabilities do not block unrelated checks. Diagnose missing environment names without printing values. Never add dummy credentials, use migration credentials in runtime, or change build initialization solely to hide an environment failure.
- Use [focused checks](testing-debugging.md#focused-checks) during edits. The parent runs applicable app/cross-app checks on the integrated candidate; CI still runs its complete required jobs. Repeat checks when changed inputs, failures or unresolved concerns justify it. A new commit alone is not proof that every check needs repeating, and an absent editor event is not proof that nothing changed.
- Identify inputs using source/dirty state, dependency/toolchain/configuration state and relevant environment or external database state. Do not reuse a pass merely because HEAD matches. Never cache shared DEV acceptance based on source identity alone.

## Observe completion instead of sleeping

- Prefer the provider's tracked process/session completion and inspect the actual exit status. Resume immediately on completion. Do not detach finite checks with `&` or `nohup` unless the chosen mechanism retains completion, exit status and process ownership.
- When completion notifications are unavailable, poll the tracked local status about every 10 seconds with an overall deadline. For remote CI, use a supported watcher or the service's permitted interval, respect rate limits/backoff and stop on success, failure, cancellation or timeout. Do not add a fixed sleep before a check that already finished or launch a duplicate while waiting.
- Log inactivity alone does not prove completion or a hang. Inspect process/session state and the result. A timeout is not success; diagnose before retrying or extending a deadline.
- For dev servers and watchers, wait for readiness, not process exit. Keep their tracked handle/port and stop only processes owned by this task. Independent work may proceed while a command runs; do not serialize all agent activity behind a heavy check.

## Keep validation honest

The existing `check:web`, `check:api` and `check` scripts already sequence checks with `&&`; retain their failure behavior. Do not recreate a full validation sweep in an untracked `/tmp` script.

Any authorized wrapper must stream output, preserve a complete private local log, bound each gate and the overall run, preserve child and outer timeout/cancellation status, and stop on the first required failure. Preserve the failing command's status through `tee` or other pipelines; do not rely on `set -e` alone or mask status with a later successful command. Print a partial summary on failure/cancellation when possible. Keep secrets out of commands and logs; do not commit logs.

Diagnose the failed gate before rerunning a larger suite. Reproduce an intermittent timeout in isolation before changing its threshold; do not relax correctness/performance assertions to obtain a pass. Baseline failures remain failures to report, not successful validation.

## Evidence and rollout boundary

Record the command, working directory, source SHA and relevant dirty state, start/end or duration, exit/failure/timeout/cancellation, meaningful skips and log location. Separate slot waiting from execution time. Record whether heavy execution was coordinated manually or by a verified shared mechanism. Handoff active owned processes and fixtures explicitly.

This repository uses Node `--test` for web units and Vitest for API tests. Do not apply another project's jsdom profile or 22-gate wrapper here. No compiler migration, worker-count change, host service change or CI serialization is implied by this guide. Measure the actual changed repository before proposing those changes.
