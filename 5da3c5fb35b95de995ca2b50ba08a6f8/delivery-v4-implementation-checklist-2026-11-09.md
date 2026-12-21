# Gymtrack v4 implementation checklist

Date: 2026-11-09.
Status: proposed work, not an activated delivery procedure.
Base: `origin/develop` at `a23dab522060be2fd0547952e84f85bbb34ab6e3`.

This document translates [proposal v4](./delivery-review-proposal-v4-2026-11-09.md) into ordered changes and acceptance checks. It uses the confirmed decisions in the discussion and the [checkpoint](./workflow-checkpoint-2026-11-09.md). V3 received an independent design score of 8.5/10. V4 incorporates its remaining findings and has not been independently rescored. A design score does not certify an implementation.

No repository or provider changes are authorized by the existence of this checklist. Each operational change must meet the checks below before activation. All boxes start unchecked. Existing helpers are reusable code, not proof that the complete workflow works.

## 1. The workflow we are building

```text
GitLab issue with acceptance criteria
  -> feature branch from develop
  -> focused local verification and demonstrated behavior
  -> complete candidate CircleCI checks and independent final-revision review
  -> controlled fast-forward merge into develop
  -> protected-branch CircleCI checks
  -> one DEV publisher prepares output, checks DB, migrates, deploys and smokes
  -> owner accepts the identified DEV deployment
  -> short release freeze and pinned candidate
  -> reviewed fast-forward release MR into main and protected CI
  -> three agreements on the sealed PROD release
  -> one PROD publisher migrates, deploys, verifies and records the result
```

Develop is integration and DEV. Main contains reviewed production candidates. Main moving does not prove that PROD was deployed. The recorded successful release identifies what PROD actually runs. Direct developer pushes to either protected application branch are prohibited in the target workflow.

We have two Supabase projects, DEV and PROD. Feature MRs never change either hosted schema. Disposable PostgreSQL in CI validates committed schema and synthetic data. Hosted delivery checks the actual target separately.

Confidence comes from several checks with different jobs. Tests establish selected behavior. Review checks intent and overlooked failures. Protected CI checks the integrated revision. Hosted acceptance checks Supabase and deployed behavior. Recovery limits the damage from defects that escape them. None proves the absence of every possible defect.

## 2. What exists and what we need to add

| Area | Existing develop baseline | Required change |
| --- | --- | --- |
| Application | Real Next.js/NestJS application, Drizzle, web/API tests | Keep it; add tests for demonstrated gaps |
| CI | Parallel web, API unit, API HTTP, delivery and PostgreSQL validation | Connect full authoritative evidence to merge and delivery decisions |
| Evidence | `scripts/ci/circleci-evidence.mjs` validates workflow/job sets and approval inputs | Fetch and authenticate service evidence operationally |
| Database | SQL manifest, checksums, catalogs, target checks, advisory execution lock | Explicit CircleCI authority, upgrade/compatibility coverage and postmerge delivery |
| Current DEV migration | Manual premerge procedure and one applied-but-unmerged candidate | Reconcile existing work, then retire this procedure at controlled cutover |
| Delivery | Legacy coordinator and pure agreement/manifest helpers | One trusted app/config publisher with durable state and isolated credentials |
| Config | Separate GitHub config source documented | Coordinate its workflow and disable competing environment publishing |
| Guidance | Existing task/review conventions and MR template | Short entry guidance, REVIEW.md, updated runbook and GitLab issue templates |
| PROD | Registry and creator prerequisites not verified in recorded develop source | Verify target, permissions, release evidence and recovery before activation |

These are source findings. Live GitLab permissions, CircleCI restrictions, Vercel routing, current database state and config activation remain unverified. Refresh them in step 0. Do not use the old main scaffold reports as the product baseline.

## 3. Work order and ownership

The steps are work packages, not promises of one MR each. Split a package if that makes review and proof clearer. Every MR should leave its affected path verifiable. Keep new authority disabled until the dependent proof is complete.

