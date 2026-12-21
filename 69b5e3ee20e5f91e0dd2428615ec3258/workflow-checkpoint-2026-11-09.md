# Gymtrack workflow checkpoint

Date: 2026-11-09

This records the discussion and agreed direction. It does not activate delivery, authorize a merge or database write, or prove that the proposed controls exist. Stored outside the application repository as requested.

## 1. Confirmed direction

- Application source and task tracking belong in GitLab `trackgym101/gymsas`.
- Developers start short-lived feature branches from updated `develop` and open MRs into `develop`.
- `develop` integrates work and supplies shared DEV releases.
- `main` is protected and receives reviewed production release MRs. No direct developer pushes.
- Use two separate Supabase projects: shared DEV and PROD. Per-feature hosted database branches are not assumed.
- CircleCI remains the application validation runner.
- Versioned SQL under `supabase/migrations/` is the only schema history. Drizzle maps and queries that schema.
- Target workflow: feature/MR validation never changes shared database schema. After merge, an authorized serialized delivery process updates DEV.
- Production is a separately approved release of an identified candidate, not an automatic consequence of DEV integration.
- Reuse existing migration checks, catalogs, checksums, locks and receipts.
- Keep project instructions concise. Separate review criteria from delivery procedures.
- Demonstrate behavior, independently review changes, and keep a named owner after release.

The latest human clarification establishes this branch model. Earlier main-only guidance and earlier premerge migration proposals conflict with it. Reconcile the actual guidance and implementation before activation; do not combine the two models.

## 2. What was observed

Repository snapshot inspected during this discussion:

- `develop`: `a23dab522060be2fd0547952e84f85bbb34ab6e3`
- `main`: `29babd297032896ab84c34c31721219a64e5f37e`
- At that snapshot, main was 627 commits behind develop. This is historical context, not a current release approval.
- Remote heads were checked. Inspection used `origin/develop` objects; the root checkout remained on main.
- No application files, provider settings or databases were changed during the analysis.
- Live branch protection, CI service settings, project readiness, deployed revisions and database state were not audited.

| Area | Existing source evidence | Gap or limit |
|---|---|---|
| CircleCI | Parallel web, API unit, API HTTP, delivery and PostgreSQL validation; feature candidate catalog generator | Declared jobs do not prove current hosted CI outcomes |
| Integration CI | Protected-branch validation for develop/main | Candidate CI tests the source commit, not a hypothetical merge result |
| Review | Independent exact-commit review documented | Manual policy; no operational approval controller found |
| CI evidence | `scripts/ci/circleci-evidence.mjs` validates complete job sets and approval identity | Callers found in tests, not a live merge controller |
| Database | Disposable PostgreSQL acceptance and many integration tests | Verify each new feature's upgrade, data and compatibility coverage |
| Migration safety | Target/history/catalog checks, checksums, guarded apply, locks, receipts | Current runbook uses manual premerge DEV application |
| App delivery | Retained scripts and delivery documentation | Active CircleCI app delivery jobs absent; native GitLab jobs disabled on develop |
| Config delivery | App docs identify GitHub `trackgym101/-gymsas-config` as active config source | Its live activation was not checked; coordinate config redeployments with app delivery |
| Browser verification | Existing browser infrastructure | Not wired into active CircleCI validation as an end-to-end acceptance path |
| Security analysis | Sonar diagnostic tooling | Not proof of an active analysis producer or blocking security review |
| GitLab planning | MR template and branch conventions | Issue templates, workflow labels and Linear cutover need definition/implementation |
| Production | Retained procedure and machinery | Active PROD delivery remains disabled; requires review and rehearsal |

## 3. End-to-end delivery checklist

Unchecked items below are gates to implement or verify for each change. They are not claims that the repo currently enforces them.

### A. Define the issue in GitLab

Where: GitLab issue. Owner: person requesting/owning the outcome.

- [ ] Describe the user problem and expected behavior.
- [ ] Name an accountable owner.
- [ ] Specify acceptance criteria, permissions, failure states and recovery behavior.
- [ ] Identify dependencies, SQL/config changes and unresolved product decisions.
- [ ] State whether completion means merged code, accepted DEV behavior or accepted PROD behavior.
- [ ] Assign a weekly milestone and a small set of type, area, priority and state labels.

