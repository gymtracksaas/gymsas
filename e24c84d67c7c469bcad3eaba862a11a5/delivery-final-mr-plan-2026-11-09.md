# Gymtrack final delivery MR plan

Date: 2026-11-09.
Status: implementation plan. Operational activation is conditional on the proofs below.
Source baseline: develop at `a23dab522060be2fd0547952e84f85bbb34ab6e3`, as recorded locally. Refresh before implementation.

This is the execution plan for [proposal v4](./delivery-review-proposal-v4-2026-11-09.md). It incorporates the findings in the [agent-readiness review](./delivery-v4-implementation-readiness-review-2026-11-09.md) and replaces the earlier eight-package summary with smaller MRs. The detailed [implementation checklist](./delivery-v4-implementation-checklist-2026-11-09.md) remains supporting context. For MR order and the clarified contracts, use this document. For a conflict involving an unaddressed safety requirement, stop and resolve it rather than silently choosing the easier text.

The independent review scored v4 design 9/10 and its earlier agent instructions 8/10. This updated execution plan has not been independently rescored. It defines proposed contracts explicitly; it does not claim these contracts are already implemented or provider settings verified.

## 1. Fixed decisions

- Feature branches start from develop. Reviewed MRs integrate into develop. Main receives reviewed production candidates through release MRs.
- CircleCI remains the validator. GitLab owns app source, issues and reviews. The separate existing GitHub repository remains the initial config source.
- Separate Supabase DEV and PROD projects. No feature pipeline writes either hosted schema. No paid Supabase branching or mandatory local developer Docker.
- SQL migrations are the only schema history. Drizzle maps and queries that schema. Keep existing checksums, catalogs, roles, target guards and staged-cutover protection.
- Target shared DEV delivery happens after merge and protected CI. The current manual premerge procedure remains authoritative until an exclusive supervised cutover retires it.
- One trusted publisher coordinates app, config, migrations and routing. No independent publisher may bypass its holds.
- Independent final-revision review remains required. PROD additionally requires three authorized human agreements on the exact release digest.
- Keep small parallel CI jobs initially. Optimize after measuring. UI/UX implementation remains a separate workstream.

A merge, successful SQL, deployment and feature acceptance are separate events. Record them separately. No workflow proves every possible defect absent.

## 2. How to execute this plan

Create one GitLab parent issue and child issues for the MRs below. Give each a real owner, dependencies and the listed acceptance evidence. Use real issue numbers in branches; the MR numbers below are sequence labels, not GitLab IDs.

There are 13 planned app MRs, one coordinated config-repo PR, and an optional optimization MR. If a package grows too large to review, split it while preserving its interfaces and activation restrictions. Do not combine unfinished authority-bearing packages into a single delivery rewrite.

Implementation branches normally target develop. Policy deployment to `ops/delivery-policy` is a separate reviewed installation of approved controller files and dependencies, not an automatic copy of arbitrary develop code. State lives on `ops/delivery-state`. Those branches must be excluded from ordinary app workflows. Their approved contents and update permissions are recorded before use.

During construction, use the existing authorized review/merge process. New merge and publishing routes remain disabled. Bootstrap service-setting changes require a named owner and recorded evidence. Once the new route is activated, ordinary merges/publication use it exclusively. Do not require an unfinished controller to merge its own prerequisites.

### Baseline gate before MR work

- [ ] Record app/config refs and owning develop guidance.
- [ ] Inventory existing manual candidates, staged cutovers, service permissions, publisher routes and outstanding operations.
- [ ] Name app, database, config, CI and release owners.
- [ ] Record unknowns rather than guessing credentials, targets or service capabilities.

Source inventory is sufficient to start docs and pure tests. Unverified PROD details block PROD activation, not unrelated safe implementation.

## 3. Ordered MR list