| Step | Work | Where | Dependency | Accountable role |
| --- | --- | --- | --- | --- |
| 0 | Record actual baseline | Repo and service settings | First | Delivery owner with service admins |
| 1 | GitLab planning and concise guidance | App repo and GitLab | 0 | Task owner |
| 2 | Required evidence and bounded review | App repo and CircleCI/GitLab APIs | 0 | CI owner and independent reviewer |
| 3 | Trusted controller and isolated execution | Control branch and restricted execution settings | 0 | Delivery/security owner |
| 4 | Atomic durable state and lifecycle holds | Protected state branch | 3 | Delivery owner |
| 5 | Controlled merge route | GitLab and controller | 2–4 | Maintainer |
| 6 | Database safety and authority adaptation | Existing database helpers/tests | 0, 3 | Database owner |
| 7 | Prepared output and coordinated publisher | Controller, hosting and config repo | 3, 4, 6 | App/config owners |
| 8 | Crash and denial rehearsals | Disposable targets and controlled service tests | 5–7 | Owner plus independent verifier |
| 9 | Controlled DEV cutover | Shared DEV | 8 | Delivery/database owners |
| 10 | Feature acceptance and release record | DEV and GitLab evidence | 9 | Feature/release owner |
| 11 | PROD activation and normal release | Main, PROD and hosting | 10 and recovery proof | Release owner and three approvers |
| 12 | Hotfix and recovery rehearsal | Disposable rehearsal, then authorized operations | 6–8, before routine PROD use | Incident/release owner |
| 13 | Measured optimization | CircleCI | Stable correctness baseline | CI owner |

Name actual people on the GitLab issues before the work starts. Review, merge authorization, production authorization and hosted acceptance are different responsibilities.

## Step 0. Establish the actual starting point

### Changes and investigation

- [ ] Refresh develop and record the app/config revisions used for implementation.
- [ ] Read develop's owning AGENTS and runbooks. Resolve conflicts with old main guidance in the planned changes.
- [ ] Inventory effective branch protection, merge methods, token scopes, CircleCI execution restrictions and hosting publication routes.
- [ ] List every actor able to write schema, sync config, create writable deployments or switch stable routing.
- [ ] Inspect DEV and PROD identities, applied migration history, catalog/roles, current deployments and outstanding operations without printing secrets.
- [ ] Identify staged cutovers and applied-but-unmerged DEV candidates. Do not assume they are pending or completed.
- [ ] Confirm who controls the config repository and whether its delivery workflow is active.

### What makes this valid

The baseline record links the inspected settings and observations, with timestamp, target and owner. It distinguishes source assertions from live evidence. Unknown PROD identity or recovery leaves PROD disabled. An unknown publisher blocks automated cutover until accounted for.

Deliverable: one baseline issue with a secret-free evidence table. No schema changes during inventory.

## Step 1. Make tasks and instructions usable

### Changes

- [ ] Add GitLab issue templates for feature, bug and workflow work. Include outcome, acceptance, owner, dependencies, risk and evidence.
- [ ] Define a small project label set covering type, area, priority and status. Record available GitLab capabilities before assuming scoped-label exclusivity.
- [ ] Use a weekly milestone and a board whose columns match the documented issue states.
- [ ] Preserve GYM identifiers, source links and Linear-only decisions before retiring active Linear coordination.
- [ ] Keep the documented branch format with real GitLab issue numbers. Do not invent ticket IDs.
- [ ] Update `.gitlab/merge_request_templates/Default.md` with issue linkage, tested SHA, risk, review, SQL effects, acceptance and recovery evidence.
- [ ] Use `Closes #<iid>` only when merge satisfies that issue. Delivery implementation issues or feature issues still awaiting hosted acceptance must remain open until their stated finish boundary.
- [ ] Keep root/app AGENTS short. Link REVIEW.md and the delivery runbook rather than duplicating operational instructions.
- [ ] Update `docs/agents/*`, `docs/simple-delivery.md` and migration documentation where they conflict with the activated procedure.

### What makes this valid

Walk one example issue into an MR. A second person can identify what must work, who owns it and where evidence belongs. Search active guidance for Linear migration-slot instructions and contradictory branch/delivery rules. Preserve historical references when they explain past decisions.

UI/UX remains a separate issue stream. This work does not define its design or acceptance criteria.

## Step 2. Connect real CI evidence and independent review