Move active tracking from Linear to GitLab. Preserve legacy GYM references and required design decisions. The migration source/export and exact labels still need agreement. Do not assume live GitLab has no existing configuration.

### B. Implement on a feature branch

Where: developer machine. Owner: developer.

- [ ] Start from updated develop and preserve unrelated work.
- [ ] Trace screen, API caller, authorization, query, SQL and response behavior.
- [ ] Include all affected reads, writes, callers and tests.
- [ ] Use focused local checks and demonstrate the changed behavior.
- [ ] If SQL changes, add a new migration, corresponding Drizzle mapping and reviewed catalog/checksum registration.
- [ ] Preserve tenant isolation and restricted runtime credentials.
- [ ] Keep secrets out of source, logs and artifacts.

### C. Validate the MR candidate

Where: CircleCI. Owner: CI configuration maintainer and change author.

- [ ] Validate the final source commit with the complete required job set.
- [ ] Run lint, types, relevant tests and builds.
- [ ] Run real PostgreSQL acceptance separately from ordinary application checks.
- [ ] Check historical migration bytes and catalogs for unauthorized edits.
- [ ] For changed SQL, prove fresh installation and upgrade from the integration baseline with representative existing rows.
- [ ] Exercise actual changed API/Drizzle queries using restricted runtime permissions.
- [ ] Test cross-tenant denial, constraints, grants and RLS where affected.
- [ ] Test relevant previous application compatibility with the upgraded schema.
- [ ] Add targeted browser checks for the changed journey where appropriate.
- [ ] Give candidate validation no deployment or migration credentials.

Temporary PostgreSQL is not a copy of hosted DEV. It recreates committed schema within the test setup's coverage and uses synthetic data. It does not fully reproduce Supabase Auth, Storage or hosted settings. Never describe isolated CI as hosted acceptance.

### D. Review and decide merge readiness

Where: GitLab MR and independent review session. Owner: author plus independent reviewer.

- [ ] Confirm the issue's intended outcome and surrounding callers.
- [ ] Check authorization, tenant boundaries, financial/calendar logic and SQL compatibility as relevant.
- [ ] Require each defect finding to identify code, trigger and consequence.
- [ ] Fix findings or explain rejection. Track safe out-of-scope work separately.
- [ ] Keep optional cleanup separate from blocking defects.
- [ ] Renew relevant CI and independent review after candidate changes.
- [ ] Verify complete current CircleCI evidence, not a green badge alone.
- [ ] Respect protected branches and human approval requirements.

Use one focused independent review as the normal starting point. Add specialist/security depth for sensitive changes. Do not require a model council for every MR or count bot approval as human approval. After three unsuccessful review rounds, escalate and reconsider the approach. Unresolved serious defects still block merging.

GitLab Free approvals are not equivalent to technically enforced required approval rules. Define the trusted merge route and verify actual protections. A future evidence collector must use authoritative service data and must not let candidate code redefine its own required checks or access privileged tokens.

### E. Integrate into develop

Where: GitLab merge and CircleCI protected workflow. Owner: authorized merger.

- [ ] Account for target-branch changes that invalidate candidate evidence.
- [ ] Merge through the authorized route.
- [ ] Run protected validation on the actual merged commit.
- [ ] Do not release a failed integrated revision.
- [ ] Coordinate conflicting merges until adequate premerge integration protection exists.

A candidate pass and a merged-commit pass prove different things. Postmerge validation detects integration failures after they land; it is not equivalent to a merge queue.

### F. Prepare and deliver DEV

Where: trusted protected delivery workflow, Supabase DEV and hosting provider. Owner: delivery/environment owner.

- [ ] Pin the application SHA, config SHA and ordered SQL versions/checksums.
- [ ] Prepare target-correct builds/deployments before mutating the database. Preparation must not prematurely publish or depend on unavailable new schema.
- [ ] Verify required configuration and compatible web/API versions.
- [ ] Acquire shared environment coordination covering application and config delivery.
- [ ] Check actual DEV identity, applied history and schema/security catalog. Stop on unexplained drift.
- [ ] Apply only pending reviewed SQL with guarded credentials and locks.
- [ ] Verify database state and preserve a durable secret-free receipt.
- [ ] Publish the pinned compatible application revision.
- [ ] Run hosted smoke and record actual deployment identifiers.
- [ ] Reject stale runs that could overwrite newer releases.
- [ ] Prevent independent provider/config auto-publishing from bypassing the gate.
- [ ] Record partial failures and block later delivery until reconciled.