| Order | Title | Depends on | Authority after merge |
| --- | --- | --- | --- |
| 01 | Clarify task, review and delivery instructions | Baseline source inventory | Existing process only |
| 02 | Reject invalid explicit database boundaries | Baseline source inventory | Existing process only |
| 03 | Specify controller input, evidence and lifecycle contracts | 01 | No new execution authority |
| 04 | Collect complete exact-revision CI and review evidence | 03 | Read-only collection only |
| 05 | Isolate trusted controller execution and dependencies | 03 | Restricted rehearsal only |
| 06 | Add atomic state and persistent lifecycle holds | 03, 05 | Test state transitions only |
| 07 | Add controlled fast-forward merge adapter | 04, 06 | Disabled outside rehearsal |
| 08 | Adapt existing migration helpers to explicit trusted inputs | 02, 03, 05 | Disposable tests only |
| 09 | Add prepared-output and app/config publishing adapters | 05, 06, 08 | Disposable rehearsals only |
| 10 | Coordinate config submissions and publisher handoff | 03, 06, 09, config PR | No independent new live writer |
| 11 | Prove full delivery and failure recovery | 07–10 | Still no routine live operation |
| 12 | Perform supervised DEV cutover and publish the live runbook | 11 and owner authorization | One pilot, then routine DEV after acceptance |
| 13 | Complete PROD, first-release baseline and hotfix recovery | Accepted DEV and all relevant proofs | PROD stays off until its activation gate |
| 14 | Reduce measured CI waste | Stable route and measurements | Optional reviewed optimization |

This is the review/merge order. Independent pure tests and drafts may overlap. Authority activation follows dependency proof, not calendar pressure.

## MR 01. Clarify task, review and delivery instructions

### Change

Keep AGENTS short and link REVIEW.md and the delivery runbook. Add GitLab issue templates and improve `.gitlab/merge_request_templates/Default.md`. Update the relevant `docs/agents/*` guidance without duplicating the full runbook.

Issues capture outcome, owner, acceptance criteria, failure/permission cases, dependencies and evidence. Use a small type/area/priority/status label set, a weekly milestone and matching board columns. Confirm supported GitLab behavior before depending on scoped-label exclusivity.

Preserve legacy GYM IDs and Linear-only decisions before retiring Linear coordination. Keep historical links where they explain a decision. `Closes #iid` is appropriate only if merge satisfies the issue's finish boundary. Features awaiting hosted acceptance stay open.

REVIEW.md requires defects with file/line, triggering scenario, impact and evidence. Authors fix or explain substantive findings. Avoid unrelated cleanup and repeated old findings. After three automated rounds, ask a human to reconsider scope/design. SQL, authorization, payments, CI and delivery changes receive relevant human scrutiny.

### Validate and finish

- [ ] Walk one sample issue through its MR and evidence fields.
- [ ] Check local links and contradictory active guidance.
- [ ] Mark the new postmerge route as proposed until MR 12. Keep the currently operative manual migration procedure clear.
- [ ] Independent review confirms an agent can identify the outcome, owner and acceptance boundary.

Stop if changing instructions would authorize an unimplemented publisher. This MR does not activate delivery.

## MR 02. Reject invalid explicit database boundaries

### Change

Fix the known-boundary handling in `scripts/db/verify-state.mjs`. Distinguish an omitted boundary, which uses normal full-history behavior, from a supplied invalid/empty/unknown value. Preserve catalog and immutable-history enforcement.

### Validate and finish

- [ ] Focused tests cover first, intermediate and latest known boundaries, unknown values and an explicitly empty value.
- [ ] Invalid input fails before a writable database session.
- [ ] Existing full-history verification behavior remains covered.
- [ ] No historical SQL or catalog is rewritten to make a test pass.

Run the narrow test first, then the existing required final hosted checks. Stop if the fix would weaken prefix or catalog checks.

## MR 03. Specify controller input, evidence and lifecycle contracts

### Change

Add versioned schemas, fixture examples and pure validators for the contracts in sections 4–7 below. Put executable schemas/tests beside controller helpers and a short explanation in the runbook. Routine module names belong to the implementer.

Owners supply authorized identities and target evidence. Agents must not invent them. Document an absent value as an activation blocker. Specify which inputs are immutable policy, authorized candidate data or fresh service observations.

### Validate and finish

