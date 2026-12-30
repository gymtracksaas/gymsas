<!-- Fill every section that applies. Write "None" or "N/A" with a short reason where a field asks for one. Delete a section marked "delete" when it does not apply. Never paste secrets: this repository is public. -->

## Related issues

<!-- Use the real issue number and add this PR's URL to the issue. Use Closes only when the merge meets the full completion boundary. A merge into develop does not close an issue by itself. -->

Refs #<issue-number>

## Outcome

<!-- What the user or operator gets, and the surfaces affected. -->

| Acceptance criterion | Actor / path | Observed evidence, proof not run, or blocker |
|---|---|---|
| AC1: | | |

- Decisions the issue did not settle (what, why, how to undo), or "None":

## Docs impact

<!-- See docs/agents/workflow.md#docs-impact-trigger-map -->

- Owning docs updated, or "None" and why:

## Validation and review

- Final source SHA:
- GitHub Actions run URL, commit SHA and result of `validation-gate` for `develop` or `release-gate` for `main`:
- Reviewer and reviewed SHA, or "no human review" (`develop` needs none; for `main` add who gave the explicit OK):
- 2-pass self-review completed on the final SHA: yes / no
- Local checks with results and test counts:
- Checks and runtime proof not run, and why (agents run runtime checks only when the owner requests them, except the DEV migration of this pull request):
- Automated findings on the final SHA (CodeQL, Sonar, optional CodeRabbit): each one as fixed / false positive / deferred with its reason, "none", or the tool that gave no result and why ([rules](https://github.com/gymtracksaas/gymsas/blob/develop/REVIEW.md#automated-findings)):
- Screenshots, or before/after or EXPLAIN evidence for hot-path SQL, RLS or high-traffic screens, if requested or already available; otherwise "not run" or N/A:
- Subagents or agent reviewers used, who authorized them and their open findings, or "None":

## Security checklist

- [ ] No secrets, tokens, credentials, or private config values appear in this diff, comments, or screenshots.
- [ ] New workflow or automation changes use least-privilege `permissions`, SHA-pinned actions, and do not use `pull_request_target` with untrusted code (or N/A).
- [ ] Dependency or Actions updates were reviewed for supply-chain risk (or N/A).

## Database migration

<!-- Write "No schema change" and delete the fields when no SQL changed. Otherwise complete every field. -->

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
- If no, what remains, including deferred scope and unresolved findings:

## Recovery

- Owner, method (rollback or forward correction) and compatibility limits:

## Delivery evidence

<!-- CI success is not deployment proof. Write "Not deployed" when that is the case, and complete this after the merge. -->

- Target, deployed SHA and deployment URL:
- Post-merge CI and hosted smoke result:
- Remaining activation requirements or blockers:

## Mini-retro

<!-- Delete unless a trigger in docs/agents/workflow.md#retro-by-exception applies. If one does, also add an entry to docs/agents/retro-log.md. -->

- What happened and the root cause:
- Smallest guardrail proposal (needs owner approval):
