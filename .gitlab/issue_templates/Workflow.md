## Outcome

<!-- Workflow, convention or delivery-control change and intended effect. Link the real GitLab issue. -->

## Owner

- Owner:
- Reviewer:

## Acceptance criteria

- [ ] Guidance updated in owning docs only.
- [ ] Contradictory active instructions removed or explicitly marked historical.

## Failure and permission cases

- What must remain usable if this change is reverted:
- What authority must not expand (migration, deployment, SQL application):

## Dependencies

- Blocking issues/MRs:
- Legacy identifiers (GYM IDs, source links) preserved:

## Risk

- Migration coordination / delivery control / review authority impact:

## Evidence

- Base/head revision:
- Markdown link check results:
- Offline walkthrough of sample issue/MR description:

## Notes

- Branch naming uses the real GitLab issue number: `docs/<iid>-short_description`.
- Mark postmerge delivery, trusted publisher, new holds and PROD release automation as future/disabled unless separately authorized.
- See `REVIEW.md` and `docs/agents/gitlab-tasks.md` for review and task conventions.
- `Closes #<iid>` is valid in an MR only when merging meets this issue's completion boundary. Work still awaiting hosted acceptance or later MRs must remain open.