The old API remains active during migration. Old and new application versions may overlap during deployment. Prefer additive changes and later cleanup; otherwise require a reviewed maintenance procedure.

No SQL change means no migration to apply, but application/database acceptance and deployment coordination still apply.

### G. Accept DEV behavior

Where: shared DEV. Owner: feature owner and environment owner for hosted operations.

- [ ] Perform the issue's user journey against the deployed candidate.
- [ ] Check failure paths, denied access and relevant existing behavior.
- [ ] Check mobile/accessibility/visual behavior for affected UI.
- [ ] Use owned synthetic fixtures and coordinate destructive testing.
- [ ] Record acceptance against the exact app/config revision and schema state.

Local web/API connected to DEV proves local integration. It is distinct from hosted acceptance. Shared DEV is also preproduction acceptance and has no per-developer schema/Auth isolation.

### H. Approve and release PROD

Where: reviewed release MR into main and protected manual PROD workflow. Owner: release owner and required human approvers.

- [ ] Pin the accepted release. Prevent subsequent develop changes from silently entering it.
- [ ] Use a short release freeze or a release branch if development must continue. Choose the mechanism before implementation.
- [ ] Validate the production merge result and map it to the accepted candidate.
- [ ] Record the exact app/config SHAs, migration range and three developer agreements required by the existing production policy.
- [ ] Verify separate PROD credentials, target, history, schema and relevant existing-data preconditions.
- [ ] Prepare PROD-specific builds. Do not blindly promote DEV artifacts containing DEV public environment values.
- [ ] Verify recovery readiness and backups appropriate to the migration risk.
- [ ] Apply the same approved SQL bytes, deploy the approved application and run hosted acceptance.
- [ ] Record the release receipt and assign post-release ownership.

DEV success does not prove every PROD row satisfies a new constraint. Preflight data checks are necessary for relevant changes. Keep PROD inactive until prerequisites and a rehearsal pass.

## 4. Traceability and recovery

Preserve one evidence chain:

Issue → MR → reviewed commit → CI pipeline/jobs → SQL versions/checksums → apply receipt → merged commit → deployed app/config revisions → acceptance result.

Receipts record target identifiers, operator, timestamps, before/after verification, last successful step and deployment IDs. Keep credentials and customer data out. Preserve receipts durably with access control instead of relying only on an overwritten ignored local file.

- [ ] Define behavior for migration success followed by deployment failure.
- [ ] Define behavior for one application deployment succeeding while another fails.
- [ ] Inspect actual state after cancellation/disconnection before retrying.
- [ ] Make retries recognize completed work; do not blindly replay SQL.
- [ ] Restore a previous application only when compatible with the current schema.
- [ ] Correct applied SQL with reviewed forward migrations. Never rewrite applied files or fake rollback by editing history.
- [ ] Maintain encrypted off-site backups with explicit scope and test restoration.
- [ ] Cover required data, roles and Storage objects; database backups do not contain Storage file objects.
- [ ] Account for legitimate writes that a full restore would discard.
- [ ] Use incidents and escaped defects to improve tests, code structure or reviewer instructions.

## 5. Example: member emergency contact

1. Issue defines who can read/edit it, optionality, older members, denied access and save errors.
2. MR adds optional SQL column, Drizzle mapping, API/UI reads and writes, and tests.
3. CI builds the old schema, inserts older synthetic members, upgrades and checks real queries and tenant denial.
4. Reviewer verifies outcome, SQL safety and evidence. Developer addresses real findings.
5. MR merges into develop; protected CI validates that integrated commit.
6. Authorized DEV delivery checks live state, applies the exact SQL and publishes the prepared compatible application.
7. Owner saves, reloads, edits/removes the contact, tests an older member and checks cross-gym denial on DEV.
8. Release pins that accepted candidate for reviewed promotion to main and separate PROD delivery.
9. If the new application fails, restore a compatible application revision and retain the additive column. Data damage requires a specific repair/restore plan.

