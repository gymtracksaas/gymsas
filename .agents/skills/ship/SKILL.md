---
name: ship
description: Prepare, validate, and ship a Gymtrack pull request (PR or MR) to develop safely through GitHub Actions CI. Use when opening a PR, running CI gates, or merging. Also routes requests to assess, prepare, ship or resume a production release.
---

# Ship a Gymtrack pull request

**Production, `main` or a `prod-v*` version?** Stop here and follow the [automated release](../../../docs/production/rollout.md#automated-release). The steps below only cover changes into `develop`.

[CI/CD](../../../docs/ci-cd.md) owns the gate and [standing authorization](../../../AGENTS.md#standing-authorization) owns merge authority. If a GitHub connector refuses a write that you are authorized to make, use `gh`.

1. **Before pushing:** confirm a clean `git status`, a valid [branch name](../../../docs/agents/workflow.md#5-github-issues-branches-and-handoff) and focused commits. Complete the [verify skill](../verify/SKILL.md), list the proof that did not run, and complete the [pre-PR self-check](../../../docs/agents/workflow.md#fail-closed-pre-mr-self-check). Reuse evidence only for identical inputs.
2. **Open or update the PR** into `develop` with the [template](../../../.github/pull_request_template.md). Fill the sections that apply, disclose your decisions and link the issue both ways. Every push makes earlier CI and review evidence stale.
3. **Check the gate** on the current head with `pnpm pr:status <number>`. `validation-gate` must pass.
4. **Settle automated findings** on that head: read CodeQL and `pnpm sonar:pr <number>`, and record each [disposition](../../../REVIEW.md#automated-findings). Name an advisory tool that is down, stale or skipped, then continue.
5. **Merge.** `develop` needs no approval. Merge your own finished pull request when steps 1 to 4 hold at the exact SHA, [recorded in the PR](../../../docs/ci-cd.md#record-review-or-an-owner-exception). Leave another person's pull request to them unless the owner asks. If GitHub blocks the merge, fix the reason; never use an admin bypass on `develop`.

   Apply required DEV SQL yourself through [safe-migration](../safe-migration/SKILL.md) before the merge, [without asking](../../../docs/agents/workflow.md#work-without-asking). A failed migration gate blocks the merge.
6. **After the merge:**
   - Verify the push run on the merged `develop` commit, and that the [Sonar baseline](../../../docs/ci-cd.md#sonarqube-cloud-scan) moved to it. Report a failed scan; it is not a reason to revert.
   - Check DEV health endpoints, the affected user path or telemetry only when the owner explicitly requests it ([local verification rule](../../../AGENTS.md#local-verification)). Otherwise report DEV behavior as not checked. Green CI does not prove that DEV works.
   - Close the issue only when its full completion boundary is met. Then start the next item of the request.

## Done when

- The PR records the final `HEAD` SHA, the CI run URL and the SHA it tested, the gate result, and the review or "no human review".
- After the merge, the run on the merged commit passed and DEV behavior is checked on request or reported as not checked.