### Changes

- [ ] Reuse `scripts/ci/circleci-evidence.mjs`; add a trusted collector that queries CircleCI and GitLab.
- [ ] Bind evidence to project, pipeline, workflow, ref, source SHA, approved CI configuration and complete required job set.
- [ ] Initially require all seven feature pilot jobs and six protected workflow jobs at this baseline. Update this contract deliberately if CI changes.
- [ ] Require independent review and authenticated approval of the final source revision.
- [ ] Add REVIEW.md with bug-focused findings: file/line, triggering scenario, impact and supporting evidence.
- [ ] Cover authorization, tenancy, payment behavior, SQL compatibility and CI/delivery changes according to affected risk.
- [ ] Fix or explain substantive findings. After three automatic review rounds, stop and reconsider with a human. Later passes focus on changed code and unresolved findings.
- [ ] Treat Sonar or other advisory tools according to their verified integration. Do not count an unexplained green external status as required validation.

### What makes this valid

Focused tests reject wrong project/ref/SHA, missing/skipped/failed jobs, stale or self-approval, unresolved blocking findings and changed unapproved CI configuration. Candidate-provided JSON cannot substitute for service evidence. A green no-op gate alone cannot authorize merge.

Demonstrate one valid candidate and one deliberately incomplete candidate through the collector. Record the actual decision and reason. New commits require refreshed applicable CI and review.

## Step 3. Establish trusted execution and credential boundaries

### Changes

- [ ] Create the reviewed `ops/delivery-policy` control branch and pin its approved controller/configuration revision.
- [ ] Restrict policy changes to reviewed owner-authorized updates; prohibit force pushes.
- [ ] Keep ordinary feature/develop/main validation free of migration, merge, decrypt and publishing credentials.
- [ ] Use fresh privileged jobs with approved dependencies and tools. Installation/build/test jobs must not share writable workspaces, processes or credential files with them.
- [ ] Move privileged SQL client resolution away from candidate `apps/api/node_modules` into controller-owned pinned dependencies.
- [ ] Replace inherited command environments with allowlists. Remove candidate PATH entries and executable overrides such as NODE_OPTIONS and BASH_ENV.
- [ ] Give each operation only its needed target credentials. Do not import config scripts with all publisher secrets.
- [ ] Prove effective CircleCI context restrictions, including branch/configuration identity, reruns and override paths.

### What makes this valid

A candidate job asking for delivery authority is denied. Candidate hooks, altered packages and surviving background processes cannot read credentials or replace trusted helpers. An app dependency update cannot change the privileged SQL client. Logs and artifacts contain no secrets.

If the connected service cannot enforce the restrictions, unattended delivery stays disabled. An owner-run fallback uses the same pinned controller and enforced execution isolation. Running arbitrary candidate code and then exporting credentials under the same user is insufficient.

## Step 4. Persist state and holds before external operations

### Changes

- [ ] Bootstrap protected `ops/delivery-state` while writers are disabled. Keep secret-free DEV, PROD, lifecycle holds and receipts on this branch.
- [ ] Implement a transition from observed tip S by creating a commit whose sole parent is S, then pushing that exact commit without force.
- [ ] On conflict, fetch, reread state and recompute permission. Never rebase a losing claim onto the winner.
- [ ] Bind transitions to active attempt and hold IDs. An old worker cannot complete or clear a later attempt.
- [ ] Record operation intent before external mutation, then observed results and provider operation IDs.
- [ ] Persist integration holds across merge, protected CI and DEV delivery.
- [ ] Persist release holds across accepted-DEV freeze, preparation, main CI, agreements and PROD outcome.
- [ ] Block successors after crashes, unknown results or partial failures. Do not clear holds by timeout.
- [ ] Reject stale queued config/app requests that would restore an obsolete deployment tuple.

### What makes this valid

Two concurrent sibling claims cannot both win. Test delayed claims, cross-environment conflicts, lost push responses and stale-worker completion. A state outage stops the next mutation. DEV success cannot clear an unrelated release hold.

Recovery records actual external state and stops or reconciles the earlier worker/provider operation before clearing its blocker. GitLab file-update last_commit_id is not the reservation mechanism. A SQL advisory lock covers SQL execution only.