## 6. What to keep from Theo and the Claude team

- Give agents runnable verification and require actual results.
- Use independent review to challenge assumptions and missing behavior.
- Have authors assess feedback rather than blindly implement every suggestion.
- Prefer structural fixes, static checks and regression tests for recurring mistakes.
- Scale review depth with consequence. Auth, tenancy, SQL, payments, CI/config and release changes deserve special attention.
- Cap review loops, deduplicate findings and focus later passes on changed code.
- Keep people responsible for product direction, usability, architecture, sensitive changes and shipping decisions.
- Keep releases small and recovery practical.
- Measure escaped defects, recovery difficulty, review rounds and time spent waiting. Do not optimize only for output volume.

Not adopted: zero-human merges, mandatory multi-model voting, nightly whole-repo review, or a numerical risk score. The sources describe useful practices, not a guarantee that copying them eliminates incidents.

## 7. Implementation checkpoints

- [ ] Reconcile branch/environment guidance with the confirmed develop/main model.
- [ ] Define GitLab issue templates, labels, weekly milestones and Linear migration mapping.
- [ ] Reduce AGENTS duplication; add concise REVIEW.md and simplify MR evidence fields.
- [ ] Connect the existing CI evidence validator to an authoritative trusted decision path.
- [ ] Audit and fill targeted upgrade, Drizzle query, compatibility and browser coverage.
- [ ] Implement serialized DEV delivery and coordinate app/config publishing.
- [ ] Cut over from manual premerge DEV SQL to postmerge guarded delivery. Reconcile any already-applied unmerged SQL before switching. Retire the old path after successful rehearsal.
- [ ] Rehearse failed CI blocking release, a successful pinned release and partial-failure recovery.
- [ ] Establish durable receipt storage and verified backup/restore procedures.
- [ ] Plan the first PROD baseline separately given main/develop divergence.
- [ ] Review and rehearse protected PROD release before activation.

Exact labels, receipt storage, release-freeze versus release-branch choice, live service readiness and deployment implementation remain open implementation details.

## 8. Other weekly scope still open

- Full UI/UX update remains a requested workstream. Personas, priority journeys, visual direction and acceptance scope still need definition.
- Minimal agent guidance, separate review guidance and delivery documentation are part of the requested weekly work.
- This checkpoint does not claim that those changes have been implemented or that feature work belongs on the old main scaffold.

## 9. Source pointers

Repository references use the inspected develop commit:

- [CircleCI configuration](https://gitlab.com/trackgym101/gymsas/-/blob/a23dab522060be2fd0547952e84f85bbb34ab6e3/.circleci/config.yml)
- [CI evidence validator](https://gitlab.com/trackgym101/gymsas/-/blob/a23dab522060be2fd0547952e84f85bbb34ab6e3/scripts/ci/circleci-evidence.mjs)
- [Shipping guide](https://gitlab.com/trackgym101/gymsas/-/blob/a23dab522060be2fd0547952e84f85bbb34ab6e3/docs/agents/git-ci-shipping.md)
- [Delivery status and ordering](https://gitlab.com/trackgym101/gymsas/-/blob/a23dab522060be2fd0547952e84f85bbb34ab6e3/docs/simple-delivery.md)
- [Existing migration procedure](https://gitlab.com/trackgym101/gymsas/-/blob/a23dab522060be2fd0547952e84f85bbb34ab6e3/docs/database-migrations.md)
- [Claude team article supplied in the discussion](https://claude.dev/blog/solving-code-review-at-anthropic/)
- [Theo video and supplied transcript](https://www.youtube.com/watch?v=TFCDWrEBaFM)
- [Supabase deployment options](https://supabase.com/docs/guides/deployment)
- [Supabase migration workflow](https://supabase.com/docs/guides/deployment/database-migrations)
- [Supabase backup scope](https://supabase.com/docs/guides/platform/backups)
- [Drizzle command responsibilities](https://orm.drizzle.team/docs/kit-overview)
- [GitLab approvals and tier limits](https://docs.gitlab.com/user/project/merge_requests/approvals/)

These links were consulted during the discussion. This document is a planning checkpoint, not live provider verification or authorization to execute its checklist.