- [ ] Complete and invalid evidence fixtures have explicit expected decisions.
- [ ] Digest tests show equivalent payloads hash identically and each sealed input change alters the digest.
- [ ] Ordinary, config-only, release, hotfix and reconciliation operations have defined allowed transitions.
- [ ] Approved helper roots and candidate data roots are distinct in tests.
- [ ] An independent reviewer accepts the authorization and lifecycle contracts before adapters implement them.

No tokens, live triggers, protected merges or database writes in this MR.

## MR 04. Collect complete exact-revision CI and review evidence

### Change

Build a read-only service collector around `scripts/ci/circleci-evidence.mjs`. Extend its normalized input to include selected workflow-instance and job identities. Fetch evidence from CircleCI/GitLab rather than trusting candidate-generated JSON.

Preserve the current required pilot and protected job sets. At the recorded baseline they contain seven and six jobs. A no-op validation gate alone is insufficient. Check approved executed CI configuration identity as well as source SHA.

### Validate and finish

- [ ] Reject mixed workflow jobs, wrong project/ref/SHA, incomplete pagination, failed/skipped jobs and unknown configuration.
- [ ] Reject bot, self, unauthorized, edited/deleted or revoked approval evidence as defined below.
- [ ] A fresh candidate push invalidates older review evidence.
- [ ] Controlled read-only service fixtures/rehearsal demonstrate one accepted and one rejected case.

No merge or publishing credentials. Unsupported service evidence means deny authority, not fill missing fields from assumptions.

## MR 05. Isolate trusted controller execution and dependencies

### Change

Prepare the reviewed `ops/delivery-policy` contents, pinned tool/dependency closure and fresh privileged execution entry. Use actual account restrictions, not YAML claims alone. Application install/build/test jobs do not share writable files, dependency directories, credentials or surviving processes with privileged jobs.

Give evidence reads, merge, config decryption, SQL and hosting operations separate narrow credential environments. Replace inherited environments in relevant `trusted-process.mjs`/subprocess paths with allowlists. Strip candidate PATH and executable overrides. Never resolve privileged PostgreSQL clients through candidate app dependencies.

### Validate and finish

- [ ] Candidate requests for authority fail under effective CircleCI restrictions, including override and rerun paths.
- [ ] Candidate package hooks/background processes cannot read authority or replace helpers.
- [ ] Changing candidate node_modules cannot change privileged execution.
- [ ] Logs/artifacts contain no secrets.
- [ ] Approved controller SHA, dependency lock and entry-configuration identity are recorded.

If account-level restrictions are unsupported, unattended execution stays disabled. An owner-run alternative must prove equivalent isolation and use the same controller/state. Merely exporting secrets after candidate code ran under the same user is insufficient.

## MR 06. Add atomic state and persistent lifecycle holds

### Change

Implement a pure state-transition module and the protected state-branch adapter. Use exact-parent ordinary fast-forward pushes. Persist operation intent, attempt/hold identity, phase and observed external results. No credentials or business data in state.

Use the contracts in section 6. Integration, release and hotfix/reconciliation ownership must survive crashes. No timeout automatically clears a blocker. Include a deliberate reconciliation operation with recorded owner evidence.

### Validate and finish

- [ ] Sibling claims, delayed claims, cross-environment conflicts and stale-worker completion cannot both gain authority.
- [ ] A lost push response is reconciled by fetching exact committed state before any external write.
- [ ] Unknown schema versions and illegal transitions deny operation.
- [ ] State outage blocks the next mutation.
- [ ] Hotfix success retains its reconciliation obligation and only nominated reconciliation work is allowed.

Use disposable approved refs for integration tests. Do not grant live publishing merely because state tests pass.

## MR 07. Add controlled fast-forward merge adapter

### Change

Acquire an integration hold before requesting a merge. Recheck final evidence, source SHA and target. Merge without squash or implicit rebase. Confirm resulting develop equals the approved candidate. Persist ambiguous outcomes and retain the hold through protected CI and delivery.

Prepare strict protected-branch settings and document the exclusive normal merge route. Apply live restrictions in the controlled activation sequence, not before a working authorized route exists. Administrator emergency action remains recorded and audited.

