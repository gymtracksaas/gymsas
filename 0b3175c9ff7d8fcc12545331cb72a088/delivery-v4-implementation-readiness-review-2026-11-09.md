# Gymtrack delivery v4 implementation readiness review

2026-11-09. Fresh independent review, performed alone. No repository or provider changes.

## Verdict and scores

**Ready with bounded clarifications.** An agent can start read-only inventory, guidance drafts and isolated helper fixes now. The docs are not yet a complete contract for delegating the authority-bearing controller, release and hotfix paths without interpretation. Resolve findings 1–3 before implementing their affected interfaces; resolve finding 4 before the first live cutover. None requires a new delivery platform.

| Dimension | Assessment |
| --- | --- |
| Documentation / agent readiness | **8/10.** Strong sequence, reuse map and negative proofs. Approval/evidence interfaces, helper input ownership and hotfix lifecycle exceptions need explicit contracts. |
| Design quality | **9/10.** V4 addresses the four v3 corrections coherently. This is this review's independent assessment, not a retroactive change to v3's accepted 8.5/10. |
| Live activation readiness | **Unverified; not numerically scored.** Neither DEV automation nor PROD activation is certified by these documents or this review. Proposed controls being unwritten is distinct from poor documentation. PROD remains disabled pending its stated identity, permissions and recovery gates. |

The primary answer is therefore conditional: agents know the intended changes and broad proof order, but should not invent the authorization protocol or hotfix hold exceptions. Routine module names, internal function signatures, issue labels and test organization can be chosen in a bounded MR.

## Evidence and review limits

Read all four requested files fully:

- `/home/ubuntu/gymsas-planning/delivery-v4-implementation-checklist-2026-11-09.md`, lines 1–404, called **checklist** below.
- `/home/ubuntu/gymsas-planning/delivery-review-proposal-v4-2026-11-09.md`, lines 1–247, called **v4**.
- `/home/ubuntu/gymsas-planning/delivery-review-proposal-v3-review-2026-11-09.md`, lines 1–109, called **v3 review**.
- `/home/ubuntu/gymsas-planning/workflow-checkpoint-2026-11-09.md`, lines 1–258, called **checkpoint**.

Verified `openclaw`, user `ubuntu`, working directory `/home/ubuntu/gymsas`, and the executable heavy wrapper; read the VM instructions before project commands. Inspected owning develop guidance and focused source through `git show origin/develop:<path>`. The local remote-tracking ref is exactly `a23dab522060be2fd0547952e84f85bbb34ab6e3`. The checkout stayed clean on main. No fetch or live service audit was performed, so that ref is a verified local source snapshot, not a claim about the latest remote head.

Application source references below all mean that pinned develop revision, not the main checkout. They can be opened with `git show` or at `https://gitlab.com/trackgym101/gymsas/-/blob/a23dab522060be2fd0547952e84f85bbb34ab6e3/<path>`.

Consulted the supplied Theo transcript at lines 105–140 and the detailed T3 audit at lines 450–485 and 690–712 for the interpretation of demonstrated behavior and exercised-output promotion. These are user-supplied evidence. Theo's text combines article excerpts with commentary; it is not an independent measurement of the Claude team's results. The T3 audit describes a different product. No finding depends on a new interpretation of the Claude article or its images, so I did not repeat that research or re-audit external services. Proposed controls below are Gymtrack design choices, not facts established by those sources.

## Findings that block the affected work package

### 1. High: define authoritative approval and CI evidence contracts before building the collector

**Locations:** checklist lines 115–128, 176, 282–289 and 300–308; v4 lines 60–64, 130–132 and 174–186.

The required outcomes are clear, but the operational evidence protocol is still underspecified. “Authenticated approval of the final source revision” does not say which GitLab record carries the approved SHA, which humans may create it, how revocation/deletion/editing is resolved, or how blocking findings are represented and resolved. The CI collector similarly needs a selected workflow/run identity and a rule for reruns and incomplete paginated evidence. An agent must not manufacture the expected fields from the current MR head or combine convenient successful jobs from different workflow executions.

**Owning source:** `scripts/ci/circleci-evidence.mjs:70–143` validates a supplied normalized object. It does not collect evidence and does not carry a workflow-instance ID in that object. `:145–153` trusts supplied `approval.headSha`, reviewer identity and active/revoked flags. `docs/agents/git-ci-shipping.md:11–13` says exact-head independent review is currently manual. The reusable release helper, `scripts/delivery/coordinator.mjs:21–27`, uses three configured numeric GitLab IDs and exact approve/revoke notes. Its digest at `:17–19` covers only app SHA, config SHA and migrations. V4 correctly requires a broader digest; the old helper must not silently define the new contract.

**Consequence:** two plausible collectors can disagree on whether a revision is approved, whether a revoked agreement still counts, or whether the full required CI actually belongs to one approved execution. The unit validator can pass either collector's constructed input.

**Smallest correction:** add one reviewed contract appendix or prerequisite MR that specifies:

- The authenticated records and exact revision/digest they approve, authorized human IDs or owner-controlled membership source, bot exclusion and self-approval rule. The owner supplies actual identities; agents may design the parser.
- Approval/revocation precedence, edits/deletions, full pagination, API failures and final recheck behavior. Retaining the existing exact release-approve/release-revoke note format is a reasonable minimal choice, but make that choice explicit.
- A complete normalized CI record with service project, source/ref, pipeline ID, workflow instance and job IDs, executed configuration identity, terminal results and selected rerun policy. Missing or ambiguous association denies authorization.
- A versioned sealed payload and deterministic serialization/hash rule covering the full v4 field list. Agreements and mutable attempt progress reference the digest rather than recursively changing it. Define which evidence references are immutable and which observations are rechecked.

**Proof:** service-shaped fixtures for a push after approval, bot/unauthorized user, revoked/edited/deleted evidence, pagination truncation, mixed workflow jobs and reruns; two constructions of the same sealed payload yield one digest, while each sealed input change alters it. A controlled authenticated positive/negative service rehearsal follows before enabling authority.

This is an interface clarification, not a demand for a model council or extra human approvals.

### 2. High for hotfix work: ordinary release-hold rules do not yet define the hotfix and reconciliation path

**Locations:** checklist lines 158–161, 280–291, 304 and 318–331; v4 lines 101–105, 172–188 and 194–206.

Ordinary release holds are acquired against an accepted DEV tuple and block integration/publication. Hotfix H instead branches from current main, can contain behavior absent from accepted DEV, and must later reconcile into develop before normal promotion resumes. V4 correctly requires that reconciliation, but does not specify which persistent hold authorizes it. Clearing the release hold on hotfix PROD success permits unrelated work too early; retaining the ordinary freeze blocks the required develop reconciliation merge and DEV delivery. A hotfix during a failed ordinary release also needs a recorded transfer from that release's blocker, rather than a second conflicting claim.

**Consequence:** an implementer must choose between bypassing the accepted-DEV rule, clearing incident coordination early or deadlocking recovery. This is a gap between otherwise correct requirements, not evidence of an implemented defect.

**Smallest correction:** describe one exceptional operation kind and its transitions in the existing state model. Name the observed PROD tuple, empty SQL range, required hotfix tests and three agreements. Explicitly distinguish its evidence from ordinary DEV acceptance. After PROD success, keep a persistent reconciliation obligation that permits only the identified main-to-develop reconciliation MR and its DEV delivery/acceptance. Block unrelated promotion until that finishes. Define who may reconcile/transfer an earlier failed release hold after outstanding operations are stopped or understood. No automatic timeout or general bypass is needed.

**Proof:** start with P deployed, P,A,B on DEV and undeployed C on main. Publish app-only H at the actual PROD prefix, crash before reconciliation, then restart. Unrelated work remains blocked, the nominated reconciliation can complete under its hold identity, and ordinary promotion resumes only after its proof. Also rehearse the case where the failed prior release already applied A/B.

The prefix-only SQL decision and branch-from-current-main decision should remain unchanged.

### 3. Medium, before DB/controller adapters: specify the trusted-code versus candidate-data layout

**Locations:** checklist lines 134–140, 190–194, 213–214 and 363; v4 lines 77–81 and 217.

The fresh-job and dependency-closure requirements are sound. The checklist still leaves a consequential reuse detail implicit: where approved migration helpers execute and where they read the candidate's migrations, catalogs, creator/target contracts and current-head identity. These helpers currently assume a shared repository layout. Copying them unchanged onto the policy branch does not automatically make their relative inputs refer to the approved app candidate.

**Owning source:** `scripts/db/verify-state.mjs:9–18` resolves migrations and catalog/creator inputs relative to its own module URL; `:640–645` also resolves postgres through the API package. `scripts/db/apply-migrations.mjs:22–26,63–68,114–119` combines relative subprocess paths, candidate files and app-owned dependency resolution. `scripts/db/apply-steps.mjs:2–10` invokes helpers through relative paths and checks the current head. `scripts/db/assert-current-develop.mjs:15–24` interprets checkout HEAD and legacy environment identity. Fixing only apply-migrations' postgres resolution misses other privileged entry points.

**Consequence:** an isolated controller can inspect policy-branch SQL instead of candidate SQL, fail its current-head proof, or accidentally execute candidate helper code to recover the old layout.

**Smallest correction:** require a small adapter-contract deliverable before the implementation package. Specify approved executable root, immutable candidate data root, dependency/tool root, app/config/policy SHAs and explicit source of target contracts. Either pass data paths explicitly or use a verified materialized layout with approved helper hashes. Preserve existing migration behavior; do not build a second migration engine. Inventory every privileged import/subprocess and state which files are authorized data versus executable policy.

**Proof:** run an approved helper against a distinct candidate fixture; altering candidate helpers or node_modules cannot alter executed tooling, while the authorized candidate SQL/catalog changes are actually inspected. Wrong candidate/policy/root combinations fail before opening a writable SQL session.

An agent may propose this layout and interfaces in a bounded reviewed MR. It should not resolve the trust boundary implicitly while wiring the live publisher.

## Cutover clarification and later activation prerequisites

### 4. Medium: distinguish permission for the first supervised DEV pilot from routine activation

**Locations:** checklist lines 65–66, 248–268 and 367–373; v4 lines 218–223.

The “Ready to enable DEV” gate requires the first controlled delivery and owner acceptance to have succeeded. Those require some DEV authority first. The prose implies a supervised pilot after rehearsal, but the enabling point and the safe failed-cutover state are not explicit. Step 9 also says to disable the manual path “when” the new route becomes authoritative, without an ordered handoff of pending requests and credentials.

**Smallest correction:** split this gate into permission for one owner-authorized supervised cutover and permission for routine operation. Record the maintenance/coordination hold, stop/drain old and config/provider operations, reconcile actual DEV, disable old write routes, verify their denial, then allow only the nominated pilot. On pilot failure keep successors blocked and inspect state. Restoring the old route is a separately recorded exclusive reconciliation after proving the new worker/provider requests cannot still mutate. Routine operation begins only after pilot smoke and owner acceptance.

This preserves default-disabled authority and the intended retirement of premerge writes. Do not solve the wording cycle by enabling both publishers together.

### 5. Medium, later prerequisite: explicitly carry forward first-PROD-baseline planning

**Locations:** checklist lines 297–312; checkpoint lines 28–30 and 230; v4 lines 164–168 and 190.

Checkpoint explicitly calls for a separate first PROD baseline given the recorded main/develop divergence. V4 covers initial SQL bootstrap and full pending-prefix rehearsal well, but the checklist does not explicitly name a first-release application/config inventory. A successful small DEV pilot cannot alone certify the accumulated application being introduced by the first production promotion.

**Smallest correction:** add a first-PROD-baseline deliverable to step 11. Record actual deployed application/config/schema, the total candidate delta, required Auth/Storage/external service setup, disabled/incomplete features and selected acceptance/recovery evidence. If PROD is empty, record that fact and the intended first-user/bootstrap procedure. This does not demand re-reviewing every historical commit or testing every UI combination. The owner chooses launch scope and accepts the concrete baseline.

This is a later release prerequisite, not a reason to block inventory or helper implementation. Do not treat the checkpoint's historical “627 commits” as a current remote observation.

## Helpful polish, not blockers

- **Split work packages at the largest boundaries.** Checklist lines 52 and 363 already permit this. Add explicit output contracts for evidence collection, state transitions, DB adaptation and provider preparation so separate MRs can be reviewed without relying on unfinished orchestration. Module filenames remain an implementation choice.
- **Clarify step 0's partial completion.** Checklist lines 56–68 make nearly everything depend on inventory. Record unknown provider settings as blocked activation items rather than requiring all PROD evidence before drafting REVIEW.md or testing a pure helper. Read-only source inventory must precede those tasks; full live readiness need not.
- **Keep incident learning visible.** Checkpoint line 191 and lines 210–215 ask for incidents to improve checks or structure. Add a short named post-incident follow-up requirement to the runbook, rather than only measuring escaped defects in step 13.

## Exact edits and decisions needed

Before the first safe tasks, establish the recorded source/config baseline and named issue ownership. No new architecture decision is needed to start guidance drafts or the known-prefix regression fix.

Before authority-bearing controller work:

1. Add the approval/CI evidence and sealed-payload contract in finding 1. Owners supply authorized identities and evidence authority; an agent can propose schemas and parsers.
2. Add an existing-helper execution/data-layout contract in finding 3, with a focused proof. Routine path and module naming belongs to the implementation agent.
3. Add hotfix/reconciliation transitions before hotfix/lifecycle work is declared complete. Ordinary DEV-only state work may proceed with hotfix operations explicitly unsupported and denied.

Before later activation:

4. Approve the exclusive DEV cutover/pilot procedure in finding 4.
5. Prove supported account-level restricted execution and provider artifact/invocation/routing behavior; agree config-repo handoff and identities with its owner. Unsupported capability means remain disabled or use the documented equally isolated owner-run route.
6. Complete the first-PROD-baseline inventory, target/creator/credential verification, restore objectives and rehearsal. The owner supplies target evidence and acceptable recovery objectives; agents must not guess them.

## Coverage matrix for steps 0–13

“Clear” below assesses the instructions, not completed implementation or live proof. Every row remains unchecked operationally.

| Step | Inputs | Affected paths/settings | Expected output | Completion proof | Dependencies | Remaining decision / assessment |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | Pinned app/config refs; read-only service-owner evidence | develop AGENTS/runbooks, registry, GitLab/CircleCI/Vercel/config/database settings | Timestamped baseline issue, writer inventory and unknowns | Evidence tied to target/owner; no schema mutation | First source inventory | Clear. Actual people/access and target observations required; unknown PROD blocks PROD, not all pure work. |
| 1 | Baseline, confirmed branch/task decisions, legacy GYM records | `.gitlab/issue_templates/*`, MR template, root/app AGENTS, proposed REVIEW.md, `docs/agents/*`, delivery/migration docs; GitLab board/labels | Short consistent guidance and usable issues | Example issue-to-MR walkthrough; contradictory active instructions removed at cutover | 0 source inventory; activated runbook waits for 9 | Clear. Exact labels/milestone and Linear export are routine owner coordination. Keep old procedure authoritative until cutover. |
| 2 | Approved job/config identities; GitLab review policy; service evidence | Existing `scripts/ci/circleci-evidence.mjs`, new collector, REVIEW.md, API read credentials | Authoritative exact-revision decision with reasons | Complete positive candidate and incomplete/forged/stale negative cases | 0; trusted execution before secrets/use | Partial. Finding 1 defines the missing evidence adapter and approval protocol. |
| 3 | Approved policy SHA, tool/dependency identities, credential inventory | `ops/delivery-policy`, trusted dependency manifest/lock, CircleCI entry/context restrictions, `trusted-process.mjs`, DB subprocesses | Fresh isolated privileged execution, disabled authority until proof | Candidate context denial, hook/process/tool substitution failures, secret-free output | 0; proof before enabling 5/9 | Good invariant. Choose/prove actual supported executor; resolve finding 3 layout. |
| 4 | Approved state schema, operation/hold identities | `ops/delivery-state`, new pure transition/store modules, state branch permissions | Atomic intent/receipt and persistent integration/release holds | Sibling/delayed claims, lost push response, stale completion, cross-target conflict, outage | 3; contract fixtures can precede provider setup | Clear normal path. Finding 2 required for hotfix exception and reconciliation. Version schema and reject unknown forms. |
| 5 | Exact source/target, full evidence, integration hold | GitLab FF/squash/rebase/protection settings; controller merge adapter | Reviewed source becomes develop unchanged; hold survives CI/delivery | Source/target race and ambiguous merge rehearsal, kill after merge | 2–4; rehearsal 8 before enabling | Clear. Actual plan/token/protection evidence is an activation prerequisite. Separate bootstrap settings from granting operational merge authority. |
| 6 | SQL history/catalogs, recorded previous prefix and representative fixtures | `scripts/db/*`, `supabase/migrations/*`, API/Drizzle database-backed tests, explicit controller authority | Preserved guarded migration system plus upgrade/compatibility proof | Wrong target/history, unknown boundary, old/new runtime and tenant denial; full PROD pending range | 0,3 for adapter; pure boundary fix can start earlier | Clear safety goals. Finding 3 for code/data roots; migration-specific concurrency decisions remain per migration. |
| 7 | Pinned app/config/output identities, provider capability evidence, operation state | Controller adapters; GitHub config workflow; Vercel env/build/generated URL/routing settings | Side-effect-free prepared output and one app/config publisher | Generated URL/worker denial, immutable publish, config-only freshness, partial API/web state | 3,4,6 | Deliberately capability-gated. Owner-approved provider order and config request/auth contract must precede live adapter use. |
| 8 | Implemented disabled route and disposable test identities | Controller/adapters tests, controlled disposable service resources | Independently observed failure/denial rehearsal record | Actual external state after crash/lost response/late completion, cleanup recorded | 5–7 | Clear scenarios. Add hotfix-hold and exclusive-cutover negatives from findings 2/4. No production data. |
| 9 | Successful rehearsals, reconciled DEV history, retired old publishers | Manual DEV authorization/scripts, runbooks/templates, shared DEV, routing | One nominated DEV delivery and recovery, then accepted pilot | Exact SHA/config/SQL/deployments; save/reload and tenant denial; partial-failure recovery | 8 and exclusive owner-authorized pilot | Finding 4 clarifies activation order and failure handoff. Existing staged SQL routes remain required where applicable. |
| 10 | Successful exact DEV tuple and owner acceptance | GitLab acceptance evidence, versioned sealed release record, state release hold, PROD prepare adapter | Frozen accepted candidate and tested PROD-specific output | A/B mismatch rejection, changed digest invalidation, correct PROD public values | 9; 4 and 7 | Finding 1 for canonical payload and acceptance authority. Prolonged freeze needs owner reconciliation, never expiry. |
| 11 | Accepted frozen candidate, target/creator credentials, restore proof, main CI, agreements | Release MR/main protections; PROD registry/roles, hosting/config, tags and receipts | Authorized exact PROD result or persistent blocking partial result | Full pending-range and restore rehearsal; wrong target/digest/revocation/red-CI denial; stable runtime smoke | 10 and recovery/hotfix proof from 12 before routine use | Strong gates; first-baseline deliverable in finding 5. No live readiness inferred. |
| 12 | Actual PROD prefix/runtime, current main, outstanding holds/operations | Hotfix MR, empty-range record, strict prefix verification, reconciliation branch and state | App/config-only repair, retained SQL prefix, accepted DEV reconciliation | P versus P,A,B worked proof, partially migrated variant, crash through reconciliation | 6–8; rehearsal before routine PROD, not after incident | Prefix rules clear. Finding 2 must define hold ownership/allowed exceptions. Non-prefix SQL hotfix remains unsupported. |
| 13 | Stable correctness baseline and measured costs | CircleCI cancellation/cache/path policy, evidence validator | Measured improvement retaining required evidence | Same-workload comparison, unknown/shared path widens checks, no silent missing job | Working route and applicability policy | Clear. No need to choose optimizations or infrastructure before measurements. |

## Recommended first bounded tasks and stop conditions

1. **Read-only baseline packet.** Record the pinned app/config sources, existing manual candidate and staged cutover status, authoritative guides and owner-supplied service evidence. No schema or protection changes. Stop on an unknown target or credential-bearing output; mark unknowns rather than borrowing another project's identity. Source inventory can finish while service observations remain pending.
2. **Planning/guidance MR draft.** Add task templates and REVIEW.md, preserve independent human approval, link the confirmed future workflow and identify current authority. Validate a sample issue/MR and local links. Stop before changing currently operative manual migration instructions into a live postmerge procedure. Do not close feature issues whose acceptance remains pending.
3. **Known-prefix regression MR.** Fix only `verify-state.mjs:662–667` and focused boundary tests. Cover known first/intermediate/latest boundaries, unknown explicit values and an explicit empty value if supplied; distinguish an omitted boundary from invalid input. Preserve ordinary full-history verification and historical SQL bytes. Run the narrow test first, then required final hosted validation/review. Stop if fixing it would require weakening catalog or immutable-history guards.
4. **Contract/pure-function MR.** Add normalized evidence and sealed-payload fixtures, approved execution layout and ordinary lifecycle transition tests in disabled mode. Reuse existing validators and agreement semantics after explicit adaptation. Include the hotfix denied case until finding 2 is resolved. Stop before issuing tokens, opening write connections or adding live triggers. The owner must resolve identities and exceptional authorizations; the agent can choose internal modules.
5. **Disabled collector/state integration, separately reviewed.** Demonstrate read-only service collection and atomic state behavior on approved disposable/test refs only after their contracts are accepted. Keep merge/schema/config/hosting authority absent. Stop if the account cannot enforce the proposed restrictions; use the equally isolated owner-run fallback only with actual owner authorization, not as an automatic downgrade.

Do not package steps 3–7 into one large “delivery implementation” MR. A small controller can still be built through independently reviewable units. Review each final revision with the appropriate required hosted checks. Local application suites are unnecessary for this document review.

## Choices to preserve

V4 resolves the prior state reservation issue with exact-parent ordinary FF commits and mandatory reevaluation after conflict. The isolation requirement now covers dependencies and surviving processes. Preparation explicitly covers generated URLs and workers. Integration and release holds persist across their complete ordinary lifecycles. These four corrections are represented in the checklist and its negative tests; they should not be reopened merely to produce more findings.

Keep the two shared Supabase projects, no mandatory local Docker, SQL as sole history, Drizzle mappings, catalogs/checksums/target guards, advisory SQL lock, explicit staged cutovers, strict FF merge and postmerge protected CI. Keep config in its existing GitHub authority initially, coordinated with one publisher. Retain protected/untrusted separation and small parallel CircleCI jobs. Human acceptance remains separate from validation and release agreements. Owner/admin emergency power is a recorded trust boundary rather than a claim of absolute enforcement.

The accepted thread decisions are either represented or deliberately deferred: GitLab task migration, concise guidance, bounded review, demonstrated feature behavior, exact candidate promotion, frozen releases, three agreements, immutable SQL, partial-failure reconciliation and measured optimization are retained. UI/UX scope remains a separate stream. First-PROD-baseline planning and explicit incident follow-up are the small carry-forward edits identified above. No supplied evidence calls for T3 desktop/mobile channels, extra shards, remote caching or paid database branches.

## Verification and remaining risk

Changed only this external review report. No target planning document was edited. The application checkout remained clean on main, and the inspected origin/develop ref matched the supplied SHA. Read-only source/document checks completed successfully. No application tests, installs, builds, database calls, hosted acceptance, provider changes, branch switches or repository edits were performed.

Remaining risk is concentrated in implementation correctness and unverified service behavior: effective protection/token scopes, config handoff, artifact identity and preauthorization invocation, actual database prefix and staged cutovers, recovery coverage and first PROD scope. Passing the proposed proofs must precede activation; this review does not authorize any operational write.