## Step 5. Make merging preserve the reviewed candidate

### Changes

- [ ] Configure strict fast-forward merging, prohibit squash and implicit automatic rebase, and deny ordinary direct protected pushes.
- [ ] Restrict normal protected merges to the trusted route. Document administrator emergency authority and audit it.
- [ ] Acquire an integration hold before requesting merge.
- [ ] Recheck final source SHA, target state, complete CI and independent review. Invoke merge for that source revision.
- [ ] Verify the resulting develop SHA equals the approved candidate.
- [ ] Retain the hold while protected CI and delivery run. Feature coding and feature CI can continue.

### What makes this valid

Tests and a controlled GitLab rehearsal reject source changes, divergent target advances, unauthorized merge methods and incomplete evidence. An ambiguous merge response is reconciled from GitLab before retrying. Kill the controller after merge and confirm a second integration remains blocked after restart.

Protected CI must pass before any DEV migration or publication. Source-branch CI alone cannot authorize delivery.

## Step 6. Extend database verification without replacing the migration system

### Changes

- [ ] Keep `supabase/migrations/` as the only SQL history, with immutable registered checksums and canonical catalogs.
- [ ] Reuse `check-history.mjs`, `verify-state.mjs`, `assert-target.mjs`, migration locking and the guarded apply sequence.
- [ ] Add explicit trusted CircleCI-controller authority to `write-context.mjs` and related guards. Do not impersonate old GitLab CI variables.
- [ ] Preserve exact-candidate/current-develop checks during the integration hold.
- [ ] Fix and test unknown explicit-prefix boundary handling before using it for hotfix authority.
- [ ] Cover clean replay and upgrade from the actual recorded previous schema prefix using synthetic existing data.
- [ ] Test Drizzle mappings and real queries against SQL, runtime-role permissions and cross-tenant denial.
- [ ] Check the previous app against expanded schema and the new app against required schema. Include older browser clients and workers where affected.
- [ ] Test the full pending PROD range, not only the newest DEV migration.
- [ ] Review concurrent business writes, lock/statement limits, backfill restart behavior and staged cutover requirements per migration.

### What makes this valid

A changed applied file, wrong target, unknown history, unexpected catalog or incompatible app/schema pair fails before publication. Upgrade tests preserve representative existing records and exercise changed constraints. A preflight query alone cannot prove protection against concurrent writes.

Disposable PostgreSQL does not duplicate hosted Supabase state, Auth, extensions, configuration or load. The publisher must inspect the live target later. Drizzle types passing compilation do not prove the live SQL agrees.

Use the existing protected staged procedure for migrations such as `20261019180000` when applicable. Generic apply must continue rejecting unsupported cutovers.

## Step 7. Build one prepared-output and publishing route

### Changes

- [ ] Add preparation, config, SQL, deployment/routing and smoke adapters to the trusted controller.
- [ ] Prepare exact target-specific API/web output before SQL, using approved input and artifact identities.
- [ ] Keep preparation free of shared runtime writes and external business side effects.
- [ ] Prefer offline artifacts without live writer credentials. If provider staging is used, prove every generated/branch URL is protected and workers/schedules/integrations cannot start unauthorized work.
- [ ] If that protection is unavailable, create the writable runtime only after authorization using the approved prepared output.
- [ ] Coordinate the separate config repository so it submits pinned requests to the same publisher.
- [ ] Disable competing config sync/redeploy and Vercel automatic stable publication before cutover.
- [ ] Apply config and switch API/web in a reviewed compatibility order. Do not assume their changes are atomic.
- [ ] Confirm provider deployment and routing APIs can preserve the approved artifact/config identity. A changed build requires renewed evidence and approvals.

### What makes this valid

A prepared deployment cannot write through its generated URL before authorization. Testing only the stable alias is insufficient. Late build completion cannot route itself. Config-only publication respects active holds and the current app/schema contract.

Record intermediate states such as SQL succeeded/API unchanged and API changed/web unchanged. The old application must remain compatible during migration and deployment overlap. Cross-repo changes need evidence from both owners; the app repo cannot enforce config settings by itself.

## Step 8. Prove failures before enabling authority

Run focused controller tests first, then controlled integration rehearsals with disposable resources. Use no production business data. Failure injection must inspect actual state, not merely assert that an exception occurred.

| Rehearsal | Required observed result |
| --- | --- |
| Candidate requests restricted credentials | Request denied; no credential disclosure |
| Two merge/delivery requests compete | One allowed operation, loser rereads state |
| Crash after merge before protected CI | Integration hold survives; second merge/config request blocks |
| Protected CI fails | No migration/deployment; hold remains until reconciliation |
| SQL succeeds and process dies | Applied history discoverable; later deliveries block; no blind replay |
| API switches and web fails | Receipt identifies both actual versions; compatible recovery works |
| Provider accepts request but response is lost | Outcome treated as unknown and reconciled before resubmission |
| Old worker completes late | It cannot change routing or clear a successor's state |
| State service is unavailable | Next mutation stops |
| Release freeze exists and DEV succeeds | Freeze remains; unrelated publishers stay blocked |
| Prepared generated URL or worker is invoked | No unauthorized runtime write |
| Approval is revoked or sealed input changes | Next privileged phase blocks |

Activation evidence names the test, inputs, observed state, cleanup and independent verifier. A passing unit suite is necessary for controller logic but does not establish actual service permissions or provider behavior.

## Step 9. Cut DEV over once, with one procedure

### Changes

- [ ] Reconcile existing applied-but-unmerged candidates, schema drift, manual receipts and staged cutovers.
- [ ] Disable the old premerge write authorization and competing publishers when the new route becomes authoritative.
- [ ] Update runbooks, scripts and MR template together. Do not publish conflicting premerge and postmerge instructions.
- [ ] Deliver a reviewed, small compatible feature through the complete route.

### Required delivery sequence

1. Merge the reviewed candidate under its integration hold.
2. Complete protected CI for that exact revision.
3. Reserve the DEV attempt and prepare verified DEV output/config.
4. Check actual target identity, history, catalog and roles.
5. Acquire the SQL execution lock and apply only authorized pending migrations.
6. Verify database state, publish pinned config/app output and switch routing.
7. Smoke stable URLs, authentication, changed business behavior and actual deployed versions.
8. Persist success and clear the integration hold. Preserve feature acceptance as a separate recorded requirement.

### What makes this valid

Use the emergency-contact example. Add an optional member field in SQL, update Drizzle/API/UI, preserve older members, save and reload the value, and deny another gym access. Record commit, config, migration checksums, deployments and behavior evidence.

Demonstrate compatible app rollback and recovery from one controlled partial failure. If any phase is unknown, stop and reconcile. Do not keep merging ahead of a broken integration.

## Step 10. Make acceptance and release identity explicit

### Changes

- [ ] Record owner acceptance against an exact DEV app/config/deployment tuple.
- [ ] Keep the issue open when required hosted acceptance is incomplete.
- [ ] Add a sealed release record covering app/config/policy SHAs, approved CI configuration, target, observed schema prefix, authorized SQL/checksums/catalogs, build inputs, immutable output, opaque secret versions, acceptance and recovery evidence.
- [ ] Acquire a persistent release hold against that accepted tuple before freezing integration/publication.
- [ ] Prepare and test PROD-specific output without preauthorization runtime writes.
- [ ] Define invalidation rules for changed source, config, SQL, policy, output, acceptance conditions or live database preconditions.

### What makes this valid

A's DEV acceptance cannot certify later candidate B. Changing a sealed input produces a different digest and requires affected validation and fresh agreements. Next.js PROD public build values point to PROD, not embedded DEV endpoints. A receipt can trace the issue through review, CI, SQL and deployed behavior without revealing secret values.

The freeze pauses integration and conflicting publication. Feature work and feature CI continue. A prolonged freeze goes to its named owner; time alone never releases it.

## Step 11. Activate PROD only after prerequisites pass

### Changes

- [ ] Verify PROD registry identity, creator/role prerequisites, separate migration/runtime credentials and provider mapping.
- [ ] Rehearse the full pending SQL range from the observed PROD prefix. Treat initial bootstrap as a deliberate migration event.
- [ ] Prove backup restoration and app recovery before unattended PROD writes. Record acceptable data loss and recovery time with the owner.
- [ ] Review a fast-forward release MR from frozen develop C to main without rewriting C.
- [ ] Require protected CI at C and three distinct authorized developer agreements on the final release digest.
- [ ] Recheck approvals and sealed inputs at privileged phase boundaries.
- [ ] Reserve PROD, migrate, publish approved output, verify stable runtime and record success or blocking partial state.
- [ ] Tag the actual successful release revision. Clear the release hold only after success or recorded reconciliation.

### What makes this valid

Wrong target, missing creator contract, incomplete recovery proof, changed digest, revoked agreement or drift blocks further writes. GitLab Free's native interface is not assumed to enforce three agreements; the trusted controller verifies authenticated evidence.

A release test resolves its exact app/config/SQL/output identities. A red main pipeline cannot publish. A successful deployment without smoke/acceptance evidence is not a completed release.

Recovery proof covers data written since backup, Auth, Storage objects, credentials and external integrations. Do not assume the free plan provides the needed backup or point-in-time recovery capability.

## Step 12. Keep hotfixes compatible with prefix-only SQL history

### Changes

- [ ] Initially support app/config hotfixes with an empty authorized SQL range.
- [ ] Branch from current main so the reviewed hotfix can fast-forward. If main contains undeployed behavior, explicitly repair/revert that runtime behavior while keeping immutable SQL files.
- [ ] Test against the schema actually running in PROD and the expanded schema needed for reconciliation.
- [ ] Use strict known-prefix verification; do not call generic pending-migration apply for an empty-range hotfix.
- [ ] Keep the three PROD agreements and persistent holds.
- [ ] Review and validate reconciliation into develop before normal promotion resumes.

### Worked proof

PROD history is P. DEV history is P,A,B. An app-only hotfix H leaves PROD SQL at P. Its runtime works at P and at the necessary expanded schema. Later normal release applies A then B in order.

If an earlier failed attempt already applied A/B, inspect and use that actual prefix instead. Do not assume deployment failure means SQL failed.

A new SQL hotfix that creates P,H while DEV has P,A,B is unsupported by the initial prefix-only design. Contain the incident with compatible app recovery, feature disablement or writer suspension. Design and review canonical SQL reconciliation before executing it. Never disable the history guard to force the release through.

## Step 13. Optimize measured waste

### Changes

- [ ] Keep current parallel jobs and small database runner initially.
- [ ] Cancel superseded unprivileged feature validation. Never automatically cancel mutating delivery.
- [ ] Reuse safe package caches with trust separation. Do not reuse untrusted executable outputs in privileged jobs.
- [ ] Measure feedback p50/p95, credits, review rounds, escaped defects, delivery time and recovery time.
- [ ] Add docs-only selection first if worthwhile. Unknown paths, shared contracts, dependencies, SQL and CI/controller changes widen checks.
- [ ] Version applicability rules and update the evidence validator before allowing justified skipped jobs.
- [ ] Reuse output/evidence only when the complete relevant source, tool, dependency, config and trust identities match.

### What makes this valid

Compare the same workload before and after. A deliberately changed shared dependency runs the affected checks. Failed change detection runs the broader suite. Missing evidence never becomes a silent skip.

Do not add T3 desktop/mobile pipelines, eight-way server shards, custom remote cache or paid runners without a measured need. The existing medium database runner experiment did not justify its extra credits.

## 4. Required evidence attached to each implementation MR

- [ ] Exact changed revision and bounded outcome.
- [ ] Owning files and why the existing helpers were kept, adapted or retired.
- [ ] Narrow tests run, observed result and any broader required CI evidence.
- [ ] Relevant negative test showing the control rejects an unsafe case.
- [ ] Remaining unknowns and activation restrictions.
- [ ] Independent review of the final revision.
- [ ] For service changes, actual settings/behavior proof and recovery instructions.

Use existing root scripts where appropriate. `pnpm test:delivery` covers delivery/database/CI helper tests. `pnpm test:database` covers the isolated database path. Focused local test files come first. Required hosted workflows remain the merge gate. Do not run a full application suite merely to validate documentation.