### Validate and finish

- [ ] Source changes and divergent target movement reject the merge.
- [ ] Ambiguous merge responses are inspected before retry.
- [ ] Kill after merge and restart. A second integration remains blocked.
- [ ] Red protected CI cannot proceed to DEV delivery.
- [ ] Squash, implicit rebase and direct ordinary pushes are denied in a controlled permission rehearsal.

Until MR 12, the adapter is disabled outside approved rehearsal. Feature coding and validation can continue while an integration hold exists.

## MR 08. Adapt existing migration helpers to explicit trusted inputs

### Change

Adapt `apply-migrations.mjs`, `apply-steps.mjs`, `verify-state.mjs`, `write-context.mjs`, current-head checks and privileged imports/subprocesses to the approved execution/data layout. Add explicit CircleCI-controller authority. Do not spoof legacy GitLab variables.

Preserve `check-history.mjs`, target checks, migration manifest/checksums, catalogs, advisory execution lock, prefix verification and protected staged-cutover routes. Inventory every relative input and privileged dependency, not just the first postgres import.

Add missing clean-replay, existing-data upgrade, SQL/Drizzle query, runtime-role and tenant-denial cases. Prove old/new application overlap for affected migrations. Include workers and older clients when affected. Test the full pending PROD prefix range.

### Validate and finish

- [ ] Distinct approved-helper and candidate-data fixtures exercise the intended SQL/catalogs.
- [ ] Altered candidate helpers, paths or dependency packages cannot replace approved execution.
- [ ] Wrong identity/root/hash/prefix fails before a writable session.
- [ ] Wrong target, changed applied SQL, unknown drift and incompatible app/schema pairs fail.
- [ ] Per-migration concurrency protection, bounded locks/backfills and restart behavior are reviewed.

An optional column can preserve older readers. An immediate column rename may break them. Expand, migrate consumers, then clean up later. The advisory migration lock does not stop business writers. Generic apply must still reject unsupported staged cutovers such as the existing protected route around `20261019180000`.

## MR 09. Add prepared-output and publishing adapters

### Change

Add narrow adapters for preparation, config, SQL execution, API/web publication, stable routing and smoke. Record identity and intent before external mutation. Keep provider calls behind testable interfaces.

Prepare target-specific output before SQL. Offline artifacts are preferred. A staged generated deployment URL may already execute an API, even without the stable alias. No preauthorization writable runtime, workers, schedules or external business side effects are allowed.

If provider protection is unavailable, create the runtime after authorization using the prepared approved output. Prove the provider can preserve that output identity. Rebuilding or resolving mutable config creates new evidence and requires applicable renewed approval before further writes/publication.

### Validate and finish

- [ ] Generated and branch URLs cannot make unauthorized writes during preparation.
- [ ] Late preparation completion cannot publish or route itself.
- [ ] Config-only delivery binds the current app/schema tuple.
- [ ] Partial API/web/config outcomes are recorded individually.
- [ ] Stable-URL smoke verifies actual versions, authentication and representative business behavior.

Use disposable targets until MR 12. If required provider behavior cannot be proved, leave that adapter disabled and record the capability gap.

## MR 10. Coordinate config submissions and publisher handoff

### Change

Add the app-side authenticated request adapter and a coordinated config-repo PR. Pin config requests to the actual repository/SHA, target and expected current app/schema tuple. Only owner-approved config sources can submit requests; a request is not authority to execute candidate scripts.

The config PR replaces independent sync/redeploy with submission to the common publisher. Prepare a drain/disable/denial procedure for old config workflows and provider automatic publication. Keep the existing source host initially; do not mix an unnecessary repository migration into delivery work.

### Validate and finish

- [ ] Reject unauthenticated, wrong-repository, mutable-ref, stale-base and conflicting-hold requests.
- [ ] Prove request origin using supported service identity or an owner-controlled narrowly scoped credential, configured by the owner. Never trust a claimed repository field alone.
- [ ] Config-only changes run relevant validation and invalidate affected acceptance.
- [ ] Both repo owners approve the coordinated handoff and its failure procedure.
- [ ] Old-route denial checks are ready for cutover.

