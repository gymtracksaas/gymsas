# Review guidance

Review is defect-focused and evidence-backed. Approval is an independent human
decision on the exact final revision; see [task workflow](docs/agents/task-workflow.md#4-review-and-decide-merge-readiness) and [Git/CI shipping](docs/agents/git-ci-shipping.md) as the canonical merge gate. Task tracking conventions: [GitLab tasks guide](docs/agents/gitlab-tasks.md). Post-merge provider steps follow the [delivery runbook](docs/simple-delivery.md).

## Reviewer checklist

- State the reviewed revision (SHA) and confirm it matches the MR head under review.
- For each substantive finding, record file/line, triggering scenario, impact and evidence (command, log, test, CI or browser result). Without evidence, phrase as a question, not a defect.
- Ask whether the change satisfies the linked issue intent and acceptance criteria.
- Check authorization, tenancy, payments, SQL compatibility and delivery controls: does the change assume entitlement from a submitted ID, bypass the `tx`/identity helpers, weaken RLS/grants/tests, expand migration authority, or imply a disabled delivery path is active?
- Verify the MR description uses the [MR template](.gitlab/merge_request_templates/Default.md), records the exact tested revision, validation/review evidence and SQL effects, and uses `Closes #<iid>` only when the merge meets the issue completion boundary. Hosted acceptance still pending means the issue stays open on merge.
- Confirm required CI evidence belongs to the exact final SHA (workflow/config revision, complete job set, pipeline/ref association) per [Git/CI shipping](docs/agents/git-ci-shipping.md); a later push needs fresh CI and renewed review.

## Approval and author duties

- Final-revision independent human approval is required. The reviewer must not be the author. Bot or self-review never satisfies a human approval slot; do not merge without it.
- Merge readiness alone does not authorize a merge or release; the task owner authorizes the merge. Post-merge delivery and hosted acceptance remain owner responsibilities per the [delivery runbook](docs/simple-delivery.md).
- Authors fix or explain every substantive finding. Suppress style-only cleanup, unrelated pre-existing findings and repeated findings; report unrelated defects separately and create tracking issues only when authorized.

## Automated review (only when explicitly authorized)

Automated review requires explicit human or task-prompt authorization; a review requirement alone does not authorize spawning agents or installing review automation. When authorized, cap automated review at three rounds, then reconsider with a human. Later passes focus on changed code and unresolved findings. Approval-comment protocols and controller enforcement belong to later work; this guide does not add an approval controller or automated merge gates.