Proposed new controller module names are implementation choices, not existing files. Favor a small set of testable modules for evidence collection, state transitions, merge, release identity and target adapters. Avoid duplicating migration logic already owned by scripts/db.

## 5. Completion gates

### Ready to enable DEV

- [ ] Steps 0–8 have evidence and independent review.
- [ ] Effective permissions and a single publisher are proved across app/config/hosting.
- [ ] Crash/partial-failure recovery works and no old candidate is unresolved.
- [ ] Manual premerge procedure is reconciled and retired at cutover.
- [ ] The first controlled DEV delivery and owner acceptance succeed.

### Ready to enable PROD

- [ ] DEV route is proved and the exact candidate has acceptance evidence.
- [ ] PROD target/creator/credentials and pending SQL rehearsal pass.
- [ ] Preparation cannot invoke unauthorized writers.
- [ ] Three agreements bind the final inputs and revocation checks work.
- [ ] Backup restoration, compatible app recovery and hotfix-prefix handling are rehearsed.
- [ ] Unknown/failed attempts block successors until reconciled.

### What completion does not mean

It does not mean every feature is bug-free or every UI journey is covered. Each issue still needs its own behavior and permission checks. The workflow makes evidence traceable, stops known unsafe transitions and gives an owner a tested recovery path.

## 6. Where each decision came from

| Source | Applied here | Limits |
| --- | --- | --- |
| User decisions throughout this discussion | Develop/DEV, main/PROD, two Supabase projects, GitLab tasks, concise guidance, external planning files | Confirmed direction; live activation still needs proof |
| Recorded develop source at the base SHA | Keep CircleCI split, SQL/Drizzle/catalog guards, current scripts and real app tests | Refresh source and services before implementation |
| [Theo transcript](/home/ubuntu/.t3/userdata/attachments/85c5194b-b1bd-45f6-a31a-10db83f8dd3e-07f5bd72-77a6-446d-8951-858414bdba8d-txt.txt) | Demonstrated behavior, author judgment, small changes and bounded review | Commentary partly discussing the same Claude article; no independent performance guarantee |
| Claude team article supplied in the discussion, [published version](https://claude.dev/blog/solving-code-review-at-anthropic/) | Layered checks, short reviewer instructions, risk-sensitive human review, ownership and incident learning | No adoption of zero-human merges or their results as our own |
| [User's detailed T3 audit](/home/ubuntu/.t3/userdata/attachments/85c5194b-b1bd-45f6-a31a-10db83f8dd3e-969999b6-cf5c-4b89-a669-a5308a9f3baa-md.md) | Promote exercised candidates, reusable setup, safe stale-run cancellation, release self-tests and measurement | Different product; no desktop/mobile/release-channel machinery copied |
| [V2 review](./delivery-review-proposal-v2-review-2026-11-09.md) | Trusted authority, durable failure handling, SQL/release/recovery constraints | Design review, not live certification |
| [V3 review](./delivery-review-proposal-v3-review-2026-11-09.md) and [v4](./delivery-review-proposal-v4-2026-11-09.md) | Atomic state ref updates, fresh privileged dependency closure, safe preparation, persistent lifecycle holds | V4 corrections still need implementation and proof |

Mechanism references retained from v4 are [Git push](https://git-scm.com/docs/git-push), [GitLab merge methods](https://docs.gitlab.com/user/project/merge_requests/methods/), [merge API](https://docs.gitlab.com/api/merge_requests/), [CircleCI contexts](https://circleci.com/docs/guides/security/contexts/), [Vercel generated URLs](https://vercel.com/docs/deployments/generated-urls), [Supabase backups](https://supabase.com/docs/guides/platform/backups) and [Next.js environment variables](https://nextjs.org/docs/app/guides/environment-variables). Recheck supported capabilities against actual account settings when implementing. This checklist does not report a fresh web or provider audit.

## 7. Verification of this document

This file was created outside the repository. V4 was reread and the recorded develop ref and owning path inventory were checked. Document checks verify headings, checklist structure, local links and unchanged repository status. No application tests, migrations, deployments, provider changes or new independent review were performed for this file.