The actual live request authentication mechanism and service identities must be named in reviewed policy before enabling requests. Unsupported mechanisms block activation. The app MR alone cannot prove config-repo or Vercel settings changed.

## MR 11. Prove full delivery and failure recovery

### Change

Connect the disabled adapters into end-to-end rehearsals. Add release-pipeline self-tests to ordinary validation where inexpensive. Collect observed state and cleanup evidence from controlled tests.

### Required proof

- [ ] Candidate code cannot obtain authority or replace trusted execution.
- [ ] Merge then crash leaves the integration blocked after restart.
- [ ] Failed protected CI produces no migration/publication.
- [ ] SQL success then crash is discovered without blind replay.
- [ ] API success/web failure records actual versions and supports compatible recovery.
- [ ] Accepted provider operation with lost response remains unknown until reconciled.
- [ ] Late/stale workers cannot publish or clear newer attempts.
- [ ] State outage stops subsequent mutation.
- [ ] Prepared URLs/workers cannot write before authorization.
- [ ] Revoked approval or changed digest blocks the next privileged phase.
- [ ] Hotfix crash before reconciliation blocks unrelated work but allows nominated reconciliation.
- [ ] Failed pilot cannot reactivate old publishing while new operations may still mutate.

Independent review checks actual observations, not only mocked success assertions. No production data. Passing this MR permits requesting a supervised DEV pilot, not routine activation.

## MR 12. Perform supervised DEV cutover

### Change

Publish the exact owner-run cutover and recovery procedure, retire premerge authorization at the handoff, and update active AGENTS/runbook/MR guidance. Reconcile existing candidates first. Keep staged-cutover exceptions explicit.

### Exclusive handoff order

1. Owner acquires a maintenance hold and names the single pilot candidate and run.
2. Stop accepting old/manual/config/provider write requests. Drain or reconcile every outstanding operation.
3. Inspect DEV identity, SQL history/catalog, config, deployments and routing. Reconcile applied-but-unmerged work.
4. Disable old write and auto-publishing routes. Prove they now deny new writes. Preserve only the exclusive documented recovery authority.
5. Install and verify the reviewed policy/state restrictions and nominate the new controller for one supervised pilot.
6. Run that pilot through exact candidate review, merge, protected CI, preparation, target checks, authorized SQL, deployment and smoke.
7. Owner accepts the identified DEV behavior. Persist proof and release the maintenance hold into routine DEV operation.

A pilot failure retains its hold and disables successors. Inspect actual state and outstanding requests. Restoring the old route is a separate exclusive owner-recorded reconciliation, allowed only after proving the new worker/provider requests can no longer mutate. Never leave both publishers active.

### Validate and finish

- [ ] Emergency-contact example saves/reloads, preserves older members and denies another gym access.
- [ ] Receipt connects issue/MR, app/config/policy identities, CI, SQL checksums, deployments and smoke/acceptance.
- [ ] A controlled partial failure and compatible recovery have been demonstrated.
- [ ] No competing publisher or unresolved manual candidate remains.
- [ ] Operator can distinguish pilot permission from routine DEV activation.

Operational evidence is linked in the MR after the authorized pilot. If proof is pending, keep the activation issue open even if the supporting code/documentation MR merges.

## MR 13. Complete PROD and hotfix/recovery support

### Change

Implement sealed-release agreement checks, normal release orchestration and the exceptional hotfix/reconciliation path. Add first-PROD baseline and recovery runbooks. Reuse pure existing helpers after adapting them to the complete contract; do not enable the inactive legacy GitLab coordinator by flags.

### First-PROD baseline

Record actual deployed app/config/schema, or establish that PROD is empty. Identify the total intended release delta, Auth/Storage/external service prerequisites, disabled/incomplete features and first-user/bootstrap procedure. The owner accepts launch scope and chosen behavior evidence. A small DEV pilot alone does not certify the whole accumulated product.

### Normal release order

1. Acquire a persistent release hold against the accepted DEV tuple. Pause integration and conflicting DEV publication; feature work/CI continue.
2. Prepare PROD-specific output without unauthorized runtime invocation. Record its exact inputs and identity.
3. Promote frozen C to main through reviewed fast-forward MR. Complete protected CI at C.
4. Seal the final release payload and collect three distinct human agreements on its digest.
5. Recheck approval, target/history, prepared output and recovery evidence at privileged boundaries.
6. Reserve PROD, apply the exact authorized SQL range, publish prepared output and verify stable runtime.
7. Persist success or a blocking partial outcome. Tag the actual successful revision. Clear the ordinary release hold only after success or recorded reconciliation.

### Validate and finish

- [ ] Actual PROD identity, creator/role contract, credentials and provider routing are verified.
- [ ] Full pending SQL upgrade and app compatibility are rehearsed from actual PROD prefix.
- [ ] Backup restore and compatible app recovery are demonstrated. Owner records acceptable data loss and recovery time.
- [ ] Recovery covers post-backup writes, Auth, Storage objects, credentials and external integrations. Free-tier backup capability is verified, not assumed.
- [ ] Wrong identity, red CI, missing/revoked agreement, changed digest or unknown drift blocks further action.
- [ ] App-only hotfix and failed-prior-release variants pass section 6's crash/reconciliation proof.

PROD stays disabled until all prerequisites pass and its owner authorizes activation. If this MR becomes too large, split release contracts, hotfix logic and operational proof into reviewed dependent MRs. Do not shrink the required proof to preserve the count of 13.

## MR 14. Optional measured optimization

Keep current parallel jobs and small database runner initially. Cancel stale unprivileged feature runs, never mutating delivery. Keep package caches separated by trust. Untrusted cached executable output cannot enter privileged execution.

Measure p50/p95 feedback, credits, review rounds, escaped defects, delivery/recovery time. Add docs-only selection first if it saves worthwhile work. Unknown paths, dependencies, SQL, shared contracts and CI/controller changes widen validation. Version the applicability policy and update evidence validation before allowing justified skips.

Finish only with before/after measurements and tests proving failed change detection widens checks. Do not copy T3's desktop/mobile pipelines, extra shards, custom cache or paid runners without a measured need.

## 4. Approval and CI evidence contract

These are proposed initial protocol choices. MR 03 must implement and review them explicitly before adapters rely on them.

### Human authority

Policy names numeric GitLab user IDs allowed to review, release and reconcile. Owners provide these IDs and verify they are human accounts. Bots never satisfy a human slot. MR review requires an active reviewer distinct from the MR author. A policy change to reviewer authority is independently reviewed and versioned.

For exact-revision review, use a fresh plain MR note with exactly `review-approve <40-hex-source-sha>` or `review-revoke <40-hex-source-sha>`. Keep authenticated native MR approval active as well. These explicit notes bind the SHA; do not infer the reviewed SHA from today's MR head. Authoritative record is the API-returned note author/ID/body/timestamps, not a comment supplied by the candidate.

For release agreements, retain exact notes `release-approve <64-hex-digest>` and `release-revoke <64-hex-digest>` on the designated release MR. Require the three distinct configured authorized developers. Each approval is a new unedited note. A fresh note is required after revocation. No automatic agent resolution creates approval.

For each authorized user and exact subject, order valid notes by server note ID. The latest relevant action controls. Collect all pages. Edited approval notes do not count. Persist previously observed evidence IDs/content hashes and revocation/invalidation barriers. Deleting/editing an observed active approval or revocation denies authorization until a fresh valid approval newer than that barrier is observed. Never fall back to an older approval when evidence disappears. An unseen deleted approval cannot grant permission. Recheck current evidence before privileged operations; API error or ambiguous history denies permission.

All unresolved resolvable MR discussions block merge initially. Native nonresolvable comments are not parsed as automatic findings. The reviewer must record any unresolved substantive concern as a resolvable thread or withhold/revoke approval. The author explains false positives in the thread; resolving it alone does not replace independent approval. No new revision inherits an older SHA approval.

### CircleCI execution identity

Normalized evidence contains schemaVersion, project identity, ref, app SHA, pipeline ID, workflow name, workflow instance ID, executed config digest, approved job-set version, and every required job's service ID/name/status/association. Preserve read timestamps and source API references in the evidence record.

The controller chooses one execution explicitly. Never mix jobs across workflows or pipelines. Initially require a complete successful full workflow execution; partial reruns cannot supply a union of green jobs. A full rerun is a new selected execution and needs a complete record. Any required superseding validation already started for that same candidate must be terminal and accepted or explicitly superseded by a complete successful execution; do not authorize while a relevant latest run remains failed/unknown/in flight. Define service ordering from service-provided execution identity/timestamps, not job-name guessing.

Verify source/ref/pipeline associations, full pagination, terminal success and actual approved config identity. Missing configuration provenance or ambiguous association denies authority. No-op gate success proves only that gate ran. Document any service limitations during MR 04 and leave unsupported authority disabled.

## 5. Sealed release payload contract

Use schemaVersion 1, operation kind, target identity, exact app/config/policy SHAs, tool/dependency/configuration digests, observed schema prefix/catalog identity, ordered authorized SQL versions/checksums, prepared artifact/deployment IDs, target build-input/config identities, opaque secret-version references, DEV acceptance or hotfix evidence references, CI/review references, compatibility/recovery evidence and owner ID.

Required evidence refs must include immutable content digests and authenticated service identities where applicable. URLs alone are insufficient. Mutable state such as actual routing and applied prefix is rechecked separately at execution.

Serialize a validated JSON object as UTF-8 with keys sorted recursively, arrays in their defined order, no insignificant whitespace, finite safe integers only, no floating point, undefined, duplicate keys or implicit defaults. Optional fields are explicitly null in the schema. Hash those bytes with SHA-256. Fixtures define exact bytes and expected digests. Reject unknown fields/versions initially.

Agreements, changing attempt phases and timestamps of subsequent checks reference the digest. They are outside the sealed payload so recording an approval does not recursively change what it approves. Changed sealed inputs require a new digest and fresh agreements. Fresh observations can invalidate a release without changing its payload, for example unexpected schema drift or revoked approval.

## 6. State and exceptional operation contract

State includes schemaVersion, active attempts per target, published tuples, lifecycle hold, reconciliation obligation and immutable receipt references. Each attempt has ID, operation kind, owner/run, expected previous tuple, payload digest, phase, intended operations and observed results. Initial operation kinds are dev-integration, config-only, prod-release, app-only-hotfix and dev-reconciliation. Unknown kinds deny operation.

The store reads branch tip S, creates a commit whose sole parent is S, and pushes that exact commit normally. No force, merge or rebase. A rejected or ambiguous push requires rereading all state and reevaluating authorization. Only one sibling claim can win. Every transition checks attempt/hold ownership. No timeout clears state. Commit changed state and its receipt atomically.

Normal attempt phases are reserved, prepared, mutating, verifying and succeeded. Failed/unknown/nonterminal attempts block successors until owner reconciliation. Durable intent precedes every external mutation, including provider/config mutations during preparation. Provider requests with unknown results must be inspected before repetition.

An integration hold covers merge, protected CI and DEV delivery. An ordinary release hold covers freeze, preparation, main CI, agreements and PROD result. Unrelated publication cannot run under another operation's hold.

### Hotfix and reconciliation

An app-only hotfix is an explicit exception to ordinary DEV-accepted-candidate promotion. It requires the observed PROD runtime/schema tuple, reviewed tests against that schema, empty SQL range, compatible prepared output and all three agreements. It is not represented as ordinary DEV acceptance.

Before hotfix authority, an owner must reconcile or stop outstanding workers/provider requests. If a failed normal release owns the hold, record an explicit transfer of that hold to the nominated hotfix ID with observed external state. No second conflicting claim or generic bypass.

On hotfix PROD success, atomically retain a reconciliation obligation. It names the current main hotfix SHA and, when prepared, the exact reconciliation MR/candidate. Unrelated integration and normal promotion remain blocked. Only the nominated reviewed main-to-develop reconciliation, its protected CI, DEV delivery and owner acceptance are allowed under the same obligation identity. Completing those proofs clears the obligation. Changing its nominated candidate requires a recorded owner transition and fresh applicable checks.

Rehearse P deployed, P,A,B on DEV and undeployed C on main. Branch H from current main, repair necessary runtime behavior while retaining immutable SQL. Test H against actual prefix P and required expanded schema. Publish no SQL. Crash before reconciliation. After restart, unrelated work remains blocked while nominated reconciliation can complete. Repeat with A/B already applied by a failed earlier attempt.

New out-of-order SQL hotfixes remain unsupported. Use containment, compatible app recovery or writer suspension while designing a canonical reviewed forward release. Do not weaken prefix guards.

## 7. Trusted helper and candidate data contract

Use three explicit roots in fresh execution: read-only approved executable root, read-only candidate data root, and approved tool/dependency root. Use a separate private output/work directory. No executable import resolves through candidate dependencies. Candidate scripts/hooks are never executed by the privileged entry.

The invocation identifies app/config/policy SHAs, approved root hashes, target-contract digest and attempt/hold identity. Candidate data includes approved SQL, migration manifest, canonical catalogs and relevant app/config inputs. Policy owns executable helpers and authority rules. Target registry/creator contracts from the approved candidate are data that must additionally match owner-approved policy identities/digests and fresh target observations; candidate changes alone cannot redirect authority.

Pass paths/identities explicitly through the helper adapter. Resolve current-app-candidate checks against the app identity and protected service ref, not policy checkout HEAD. Inventory every privileged import, subprocess and path read before implementation is complete. Reject symlink/path traversal and unexpected files where inputs cross roots. Never execute candidate helper copies to recreate the old layout.

Proof uses different candidate and policy fixtures. Candidate SQL/catalog changes are actually inspected; candidate helper/node_modules changes cannot affect the executed code. Wrong identities fail before opening a writable SQL session. Preserve the existing guarded SQL execution sequence rather than building another migration engine.

## 8. Evidence and stop conditions for every MR

Every MR records its exact revision, bounded outcome, affected paths/settings, tests and results, negative proof, remaining unknowns and independent review. Run focused local checks first. Complete the required hosted validation for its final revision. Use existing root scripts and database fixtures rather than duplicate test runners.

No unattended merge/schema/config/hosting authority before the corresponding permission, isolation and crash proofs. Stop if target identity is unknown, live history/catalog differs unexpectedly, an earlier operation may still mutate, approvals are missing/revoked, output identity changes or state cannot be read/written reliably.

Application rollback and database recovery are different operations. Prefer compatible app recovery with additive SQL retained. Correct SQL with a new reviewed migration. Never rewrite applied files or blindly replay ambiguous SQL. Incidents/reverts create a named follow-up that adds a reproducer, test or structural guard for the missed failure. Record which check should have caught it.

## 9. Source and validation record

The plan uses the user-confirmed decisions preserved in the [checkpoint](./workflow-checkpoint-2026-11-09.md), [v4](./delivery-review-proposal-v4-2026-11-09.md), the [full checklist](./delivery-v4-implementation-checklist-2026-11-09.md) and the [independent readiness review](./delivery-v4-implementation-readiness-review-2026-11-09.md).

Theo and the Claude team support demonstrated behavior, concise review instructions, bounded review loops and owner accountability. The supplied detailed T3 audit supports exercised-candidate promotion, release self-tests, safe cancellation and measured optimization. Those sources do not establish our service capabilities or authorize copying unrelated product infrastructure. Full supplied attachment links and official mechanism references remain in v4/checklist.

This document closes the review's instruction gaps through explicit proposed evidence protocols, input ownership, hotfix transitions, exclusive pilot sequencing and first-PROD-baseline requirements. Those choices need normal implementation review and operational proof. Do not claim independent certification of this new text.

Created outside the repository. Document checks cover section/MR presence, local links, fenced blocks and terminology. No application tests, repository edits, service-setting changes, migrations or deployments were performed to create this plan.
