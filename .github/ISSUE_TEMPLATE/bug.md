---
name: Bug report
about: Report a reproducible defect
---

<!-- Title: Fix [component] when [failure condition]. Follow docs/agents/workflow.md. -->

## Goal

<!-- State one observable outcome and why it matters. Title: action + component + outcome. -->

## Security

Never paste API keys, passwords, session tokens, JWTs, database URLs, or other credentials in this issue. Use placeholders and report suspected secret exposure through [private vulnerability reporting](https://github.com/gymtracksaas/gymsas/security/advisories/new).

## Context and evidence

- Verified current behavior and references:
- Desired behavior:
- Relevant files/symbols and inspected revision (mark unverified candidates):
- Unknowns or hypotheses (or None):

## Reproduction

- Environment/version and branch/SHA when known (no credentials or private member data):
- Preconditions and affected users:
- Frequency: always / intermittent / unknown

1. ...
2. ...
3. Observe ...

- Actual behavior:
- Expected behavior:
- Redacted error/log/screenshot/test evidence:
- Suspected cause (hypothesis until verified):
- If not reproduced, explain the limitation and proposed alternative proof:

## Scope

- In scope:
- Out of scope / behavior to preserve:
- Technical constraints specific to this task:

## Acceptance criteria

- [ ] AC1: Original reproduction produces the specified expected behavior.
- [ ] AC2: Relevant edge/failure case has an explicit expected result.
- [ ] AC3: Relevant regression and permission boundaries remain intact.

## Ownership and dependencies

- Owner:
- Independent reviewer:
- Blocking issues/MRs (or None):
- Legacy identifiers and source links (when applicable):

## Risk and failure cases

- Authorization / wrong-tenant / wrong-role behavior:
- Invalid input / missing dependency / partial failure:
- Payments / SQL / delivery impact and recovery owner/method:

<!-- Use Not applicable with a reason for irrelevant boundaries. Do not invent requirements. -->

## Verification plan

- Regression proof: demonstrate failure before and success after when practicable; otherwise document alternative evidence.
- Acceptance criterion → focused test or manual scenario:
- Verified repository commands (or To discover):
- Required browser/local DEV/database/security proof, when applicable:
- Required hosted acceptance and owner, when applicable:

## Delivery and permissions

- Completion boundary: MR ready / merged / hosted acceptance complete (specify required evidence):
- Authorized actions and exclusions, including merge, deployment and data changes:
- Branch from updated `develop` using the real issue iid and repository naming convention.
- Open an MR targeting `develop`, include `Refs #<iid>` in its description, and add the MR URL to this issue.
- Follow existing standing authorization and migration procedures. This issue grants no additional authority.
- Do not merge or release without task authorization. Hosted acceptance remains owner-owned.
- Use `Closes #<iid>` only when merge satisfies the entire completion boundary; do not assume automatic closure for `develop` MRs.

## Ready checklist

- [ ] Goal, owner and intended completion boundary are clear.
- [ ] Evidence is adequate; hypotheses and unknowns are labelled.
- [ ] Scope and testable acceptance criteria are explicit.
- [ ] Blocking decisions are resolved; dependencies and permissions are understood.
- [ ] Verification is feasible and scope fits one reviewable MR, or discovery is explicitly scoped.

## Completion evidence

<!-- Fill during implementation, never preclaim results. Follow REVIEW.md and docs/ci-cd.md. -->

- MR URL and exact candidate SHA:
- Acceptance criterion → actual result/evidence or unresolved gap:
- Focused commands/results and checks not run:
- Current-head CI and independent review evidence:
- Migration ownership/checksums/receipt/compatibility, if applicable:
- Hosted acceptance evidence or pending owner action:
- Remaining risks/blockers; keep open until the completion boundary is met:
