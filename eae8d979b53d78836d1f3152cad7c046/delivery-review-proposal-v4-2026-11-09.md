# Gymtrack delivery proposal v4, based on current develop

Date: 2026-11-09. Status: implementation proposal, not an activated delivery procedure.

## 1. What this revision fixes

Build on the application that exists on develop. Keep its parallel CircleCI checks, SQL migration history, Drizzle mappings, database catalogs, target guards and review conventions. Add the missing control between successful checks and external writes.

The v2 review scored the design 7.5/10. The v3 review raised it to 8.5/10 and called it implementable, with four remaining corrections. This revision replaces the state-update primitive, defines isolated privileged execution, prevents preparation from invoking live writers, and persists integration/release holds. These are targeted corrections to the same design. V4 has not received a new independent score. The design score and delivery implementation readiness remain separate.

The intended daily experience is simple:

1. Developer implements an issue on a feature branch and demonstrates the behavior.
2. CircleCI validates the candidate. An independent reviewer examines the final revision.
3. A controlled merge updates develop. Protected CI validates that revision.
4. One publisher prepares, migrates and deploys DEV, then records smoke results.
5. The owner accepts the identified DEV deployment.
6. A bounded release freeze pins that candidate. A reviewed MR promotes it to main.
7. Three recorded developer agreements authorize the prepared PROD release. The publisher delivers and verifies it.

Most complexity belongs in reusable tooling. Developers should not manually reconstruct this evidence on each MR. No workflow proves that every possible defect is absent.

## 2. Baseline and evidence

Fetched origin/develop during this revision. Its SHA remains `a23dab522060be2fd0547952e84f85bbb34ab6e3`. Source findings below refer to that revision. The working checkout was left unchanged. Current hosted databases, GitLab protections, CircleCI account restrictions, config workflow activation and Vercel behavior were not inspected.

Important corrections to older reports:

- Develop already documents feature branches into develop and reviewed production releases into main. Do not replace it with the old main-only Wave 0 model.
- Develop's environment registry records DEV as verified. PROD identity and its creator contract remain unverified. This is source evidence, not a fresh hosted database inspection.
- Develop has real web/API features, Drizzle, web tests and substantial SQL history. The initial main scaffold reports do not describe this baseline.
- Current database application is manual and premerge. Postmerge delivery is a proposed cutover, not existing behavior.
- The legacy app coordinator expects GitLab jobs and a historical GitLab config route. It cannot become an active CircleCI publisher by setting enable flags.

| Owning source on develop | Keep | Change needed |
| --- | --- | --- |
| `.circleci/config.yml` | Parallel web, API unit, API HTTP, delivery and disposable PostgreSQL jobs | Connect authoritative results to the controlled merge/delivery route |
| `scripts/ci/circleci-evidence.mjs` | Exact workflow/job sets and independent approval validation | Add trusted service evidence collection and approved configuration identity |
| `scripts/db/check-history.mjs`, manifest, catalogs | Immutable applied SQL, checksums and reviewed canonical catalogs | Test the actual pending upgrade and compatibility for each release |
| `verify-state.mjs`, `assert-target.mjs`, migration lock | Prefix history, catalog/role checks, separate target credentials, advisory execution lock | Explicit CircleCI controller authority and durable delivery state |
| `apply-migrations.mjs`, `apply-steps.mjs`, `write-context.mjs` | Existing migration operation sequence and narrow guards | Retire manual premerge writes at cutover; replace GitLab-specific context checks explicitly |
| `scripts/delivery/coordinator.mjs` | Selected pure manifest/agreement helpers after review | Replace inactive orchestration; do not import config scripts with all secrets |
| `docs/simple-delivery.md`, `docs/database-migrations.md` | Actual ownership and migration hazards | Publish one postmerge procedure when its implementation is proved |
| Root/app guidance and MR template | Existing independent review and evidence conventions | Short REVIEW.md and links; remove active Linear coordination references |

### Sources and what we take from them

- User decisions in this discussion establish develop/DEV, main/PROD, two Supabase projects, GitLab issues, SQL as sole history, and planning files outside the repo.
- [Checkpoint](./workflow-checkpoint-2026-11-09.md) and [v2](./delivery-review-proposal-v2-2026-11-09.md) preserve the previous agreements and fuller provenance. This revision supersedes conflicting recommendations in v2 and v3.
- [Full Theo transcript](/home/ubuntu/.t3/userdata/attachments/85c5194b-b1bd-45f6-a31a-10db83f8dd3e-07f5bd72-77a6-446d-8951-858414bdba8d-txt.txt) supports demonstrated behavior, author triage of review suggestions, small changes, early scope discussion and avoiding endless agent review. It discusses the Claude article; these are not independent measurements of its results.
- The user's full Claude article and six images, also [published here](https://claude.dev/blog/solving-code-review-at-anthropic/), support layered checks, concise reviewer instructions, risk-sensitive scrutiny, bounded review rounds, human ownership and learning from incidents. We do not copy their zero-human merge policy or claim their performance figures apply here.
- [Detailed T3 audit supplied by the user](/home/ubuntu/.t3/userdata/attachments/85c5194b-b1bd-45f6-a31a-10db83f8dd3e-969999b6-cf5c-4b89-a669-a5308a9f3baa-md.md), pinned to `4f0b74e190261c8233ae52af17b0fd1734e99e50`, takes precedence over the initial secondary reconstruction where they differ. Take exercised-candidate promotion, reusable setup, safe cancellation, release self-tests and measured optimization. Its eight server shards, desktop/mobile channels, signing and paid runners solve different needs.
- [V2 review](./delivery-review-proposal-v2-review-2026-11-09.md) identifies the original seven gaps. [V3 review](./delivery-review-proposal-v3-review-2026-11-09.md) confirms the improvements and identifies the four corrections incorporated here. These are design reviews, not operational certification.
- Official references supporting implementation mechanisms: [Git push fast-forward rules](https://git-scm.com/docs/git-push), [Vercel generated deployment URLs](https://vercel.com/docs/deployments/generated-urls), [GitLab merge settings](https://docs.gitlab.com/user/project/merge_requests/methods/), [merge API](https://docs.gitlab.com/api/merge_requests/#merge-a-merge-request), [repository file updates](https://docs.gitlab.com/api/repository_files/#update-a-file-in-a-repository), [CircleCI context restrictions](https://circleci.com/docs/guides/security/contexts/#expression-restrictions), [Supabase backups](https://supabase.com/docs/guides/platform/backups), and [Next.js environment variables](https://nextjs.org/docs/app/guides/environment-variables).

## 3. One controller and one publisher

Proposed implementation choice: keep CircleCI for validation and use one small Node controller for merge authorization and app/config delivery. Store its reviewed source and CircleCI entry configuration on a protected `ops/delivery-policy` branch. Candidate app/config SHAs are inputs, not the source of controller code.

This is a control branch, not another application integration branch. Developers continue using develop and main. Restrict changes to the controller branch to owner-approved MRs with independent review. Disallow force pushes. A controller policy update records an approved immutable SHA and CI configuration digest. Changes to required job definitions or privileged migration helpers require explicit policy approval before the controller accepts their new hashes. Application tests may evolve normally under independent review.

The controller collects CircleCI pipeline, workflow, job, project, revision and configuration evidence from the service. It collects GitLab MR source/target, discussions and authenticated approval evidence from GitLab. Candidate-provided JSON, green job names and a comment saying CI passed are insufficient.

CircleCI delivery contexts must be restricted to the control branch/configuration path, trusted project and supported execution conditions, including no SSH reruns or arbitrary configuration overrides. Ordinary feature, develop and main validation receive no migration, SOPS, merge or publishing credentials. Verify the effective restriction with a denied candidate-context request. A restriction written in YAML is not that proof. If the actual GitLab-connected account cannot enforce the separation, keep unattended delivery disabled and run the same pinned controller under the authorized owner until a supported restricted execution path is established. Do not broaden secret access as a workaround.

Separate command environments:

| Process | Allowed access |
| --- | --- |
| Dependency installation and app build | Pinned source/dependencies, target public build values; only genuinely required build credentials, explicitly reviewed |
| Evidence collector | Read-only GitLab/CircleCI access |
| Merge operation | Narrow merge authority; no database or SOPS credentials |
| Config decrypt/sync | Target config ciphertext and target-specific decrypt/provider access; no migration or merge token |
| SQL execution | Approved SQL/helpers and target migration credentials; no merge/SOPS token |
| App publish/routing | Prepared deployment IDs and target hosting authority |

Candidate installation, build and tests run in separate ephemeral jobs from privileged execution. There is no shared writable checkout, dependency directory, credential file, process namespace or surviving candidate process in the authority job. An owner-run controller must preserve equivalent enforced isolation; changing environment variables under the same user is insufficient. Pass only identified, verified artifacts/data across this boundary.

Each privileged job starts fresh from the approved policy revision with its own pinned tools and dependency lock identity. Approval covers the executable dependency closure, including imported packages, helper modules and subprocess tools. Do not resolve privileged `postgres` through candidate `apps/api/node_modules`, as current apply-migrations does. Adapt that helper to use approved controller-owned dependencies. Candidate SQL is deliberately authorized executable input; candidate package hooks and database client packages are not.

Use explicit environment allowlists and a trusted working directory. Strip executable overrides such as `NODE_OPTIONS`, `BASH_ENV` and candidate PATH entries. Existing `trusted-process.mjs` and migration subprocesses inherit process.env and need explicit adaptation. Do not import arbitrary config scripts or run installation hooks with delivery credentials. A single fresh privileged job may perform several narrow operations; this does not require one job per command. Prove that a candidate hook/background process cannot read authority or replace a later helper, and that an app dependency change cannot change privileged SQL tooling.

The existing GitHub config repository remains the config source initially. Its workflow submits a pinned config SHA to this publisher and stops independently syncing/redeploying that environment. Remove or restrict independent Vercel Git publishing and other write paths before activation. Config-only changes follow the same release state and target-specific tests. This requires a coordinated config-repo change; the app repo alone cannot enforce it.

## 4. Durable state before any write

Use a protected `ops/delivery-state` branch in the GitLab app project for secret-free JSON state. Exclude both control branches from ordinary feature validation triggers. Do not add release-state tables to the application database or buy another service.

Keep DEV, PROD and lifecycle-hold data on this one state branch. Bootstrap it while writers are disabled. Compute every transition from one observed branch tip S. Create the new state commit with S as its sole parent and push that exact commit normally, without force, rebase or merge. Git's fast-forward ref update permits only one of two sibling claims. Do not rely on Repository Files API `last_commit_id` as an atomic publisher reservation.

On rejection, fetch the new tip, reread all relevant state and reevaluate permission to transition. Never transplant a losing claim onto the winning commit. The same rule applies when the conflict concerns the other environment. On a lost response, fetch and establish whether this exact attempt/transition committed before any external mutation. Every later transition verifies the active attempt ID and lifecycle-hold ID. An old worker cannot update or clear a successor. Protect history against rewriting, deletion and other writers. A state commit atomically includes its changed hold/attempt data and receipt; it is the authoritative event record. Export release evidence through the team's backup procedure.

This single branch permits DEV, PROD and release-hold changes in one ref transition, avoiding multiple-lock acquisition order. State-transition code validates the whole invariant even when changing one environment. Test sibling claims and a deliberately delayed stale claim, stale-worker completion, cross-environment conflicts and lost responses before activation.

State includes attempt ID, owner/run ID, release digest, phase, intended operations, observed results and provider operation IDs. Record no credentials, user data or credential-bearing URLs.

Allowed sequence:

`idle -> reserved -> prepared -> mutating -> verifying -> succeeded`

Integration lifecycle is separate from the delivery attempt. Before invoking a merge, atomically acquire an integration hold recording candidate SHA, expected target SHA, MR and owner, then enter `merging -> awaiting-protected-CI -> delivering`. Other integration merges and conflicting DEV config/app deliveries stop while it exists. A failed, unknown or crashed merge keeps the hold. Resume from observed GitLab/CI state after restart rather than starting a second integration. Release it only after the corresponding successful delivery or an explicit recorded reconciliation.

A release hold is another persistent field, acquired atomically against the exact accepted DEV app/config/deployment tuple with no conflicting mutation or integration hold. It covers the full freeze through preparation, main CI, three agreements and PROD result. All integration merges and app/config publishers check it. The selected release's own operations carry that hold ID and are explicitly allowed; unrelated work is denied. A successful DEV delivery receipt does not clear a release hold. Only release success or owner-recorded reconciliation clears it, never timeout. Escalate a prolonged freeze to its named owner without automatic expiry.

Queued requests include the expected previously published tuple. A stale config request cannot restore its originally observed app version. Reevaluate it against the current app/schema or reject it. Intentional rollback is a separately approved operation.

`reserved`, `prepared`, `mutating`, `verifying`, failure and unknown outcomes all block a successor. Success clears the active attempt while preserving its receipt. The publisher durably records intended mutation before calling the external operation. A crash therefore leaves a blocker even if no failure handler runs. If state storage cannot be reached, stop before the next mutation.

Preparation has a separate invocation invariant. Before the authorized mutation phase, output cannot write to the shared runtime database or cause external side effects. Prefer artifact-only builds without live writable runtime credentials. A generated Vercel deployment URL may already execute the API even without a stable alias, so lack of alias is insufficient. If staging on the provider, prove all generated/branch URLs enforce the approved access barrier, candidate workers/schedules/integrations remain inactive, and preauthorization checks use disposable services or explicitly bounded read-only access. If that cannot be guaranteed with the actual provider plan, do not create an invokable deployment with live writer credentials before authorization. Build offline, then create the runtime deployment after authorization, preserving approved artifact identity.

Record durable intent for provider/config mutations performed during preparation as well. Production write smoke occurs after final authorization. Promotion selects approved output without rebuild or mutable config resolution. A rebuild or changed output creates new evidence and, before further authorized writes/publication, requires a new sealed identity and approvals. A late prepared deployment must neither route itself nor remain an unapproved writable endpoint. Test invocation at its generated URL and worker activation, not just alias settings.

Recovery requires an owner to inspect actual database history/catalog, app/config versions, routing and outstanding operations. Cancel or establish completion of the previous worker and provider requests before releasing the block. Time passing never clears it. A provider request accepted without a returned ID is an unknown operation to reconcile, not permission to resubmit blindly. Deployment creation must not automatically update the stable URL. Only the authoritative publisher can switch routing after prepared output is verified. Late build completion then cannot publish itself.

Persist failure boundaries such as SQL succeeded/API unchanged, API switched/web unchanged and routing switched/smoke failed. SQL advisory locking still prevents concurrent migration execution; it does not replace this state machine or stop business writers.

## 5. MR validation and review

Keep all currently required CircleCI jobs initially. Feature evidence requires all seven pilot jobs, including candidate-catalog. Protected evidence requires its six jobs. The no-op gate alone proves neither set ran.

Disposable PostgreSQL recreates the committed schema and synthetic data. It is not a copy of hosted Supabase DEV, Auth, extensions, configuration, live data volume or provider behavior. Use it for:

- Clean replay and the actual previous-prefix-to-candidate upgrade with representative existing data.
- SQL manifest/catalog agreement, constraints, runtime-role permissions and tenant isolation.
- Drizzle query/schema compatibility through real database-backed acceptance.
- Old application against expanded schema, and new application against the schema it requires. Include old browser sessions or background consumers when affected.

The release test uses PROD's recorded applied prefix through the candidate, not only develop's most recent migration. Hosted preflight later verifies that the recorded prefix still matches reality. Reuse existing database tests and add cases where coverage is missing.

The issue defines expected behavior, relevant failures and permission boundaries. The MR links it, records risk, evidence and recovery. One fresh independent review covers the final revision. SQL/auth/RLS/payments/CI/controller changes receive relevant human scrutiny; retain the existing independent human approval policy rather than introducing zero-human merges.

REVIEW.md asks for actionable defects with file/line, triggering scenario, impact and evidence. Suppress style-only cleanup and unrelated pre-existing findings. The author fixes or explains each real finding. After three rounds, stop automatic iteration and reconsider scope or design with a human. Later passes focus on changed code and unresolved findings. Any new revision needs updated CI and approval for that revision.

## 6. Controlled merge and DEV delivery

Use strict fast-forward merges, squash disallowed, automatic rebase disabled, no direct protected pushes. Candidate authors may explicitly update their branch and rerun checks. Do not let GitLab silently transform an approved candidate.

The controller atomically acquires the integration hold before any merge request, checks the current target, CI, final source SHA and independent approval, then invokes merge with that source SHA. Restrict normal protected merges to this route. Account administrators remain a documented emergency trust boundary, not an invisible second publisher. Verify permissions on the actual GitLab plan before claiming enforcement.

A divergent target advance rejects the fast-forward. Reading the target immediately beforehand is not an atomic lock. A target already contained in the tested source cannot introduce an untested combination; the initial implementation may conservatively reject any observed target change. Verify the resulting target equals the approved source revision. Recheck externally ambiguous merge outcomes before retrying.

The persisted integration hold survives the merge and controller restart. Protected CI runs on that develop revision before delivery. Keep further integration merges paused during its migration/publication window so existing current-develop guards remain meaningful. Developers can keep coding and validating feature branches. Resume merges after delivery reaches a known successful state. A delivery failure holds subsequent integration delivery until reconciliation. Do not automatically cancel a job that has begun external writes.

DEV publisher sequence:

1. Under the existing integration hold, reserve the DEV delivery attempt and verify source/config/policy identities and protected CI. Config-only delivery instead acquires a compatible reservation against the current published app tuple.
2. Prepare target-specific API/web output and configuration under the no-runtime-writes invariant. Record artifact hashes or immutable protected deployment IDs before SQL.
3. Check actual DEV target, creator contract, migration prefix, checksums and catalog. Reject unknown drift or unregistered history.
4. Acquire the migration execution lock. Apply only reviewed pending SQL using existing guards, including live-writer requirements. Verify history/catalog afterwards.
5. Apply the pinned compatible config and switch prepared API/web deployments in the reviewed order. Support old/new overlap.
6. Run stable-URL health, authentication and representative business smoke checks. Record actual versions, operations and results, then mark succeeded.
7. The issue owner performs feature acceptance on the identified deployments. CI success, successful SQL or an accessible homepage alone is insufficient.

One publisher orders app and config changes. A config-only release still checks the current app/schema contract and invalidates affected acceptance.

## 7. SQL safety, recovery and initial cutover

Keep the existing prefix-only migration verifier. Do not weaken it to make emergencies pass.

Adding an optional emergency-contact column can preserve older readers/writers. Renaming their column immediately cannot. Use expansion first, migrate consumers, then perform cleanup in a separate release. A destructive change requires an explicitly reviewed maintenance/recovery procedure.

Each data-changing migration identifies applicable concurrency protection. A simple optional column may need no writer suspension. A uniqueness rule requires transactional or constraint-backed protection against new duplicates; a backfill must preserve concurrent updates. Bound lock and execution time and record how partial work is recognized. Read-only preflight alone does not protect a later write.

Develop already contains migrations requiring the staged writer-lock cutover route, including `20261019180000`. Normal apply deliberately rejects protected cutovers. Before activating the publisher, reconcile actual DEV history and any applied-but-unmerged candidate. Use the existing owner-run staged procedure wherever required. The initial PROD bootstrap also needs a deliberate ordered rehearsal, not a blind generic db push. Do not assume those old cutovers are pending or complete without inspecting the target.

Recovery defaults to restoring a compatible application deployment while retaining additive SQL. Database correction uses a new reviewed migration. Never rewrite applied SQL or blindly replay a migration after an ambiguous result. If DDL committed but history recording is uncertain, inspect both before a narrowly authorized reconciliation.

Before the first PROD data-changing release, record a restorable backup, tested restore/cutover instructions, acceptable data loss and restoration time, and the responsible owner. Choose these objectives with the owner and measure them; do not invent numbers. Account for writes since backup, Auth, Storage objects, role credentials and external integrations. Free-tier availability does not establish a backup/recovery capability. Verify actual coverage. A failed recovery rehearsal blocks unattended PROD writes.

## 8. Release identity, freeze and PROD

Use a short release freeze initially, rather than introducing permanent release branches. The release owner atomically persists the release hold against accepted candidate C and its exact app/config/deployment tuple. That hold freezes integration merges and app/config DEV publication. Feature implementation and feature CI continue. The freeze covers every publisher that can alter the accepted DEV environment.

Create a sealed release record containing:

- Exact app C and config SHA, controller/policy SHA and accepted CI config identity.
- Target identity and current applied prefix; ordered authorized pending SQL versions/checksums and catalog hashes.
- Target build-input identities, prepared artifact hashes/deployment IDs, runtime config identity and opaque secret-version references.
- DEV acceptance deployment/evidence identifiers, exact CI evidence and reviewed DEV-to-PROD config mapping.
- Compatibility/recovery evidence and named release owner.

Prepare PROD-specific output before its final approval, subject to the no-runtime-writes invariant in section 4. Artifact-only preparation can precede authorization; attaching writer credentials or permitting invocation cannot. Next.js public values may be embedded at build time, so do not promote a DEV build containing DEV endpoints. Record and test the PROD output. Target-specific configuration is an explicit reviewed mapping, not a claim that DEV and PROD are identical.

The release MR promotes frozen develop C to main without squash/rebase. Main protected CI must succeed at C. Any different resulting revision requires renewed validation. Three distinct authorized developers then agree to the final release-record digest. Reuse the existing agreement helper after adapting its inputs and authoritative note collection. Urgency does not reduce this requirement.

Recheck the sealed inputs, approvals, PROD target/history and actual deployment state immediately before mutation and again at subsequent privileged phase boundaries. A revoked agreement blocks future operations; it cannot undo completed SQL retrospectively. Any changed app/config/SQL/policy/build inputs require a new digest and approvals. Relevant acceptance must be repeated or explicitly shown to remain applicable. Changed live data or schema can invalidate a data preflight even without a source change. Revoked agreement blocks publication. Immutable artifact references remain usable after a freeze ends only if their validity is still established.

The publisher reserves PROD, applies the same reviewed ordered SQL through C, publishes prepared output, verifies stable routing and runtime behavior, and records success or a blocking partial state. Only success or a completed owner reconciliation ends the release hold. Tag the actual successful release revision, not whatever main points to later.

PROD remains disabled until its registry, creator prerequisites, credentials, provider routing and recovery are verified. This is an activation gate, not missing application work to rewrite.

## 9. Hotfixes that fit the existing history

Initial supported emergency route is an application/config repair compatible with the database actually running in PROD. It does not apply new SQL out of sequence. Keep all three PROD agreements. Stop normal release activity and reconcile outstanding operations before publishing a hotfix.

Worked case:

- PROD runs application P and schema prefix P. DEV already has migrations A and B. Main may already contain an approved C that failed to deploy.
- Do not branch from old deployed P and force it onto main. Branch `hotfix/<iid>-...` from current main so it can fast-forward after review.
- Select the necessary runtime repair. If main contains undeployed behavior that must be removed, explicitly revert that application behavior in the hotfix while retaining immutable SQL/history files. Review the resulting runtime diff against the actually deployed application as well as main.
- Test the resulting application against the actual PROD schema prefix P, and against expanded schema P,A,B where normal integration requires it. Default latest-schema-only CI is insufficient for this exceptional route.
- Seal a hotfix release record whose authorized migration range is empty and whose expected live catalog is the verified prefix P. Do not call generic apply-pending-SQL. Reuse explicit prefix verification with a strict known-boundary check. Fix/test the existing CLI boundary handling before using it for hotfix authority.
- Merge the exact hotfix candidate to main, run protected checks, authorize and publish it. If the failed attempt actually applied A/B, the expected catalog must reflect that observed prefix and compatibility must be proved there instead.
- Keep normal releases blocked. Reconcile main into a develop-based branch without dropping A/B or the hotfix, review/test it, fast-forward develop and re-deliver/accept DEV. Only then resume ordinary promotion.

PROD history stays P until a normal release applies A then B. The prohibited shortcut would produce P,H while DEV already has P,A,B. That conflicts with today's prefix verifier. A new SQL emergency therefore requires incident containment and an explicitly designed/reviewed reconciliation plan before execution. Prefer compatible app rollback, feature disablement or writer suspension while preparing a canonical forward release. Do not label an unsupported non-prefix SQL jump as an automated hotfix. This scoped initial route avoids building a second migration system.

## 10. Implementation sequence and proof

Each row is a bounded MR or coordinated change. Simulated negative tests precede the first unattended external write. Hosted acceptance proves integration after those controls exist.

| Order | Work based on existing develop | Completion evidence |
| --- | --- | --- |
| 1 | Inventory actual target history, pending staged cutovers, config publisher, routing, permissions and CI status mapping. Agree controller ownership. | Recorded baseline; PROD stays blocked where unverified; no hidden writer |
| 2 | Trusted evidence collector and merge route, reusing circleci-evidence. Strict fast-forward settings. Keep disabled/dry until rows 3–5 prove shared lifecycle control. | Source movement, divergent target, squash/rebase, missing jobs, forged evidence and changed CI config are rejected; final merged SHA confirmed in controlled rehearsal |
| 3 | Controller branch, isolated privileged jobs with approved dependency closure, atomic state branch, persisted integration/release holds and single config/app publisher. | Candidate hooks/processes cannot access authority or alter tooling; sibling/delayed/stale-worker claims rejected; cross-environment transitions reevaluated; direct publication denied |
| 4 | Adapt DB authority/current-head checks to explicit CircleCI controller context; keep target/checksum/catalog/lock guards. Prepare/publish adapter and sealed record with side-effect-free preparation. | Disposable tests cover upgrade, wrong target, compatibility, no blind retry and known-boundary validation. Generated URLs/workers cannot write before authorization; promotion preserves approved output |
| 5 | Prove crash/partial-failure and lifecycle behavior before enabling merge or delivery authority. | Kill after merge but before CI/reservation and after SQL success; second merge/config delivery blocks after restart. DEV success cannot clear release hold. Test stale requests, lost responses, late completion, partial publish and state outage; reconcile to known state |
| 6 | Controlled DEV cutover. Retire premerge slot/manual write authorization after reconciling existing candidates. Update migration docs, AGENTS links and MR evidence. | One identified end-to-end DEV delivery, feature acceptance, no competing publisher; documented recovery works |
| 7 | PROD prerequisites, pending-prefix rehearsal, hotfix branch/prefix rehearsal, three-agreement binding and backup restoration. | First PROD release approved only after actual target and recovery evidence; changed digest or revoked approval blocks it |
| 8 | Add selected CI optimizations using measurements and reviewed applicability rules. | Lower p50/p95 feedback and credit cost without losing required evidence |

Do not enable legacy delivery variables to skip this sequence. Reuse pure existing helpers; do not preserve two active delivery systems. Owner-run operation uses the same state, target checks and evidence contract.

## 11. Time and resource choices

Keep focused local checks and full required hosted validation. Keep today's parallel job split and small database runner. The repo's prior medium-runner experiment increased credits without a useful database-time improvement. Measure before changing runner size or adding shards.

Cancel superseded unprivileged feature runs. Never cancel a mutating delivery automatically. Reuse pnpm package caches while retaining protected/untrusted separation. Branch cache keys alone are not an access-control boundary. Do not reuse untrusted cached executable build/test results in privileged execution.

After the control route works, consider docs-only selection first. Unknown paths, dependency manifests, shared contracts, migrations, CI or controller changes trigger the broader suite. A failed diff widens selection. Version the applicability policy and teach the evidence checker about explicitly justified skipped jobs before enabling skipping. Missing jobs cannot silently become acceptable.

Reuse prepared output when source, dependencies, tools, target build inputs and trust match. Reuse a successful validation only when the complete evidence identity matches; keep current protected-branch checks initially. Targeted browser/upgrade tests close known risks. No daily full browser matrix or production clone for a copy change.

Track CI wall time/credits, review rounds, escaped defects/reverts and delivery/recovery time. These measurements decide later optimization. No custom remote cache, eight-way sharding, release channels, mobile/desktop machinery or paid runner migration is justified by the supplied evidence.

## 12. Weekly planning alongside delivery work

GitLab issues capture outcome, acceptance, owner, dependencies and evidence. Preserve legacy GYM identifiers and missing Linear decision artifacts before retiring their source. Use a small type/area/priority/status label set and a weekly milestone. Link MRs with `Closes #<iid>` where closure semantics fit. Planning cleanup runs alongside the delivery proof; it is not a prerequisite for safe migration execution.

The resulting documentation should be short at entry points: AGENTS explains project boundaries and links REVIEW.md plus the delivery runbook. Detailed failure/recovery instructions live in that runbook and executable checks. UI/UX work remains a separate planned stream.

## 13. Review request

V4 resolves the four findings in the independent v3 review without claiming a new score. Assess this design against the recorded develop revision and refresh it before implementation. Score design quality and implementation readiness separately. Do not award 9/10 merely because the user requested it. Identify remaining concrete incompatibilities, unnecessary infrastructure and missing failure cases with owning-source evidence. In particular verify fresh privileged execution and its dependency closure, atomic fast-forward state commits, persistent integration/release holds, preparation without runtime writes, strict merge semantics, SQL prefix preservation, the undeployed-main hotfix example, config-only coordination and activation proof order.

No application/provider changes or application tests were performed to create this document. Verification consisted of source inspection, fresh fetch and document creation. Proposed controls require implementation and their stated proof before activation.
