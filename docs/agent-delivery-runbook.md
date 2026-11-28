# Supervised agent delivery

Use this guide to coordinate one application/config change through review, shared DEV validation, merge and owner delivery. It connects existing procedures; it adds no controller, credentials or publishing authority. PROD delivery is outside its scope.

The [confirmed delivery plan](https://gitlab.com/trackgym101/gymsas/uploads/e24c84d67c7c469bcad3eaba862a11a5/delivery-final-mr-plan-2026-11-09.md) owns the planned automation contracts. This documentation slice covers the manual coordination needed by #7–#12. It does not replace their implementation or operational acceptance criteria. Those issues stay open until their own evidence is complete.

## Read the owner, record the result

| Question | Owning source |
|---|---|
| Product meaning and access intent | [CONTEXT](../CONTEXT.md) |
| Setup and task execution | [README](../README.md), [AGENTS](../AGENTS.md), [task workflow](agents/task-workflow.md) |
| Review and merge checks | [REVIEW](../REVIEW.md), [Git/CI shipping](agents/git-ci-shipping.md) |
| SQL ownership, application and recovery | [Database migrations](database-migrations.md) |
| Active publishing routes and provider duties | [Delivery status](simple-delivery.md) |
| Config editing, validation and delivery | [Config repository workflow](https://github.com/trackgym101/-gymsas-config/blob/main/docs/WORKFLOW.md) |
| Future controller inputs and state | [Delivery contracts](delivery-contracts.md), [state store](delivery-state.md), [execution isolation](delivery-execution-isolation.md) |

Keep dated results in the existing issue/MR. Do not create another status ledger here. If a source disagrees with observed code or another procedure, record the conflict and stop the affected action until resolved. Documentation is not proof that a service restriction is installed.

## 1. Identify the change and authority

Record the issue, responsible owner, app repository/branch/SHA, target environment, expected current app/schema and any config repository/SHA. A branch name is not an immutable release identity. Recheck current state when resuming another agent's work.

Classify the task as application-only, SQL, config-only or coordinated app/config. Identify compatibility and recovery before any shared write. Check each external write against existing task authority and the [standing DEV authorization](../AGENTS.md#standing-authorization); do not ask again when these already cover the action. Permission to edit code or open an MR does not authorize a release.

Agents implement, run focused checks and perform authorized local acceptance. Shared DEV SQL uses the approved migration procedure. Provider project changes, publication and hosted acceptance remain owner responsibilities. Work alone unless delegation was explicitly requested.

## 2. Prepare and validate the candidate

1. Start from refreshed `develop`, preserve unrelated work, and read the relevant scoped AGENTS file.
2. Trace affected callers and contracts. Use owned synthetic fixtures. Run the focused checks listed in [testing guidance](agents/testing-debugging.md); broaden only for a documented reason.
3. Commit and push the candidate. Use the MR template, link the actual issue and state unfinished acceptance. Review defects using [REVIEW](../REVIEW.md).
4. Inspect required CI for that exact SHA using [Git/CI shipping](agents/git-ci-shipping.md). Its canonical job set and executed-config identity are the source of truth; a green external status alone is insufficient.

No SQL change means no migration apply. For SQL, continue through the next section before merging. Preparing an artifact or preview does not authorize a writable runtime, worker, schedule or publication. There is no approved prepared-output publishing adapter in this workflow.

## 3. Apply shared DEV SQL only when required

The [migration procedure](database-migrations.md#author-and-apply) remains authoritative: approved SQL is applied before integration, with one applied-but-unmerged candidate. This guide does not move SQL behind the merge.

Use the existing commands from the repository root:

| Task | Command | Condition |
|---|---|---|
| Create a migration | `pnpm db:new <name>` | Choose the reviewed append-only change |
| Register SQL/catalog checksums | `pnpm db:register` | Inspect the resulting bytes and catalog; registration is not validation |
| Plan DEV SQL | `pnpm db:plan:dev` | Authorized operator, approved `.env.dev` migration env, confirmed DEV target |
| Apply DEV SQL | `pnpm db:apply:dev` | Approved candidate/slot and interactive `APPLY DEV` confirmation |
| Check disposable database behavior | `pnpm test:database` | CI or an equipped workstation; not shared DEV acceptance |

Use these commands within existing task authority and standing DEV authorization. An authorized agent may enter the interactive `APPLY DEV` confirmation after verifying the designated DEV target and completing prerequisites, without another owner confirmation. Follow the migration guide's credential loading, SQL review, risk-specific pre-apply CI, target checks, lock and staged-cutover exceptions. Never bypass the interactive guard or fabricate CI identity. Do not use generic apply for an unsupported staged boundary.

Preserve the secret-free receipt before another apply can overwrite it. Record ordered versions/checksums, applied SHA and DEV-ahead status. After any failed, timed-out or interrupted apply, inspect live migration history and catalog before retrying or authoring a forward correction. Verify affected success and denial paths with restricted runtime credentials and compatibility with the deployed app. Any later candidate change needs the affected checks and final-SHA evidence renewed. An app rollback cannot undo SQL.

## 4. Merge the reviewed revision

Recheck the source SHA, current target, conflicts, blocking discussions, required CI and exact-revision approval against [Git/CI shipping](agents/git-ci-shipping.md). Proceed only with merge authorization. If the target or source changed, reassess compatibility and renew affected evidence before merging.

For the planned #7 adapter, the contract is an exact-candidate fast-forward, with no squash or implicit rebase. This manual guide does not install that adapter, enforce exclusive merge permissions or create a durable integration hold. Record the actual merge result and any applied-SQL SHA/checksum mapping. Never report an exact-candidate merge if the resulting `develop` SHA differs.

After a timeout or lost merge response, inspect the MR and source/target refs before another request. If the result is unknown, stop successors and assign reconciliation to the owner. A local timeout does not cancel a remote operation.

## 5. Coordinate config and owner delivery

Wait for successful protected-branch validation of the actual merged SHA. Red or missing protected CI stops the requested delivery sequence. Record provider auto-publishing as a separate route the owner must inspect; current CI does not enforce its ordering.

For config changes, use the active GitHub config repo targeting `main` and its own reviewed workflow. Pin its SHA, intended app/schema pairing and changed targets. Its gated DEV config-only delivery is separate from coordinated app delivery. Do not send a request to a nonexistent common publisher or treat a claimed repository field as authenticated origin.

Hand the owner the exact app/config/schema tuple, successful checks, SQL receipt if applicable, compatibility limits and recovery plan. The owner verifies deployment identity, values, routing and hosted smoke under [delivery status](simple-delivery.md). Record API and web outcomes separately. A preview URL or successful config job does not prove the stable DEV route serves the intended revision.

## 6. Stop and recover from partial results

| Observed result | Next action |
|---|---|
| SQL fails, times out or succeeds before a crash | Stop further mutation. Authorized operator inspects live history/catalog and receipt before any correction; never blind replay or rewrite applied SQL |
| Merge/provider request loses its response | Owner inspects actual refs, operation IDs, deployment/routing and outstanding work before retry |
| API succeeds but web/config fails | Record each actual version. Owner chooses compatible forward correction or an approved app recovery; retain SQL compatibility |
| State is unavailable or an old worker may still act | Stop new mutations. Owner reconciles outstanding work and proves it cannot mutate before resuming |
| Approval, candidate/config digest or target changes | Stop the affected phase and renew the checks/review that bound the previous identity |

Record the last confirmed step, unknown outcomes, operation IDs, owner and next allowed action in the issue/MR. A note is coordination evidence, not the controller's durable hold or authenticated worker-stop receipt. Do not clear holds, declare cancellation or restart an old publishing route merely because a process exited locally. Use the [state-store procedure](delivery-state.md) only within its documented, authorized scope; it is not an integrated live controller.

## 7. Evidence needed to claim the result

Use the existing MR template. Record only applicable evidence:

- Exact app/config identities, target, reviewed SHA and approval source.
- Required CI workflow/config identity and job links, plus protected CI for the merged SHA.
- SQL versions/checksums, applied-to-merged mapping, receipt and local restricted-runtime results.
- Owner-observed deployed API/web/config identities, routing and hosted acceptance, or explicitly `Not deployed` / `Not verified`.
- Partial outcomes, recovery observations, fixture cleanup and remaining blockers.

Distinguish implemented, tested locally, merged, deployed and accepted. A mock, skipped check, successful request or documentation merge cannot fill a missing operational proof.

## 8. Future DEV cutover and issue coverage

The #12 cutover is a separate owner-run operation. It requires completed dependencies and observed disposable rehearsal evidence, not this document's merge. The confirmed plan requires this exclusive order:

1. Owner takes a maintenance hold and names one pilot candidate/run.
2. Stop new old-route requests; drain or reconcile outstanding manual/config/provider work.
3. Inspect DEV identity, SQL history/catalog, config, deployments and routing; reconcile applied-but-unmerged candidates.
4. Disable competing write/auto-publish routes and prove denial, retaining one documented recovery authority.
5. Install and verify reviewed policy/state restrictions and nominate the controller for one supervised pilot.
6. Run the exact reviewed pilot through merge, protected CI, preparation, target checks, authorized SQL, deployment and smoke.
7. Owner accepts the identified DEV behavior and records proof before routine activation.

The pilot receipt must connect issue/MR, app/config/policy and tool identities, state revision, CI, SQL checksums, deployments and observed acceptance. Use an existing approved journey or separately reviewed fixture to verify save/reload, older-data compatibility and cross-tenant denial. The plan's emergency-contact example is illustrative and does not add product scope. Record partial-failure recovery before claiming cutover acceptance.

A failed pilot retains its hold. Restoring an old route requires exclusive owner reconciliation and proof that new workers/provider requests cannot still mutate. Never run two publishers. PROD remains outside this cutover.

| Issue | Manual guidance here | Evidence still required by the original issue |
|---|---|---|
| [#7](https://gitlab.com/trackgym101/gymsas/-/issues/7) Merge adapter | Sections 4 and 6 | Integrated durable holds/intent, source/target binding, permission and crash/restart rehearsal |
| [#8](https://gitlab.com/trackgym101/gymsas/-/issues/8) Trusted migration inputs | Sections 2 and 3 | Approved helper/client roots, explicit identity/hash binding and isolation/compatibility proof |
| [#9](https://gitlab.com/trackgym101/gymsas/-/issues/9) Preparation and publishing | Sections 5 and 6 | Working adapters, no unauthorized prepared-runtime writes, exact output identity and partial-result proof |
| [#10](https://gitlab.com/trackgym101/gymsas/-/issues/10) Config handoff | Section 5 | Authenticated request origin, coordinated config-repo change and old-route denial |
| [#11](https://gitlab.com/trackgym101/gymsas/-/issues/11) Failure recovery | Sections 6 and 7 | Observed end-to-end disposable failures, restart/late-worker behavior and cleanup |
| [#12](https://gitlab.com/trackgym101/gymsas/-/issues/12) DEV cutover | Section 8 | Owner-run exclusive handoff, pilot, partial failure/recovery and DEV acceptance receipt |

Keep these requirements in their existing issues. This runbook is one documentation deliverable, not six completed implementations.
