## Related issues

<!-- Required for issue implementation: replace with the real iid, or full cross-project issue URL. Link every issue implemented and add this PR URL to each issue. Use Closes only when merge meets all required acceptance. Never invent an issue number. -->

Refs #<issue-number>

## Security checklist

- [ ] No secrets, tokens, credentials, or private config values appear in this diff, comments, or screenshots.
- [ ] New workflow or automation changes use least-privilege `permissions`, SHA-pinned actions, and do not use `pull_request_target` with untrusted code.
- [ ] Dependency or Actions updates were reviewed for supply-chain risk (or N/A).

## Outcome

<!-- GitHub currently defaults to main. A PR into develop does not automatically close its issue; close manually only after its completion boundary is met. Link the real GitHub issue. Use `Closes #<issue-number>` only when merging meets the issue's completion boundary. Features still awaiting required hosted acceptance must remain open. Explain the user-visible result and affected surfaces. -->

| Acceptance criterion | Actor / path | Observed evidence or blocker |
|---|---|---|
| AC1: | | |
| AC2: | | |

**Multi-session / handoff note (when applicable):** Exact HEAD SHA, owned fixtures/processes, and next concrete action.

## Docs impact

<!-- Update owning docs in this same PR whenever commands, workflows, CI, migrations, API contracts or user journeys change (see docs/agents/workflow.md#docs-impact-trigger-map). Write "None — <reason>" only when no documented surface changed. -->

- Owning docs updated:
- If none, why no doc update is required:

## Validation and review

- Final source SHA:
- GitHub Actions run URL, commit SHA and `validation-gate` for `develop` or `release-gate` for `main` result:
- Independent reviewer and reviewed SHA, or explicit owner exception for this PR and SHA:
- 2-pass self-review completed on final SHA (Pass 1 correctness/boundaries/clarity, Pass 2 perf/standards/proof): yes / no
- Automated findings on the final SHA (CodeQL, Sonar, CodeRabbit attempt status and reviewed SHA or reason skipped): each one as fixed / false positive / deferred with its reason, "none", or the tool that gave no result and why ([rules](https://github.com/gymtracksaas/gymsas/blob/develop/REVIEW.md#automated-findings)):
- Visual / real-behavior proof (1–2 screenshots for UI changes, or N/A):
- Local checks and checks not run:
- Performance / EXPLAIN evidence (if touching hot-path SQL, RLS, or high-traffic screens):
- Local test selection/rationale, deliberately omitted full local suites, and remaining required browser/DEV/security acceptance:
- Local OS/shell, source/dirty state, command results (including timeout/cancellation), durations and private log locations (no secrets):
- Subagents: none by default / explicit human request or task-prompt authorization, count/roles, integration/final-validation owner and unresolved findings:
- For shared-machine heavy checks: manual coordination or verified shared mechanism; enforcement/platform limitations:

## Database migration

<!-- Write "No schema change" for API/web-only work. Otherwise complete these fields. Never paste credentials. -->

- Migration owner and coordinating GitHub issue:
- Risk: routine compatible / risky (grants, RLS, destructive changes, data rewrite or potentially blocking DDL):
- SQL reviewer and reviewed commit:
- Ordered versions and registered checksums:
- Risky change: successful isolated database CI link for the exact SQL/catalog candidate BEFORE applying:
- Shared DEV status: not applied / applied, ahead of develop / merged and reconciled:
- Other applied-but-unmerged candidate: none / blocker link (do not apply while blocked):
- Applied commit and secret-free `migration-dev-receipt.json` evidence:
- Restricted-runtime health + affected success/denial checks:
- Existing deployed API compatibility result:
- Applied → final PR → merged SHA/checksum mapping:
- Forward correction or abandonment owner if this cannot merge promptly:

## Acceptance

- Issue completion boundary met (hosted acceptance not pending): yes / no
- If no, issue remains open and reason:
- Unresolved findings or deferred scope:

## Recovery

- Rollback / forward-correction owner:
- Recovery method and compatibility limits:

## Delivery evidence

<!-- CI success is not deployment proof. Use "Not deployed" when appropriate. -->

- Target, deployed SHA and deployment URL:
- Post-merge CI and hosted smoke result:
- Remaining activation requirements or blockers:

## Mini-retro

<!-- Required on non-trivial tasks; also append 1 compact entry to docs/agents/retro-log.md (max 20 entries). Propose rule changes only for recurring (2+) or high-impact issues, and wait for owner approval. -->

- Lane & model(s):
- Friction or mistakes observed (or None):
- Root cause:
- Logged to `docs/agents/retro-log.md`: yes / no
- Guardrail proposal (None if one-off; requires owner approval):
