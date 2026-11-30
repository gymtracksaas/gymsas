# GitLab tasks

New active tasks belong in GitLab `trackgym101/gymsas`. Use this guide for
issue identity, templates and proposed board conventions. Follow
[REVIEW.md](../../REVIEW.md) for review and
[Git/CI shipping](git-ci-shipping.md) for merge evidence.

Application branches start from updated `develop`. `main` receives reviewed
production candidates. The existing GitHub
[config repository](https://github.com/trackgym101/-gymsas-config), targeting
`main`, remains the config source. Moving task tracking does not move config
hosting or enable delivery.

## Unified issue-writing standard

This is the canonical issue authoring guide for this repository. Use
[Agent Task](../../.gitlab/issue_templates/Agent%20Task.md) for features,
improvements, refactoring, documentation and chores. Use
[Bug](../../.gitlab/issue_templates/Bug.md) for defects. Both use the same core
sections; Bug adds reproduction and regression proof. They replace the former
Feature and Workflow templates. Keep language/framework conventions in repository
instructions rather than creating more issue formats.

### Author and approve the task

1. Start with the rough request and inspect relevant source, contracts, tests and
   existing issues. Check for duplicates and dependencies. Do not invent paths,
   commands, issue numbers or observed behavior.
2. Write a title using action + component + observable outcome. Fill goal,
   context/evidence, scope, acceptance criteria, ownership/dependencies, risks,
   verification plan and delivery/permissions. Label hypotheses and unknowns.
3. For bugs, record environment, preconditions, numbered reproduction, actual
   versus expected behavior, frequency and redacted evidence. An unverified
   suspected cause is not a requirement to implement that solution.
4. Write observable acceptance criteria, including relevant tenant/role denial,
   failure and regression cases. Use Not applicable with a reason where needed.
   Map each criterion to a focused verification scenario. Separate future checks
   from actual completion evidence.
5. Apply the Ready checklist. Resolve decisions that change correctness before
   implementation; scope discovery explicitly if investigation is the task.
   Split larger work into reviewable issues with explicit dependencies.
6. Have the owner approve scope and the authorized finish boundary before handing
   it to a coding agent. Existing explicit task authorization counts; do not ask
   again. Drafting an issue alone does not authorize publication or implementation.

Use GitLab for active project tasks; do not create a competing Linear backlog.
The migration-slot exception below remains in force until its verified handoff.
Use existing live labels rather than treating the proposed labels below as
installed. Markdown templates guide authors; they do not enforce required fields
or automatically assign labels, owners or readiness.

### Implement, link and complete

Before editing, the agent checks the issue's readiness, dependencies and current
evidence under [task workflow](task-workflow.md). Report blocking ambiguity and
continue independent authorized work. Repository instructions own how the agent
works; the issue owns the requested behavior and task-specific constraints.

Every MR implementing an issue must include `Refs #<iid>` in its description.
For another project, use its full issue URL. Add the MR URL to the issue when
opening the MR, and keep the acceptance evidence there current. If one MR covers
several explicitly scoped issues, link each. Never invent an issue number; if no
issue exists, record that gap and obtain a real issue before claiming linkage.

Record the exact candidate SHA, actual checks, independent review and any pending
hosted acceptance. Follow the canonical merge gate, standing DEV migration
authorization and owner delivery boundaries; these templates expand none of them.
Use `Closes` only under the completion rules below. Ready, reviewed, merged,
deployed and accepted are distinct states. Leave the issue open while its
required acceptance remains outstanding.

## Current tracking and proposed conventions

For active sprints, work directly from the approved GitLab sprint issue list and
existing live labels (`documentation`, `bug`, `feat`, `enhancement`). Do not
wait for the proposed scoped labels or weekly milestones below before picking up
approved product issues.

Read-only GitLab inspection on 2026-11-09 found default branch `main`, existing
labels such as `documentation`, `bug`, `feat` and `enhancement`, milestone
`1.0`, and a `Development` board with no custom lists. No weekly milestones or
scoped labels were observed. These observations do not establish plan
capabilities or future state; inspect the project before changing it.

The following vocabulary is proposed, not created, approved or enforced.
Reuse suitable live labels until a separately scoped owner applies the agreed
mapping. Check support before depending on scoped-label exclusivity. Without
it, maintain one type, priority and status label by convention.

| Dimension | Proposed labels |
|---|---|
| Type, one | `type::feature`, `type::bug`, `type::docs`, `type::workflow` |
| Area, one or more | `area::web`, `area::api`, `area::database`, `area::delivery`, `area::ci` |
| Priority, one | `priority::p0-blocker`, `priority::p1-high`, `priority::p2-normal`, `priority::p3-low` |
| Status, one | `status::backlog`, `status::ready`, `status::in-progress`, `status::in-review`, `status::blocked` |

Proposed board lists use those status labels:

| List | Label | Entry condition |
|---|---|---|
| Backlog | `status::backlog` | Work identified |
| Ready | `status::ready` | Owner, acceptance and dependencies recorded |
| In progress | `status::in-progress` | Implementation started |
| In review | `status::in-review` | MR ready for exact-revision review |
| Blocked | `status::blocked` | Explicit dependency or decision pending |
| Closed | Native closed issue state | Issue completion boundary met |

Before closing, remove the open-work status label. A board position does not
prove CI, review, deployment or acceptance. Do not create a second "done" label
that competes with the closed state.

Proposed weekly milestones use ISO week titles such as `2026-W46`, starting
Monday and due Friday. Keep `1.0` as historical release tracking. No weekly
milestone or board reconfiguration is authorized by MR 01.

## Single-outcome MR slicing

Large initiatives (such as umbrella UI refactors) should split into bounded, independently verifiable MRs, each with its own acceptance evidence and merge gate.

## Issue identity and completion

Use the per-project issue number, `iid`, in links and branches. A global GitLab
record id, legacy `GYM-24`, or the planning sequence "MR 01" is not the issue
number. Use `<type>/<iid>-<description_with_underscores>`, for example
`docs/1-task_review_delivery_guidance` for issue `#1`. Product branches use
`feat`, fixes use `fix`; preserve legacy GYM IDs and source links in descriptions.
Never invent a ticket number.

Link the issue with `Refs #<iid>` while required acceptance remains outstanding.
Use `Closes #<iid>` only when merge meets the issue's completion boundary.
GitLab's default branch is currently `main`; do not rely on automatic closure
for an MR into `develop`. After the merge, the owner records the remaining
acceptance evidence and closes the issue only when its boundary is met.
Features awaiting required hosted acceptance stay open.

## Templates while `main` is the default branch

Templates are in `.gitlab/issue_templates/` and
`.gitlab/merge_request_templates/Default.md`. Do not depend on default-branch
UI discovery for templates newly added to `develop`. Copy the description
from the feature branch before merge, or from refreshed `origin/develop`
after merge. Do not change the default branch or promote unrelated work into
`main` to expose templates.

Before merge, in this MR's checkout:

```bash
cat ".gitlab/issue_templates/Agent Task.md"
cat .gitlab/issue_templates/Bug.md
cat .gitlab/merge_request_templates/Default.md
```

After merge, refresh the remote ref before reading it. A local `develop`
branch may be stale:

```bash
git fetch origin refs/heads/develop:refs/remotes/origin/develop
git show "origin/develop:.gitlab/issue_templates/Agent Task.md"
git show origin/develop:.gitlab/issue_templates/Bug.md
git show origin/develop:.gitlab/merge_request_templates/Default.md
```

The premerge `cat` commands can be checked now. Postmerge commands depend on
these files actually merging; they are not evidence of a completed merge.
Copy the text into the intended GitLab issue/MR. Never paste credentials.

## Migration coordination handoff

Task tracking and SQL authority are separate. The guarded manual premerge DEV
procedure in [database migrations](../database-migrations.md) remains active.
The proposed postmerge publisher and new automated holds remain unimplemented
and disabled until their supervised cutover.

A verified migration-slot handoff to GitLab has not been recorded. Until it
is, retain the current Linear coordination mechanism for that slot. Replace
it only when an explicit GitLab coordination issue records:

1. The real migration owner and GitLab account.
2. Exclusive slot ownership and whether it is free or occupied. If occupied,
   record the applied commit, ordered SQL versions and checksums.
3. Outstanding candidate/blocker state, receipt links and the retiring Linear
   record. An independent reviewer verifies that no competing slot remains.

A free slot is valid; do not require applying a migration to prove a handoff.
Do not create extra migration issues under MR 01 to manufacture this evidence.
Once verified, update the owning runbook to point to the single GitLab record.
This changes coordination only, not migration permissions, apply order, target
guards, compatibility checks or receipts.

Keep legacy GYM identifiers, source links and decision artifacts. Missing
Linear-only artifacts are bounded follow-up gaps for the affected work;
never invent their contents or claim a complete archive migration. Bulk
import and live label/board changes are separately scoped.

## Offline template walkthrough

Use example descriptions, not dummy remote issues or MRs. For a feature that
adds an optional emergency contact:

- Outcome: a manager saves and reloads the member's emergency contact.
- Owner and reviewer: name actual people before implementation; reviewer
  differs from author. Placeholders do not count as assignments.
- Acceptance: save/reload works, older members with no value still work, and
  a manager from another gym cannot read or change it.
- Dependencies and risk: list actual dependencies; identify nullable SQL,
  Drizzle mapping and old/new API compatibility effects.
- Evidence: record exact candidate SHA, complete applicable CircleCI results,
  independent review, migration ownership/checksums/receipt when applicable,
  local acceptance and any hosted acceptance still pending.
- MR link: `Refs #<real-iid>` while hosted acceptance remains required. Mark
  the issue open; do not infer acceptance from merge or a green CI job.
- Recovery: name the owner, previous compatible application and forward SQL
  correction limits. Application rollback does not undo SQL.

For MR 01, the completion boundary is the merged documentation change plus
its documentation acceptance evidence. Record link checks, preserved policy
markers, this offline walkthrough and independent review in its MR. This
requires no additional remote issue and certifies no live DEV/PROD delivery.
