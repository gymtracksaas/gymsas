# Delivery contracts

MR03 implements offline contracts for issue #3 and final-plan sections 4–7. These modules do not collect authenticated evidence, approve an MR, merge, migrate or publish. The [current delivery runbook](simple-delivery.md), guarded manual premerge DEV procedure, Linear coordination until verified GitLab handoff, and separate GitHub config source remain authoritative.

## Field ownership and trust

| Input | Owning source | Later controller requirement |
| --- | --- | --- |
| Human allowlists, policy version, approved roots, target identity, config digest and job-set version | Immutable reviewed policy | Load from the protected policy revision, never candidate-provided authority |
| App/config SHAs, SQL checksums, catalogs and prepared build identities | Authorized candidate data | Resolve immutable revisions; inspect bytes without executing candidate code with privileged credentials |
| Notes, native approvals, discussions, jobs, run ordering, target observations | Authenticated service observations | Fetch complete pagination, bind service/project/MR identities and freshness; never trust booleans supplied by the candidate |
| Prior note hashes, attempt journal, holds, nominations, receipt references | Trusted persisted state | Restore complete history and use atomic updates before external writes |
| Sealed payload digest and agreements | Canonical payload plus authenticated human actions | Recompute digest; invalidate authority when sealed inputs or current safety observations change |

Fixture identities are synthetic. Passing a validator proves consistency of supplied input. It does not authenticate that input. A future caller must join all four contracts using the same payload digest, app/config/policy revisions, owner, target, attempt and hold. It must dereference evidence and verify receipt contents before authorizing a transition. Matching reference shapes alone confer no authority.

## CI and human evidence

Module: [evidence-contract.mjs](../scripts/delivery/evidence-contract.mjs). Exports return deep-frozen normalized copies or throw `EVIDENCE_DENIED`.

- `validateEvidencePolicy(policy)` accepts `schemaVersion: 1`, `policyVersion`, distinct numeric `reviewerIds`, `releaserIds`, `reconcilerIds`, and explicit `botIds` array or null. Release allowlist needs at least three humans. Bot/human overlap rejects.
- `validateCiEvidence({evidence, expected})` binds `appSha`, `ref`, `pipelineId`, `projectId`, `workflow`, `jobSetVersion` and `configDigest` to trusted expectations. It reuses `requiredJobsForWorkflow` from the existing CircleCI evidence module. Every canonical job must succeed in one selected workflow execution with matching job/pipeline/project identities. Gate-only, mixed, missing, skipped and failed jobs reject.
- CI input also includes `workflowInstanceId`, `jobs`, `supersededRuns`, `startedAtUtc`, `relatedRunsComplete`, `paginationComplete`, `observedAtUtc` and `sourceApiRef`. Both completeness flags must be true. Related failed, unknown or in-flight executions require explicit supersession by the selected execution. An older green execution cannot supersede a newer or equally ordered bad execution. Adapters must obtain execution ordering from the service and collect every relevant run for the subject.
- `validateReviewEvidence({evidence, policy, expected})` binds exact `subjectSha`, numeric `authorId` and `mrId`. The same configured human must have an active native approval on that SHA and a fresh exact-body `review-approve <40-hex-sha>` note. Author, bot and unauthorized notes do not count. `review-revoke <sha>` revokes. Any unresolved resolvable discussion denies permission.
- `validateReleaseAgreements({evidence, policy, expected})` binds `digest`, `authorId` and `releaseMrId`. Exactly three distinct configured humans must approve with `release-approve <64-hex-digest>`. The release author may count; ordinary MR review remains independent. `release-revoke <digest>` revokes.
- Notes have exactly `noteId`, `authorId`, `body`, `createdAtUtc`, `edited`, `bot`. Server note ID orders actions. Bodies are exact, including whitespace. Edited approval notes never count.
- `priorObserved` contains `complete: true`, `approvals`, `revocations`. Every stored entry binds `noteId`, `authorId`, `subject`, `mrId`, `contentHash`. `evidenceNoteContentHash(note)` hashes the JSON array `[noteId,authorId,body,createdAtUtc,edited,bot]`. Deleted, edited or changed previously observed approvals and observed revocations leave a per-user barrier. Only a fresh larger note ID clears that user's barrier. Older approvals never revive. Missing history or pagination denies permission.

The JSON [evidence fixtures](../scripts/delivery/fixtures/evidence-contract/) carry explicit expected decisions. Tests add identity replay, note deletion/edit/revocation, native-reviewer mismatch, ordering and malformed-type cases. MR04 must persist observations even when an authorization decision is denied; otherwise deletion history could be lost.

Read-only collection composition (MR04 split 4) lives in [evidence-collector.mjs](../scripts/delivery/evidence-collector.mjs) and is documented in [evidence-collection.md](evidence-collection.md), with [synthetic composition fixtures](../scripts/delivery/fixtures/evidence-collection/composition/). The `collectEvidence` entrypoint lazily composes the CircleCI and GitLab collectors, keeps their decisions separate, surfaces the GitLab `observationUpdate` even on denial, and requires a durable MR06 history commit before any action.

## Sealed payload

Module: [release-contract.mjs](../scripts/delivery/release-contract.mjs). The [schema and golden fixture](../scripts/delivery/fixtures/release-contract/SCHEMA.md) list every exact field and export.

- `parseReleasePayload(raw)` accepts a JSON string or UTF-8 bytes. It rejects duplicate keys, including escaped equivalents, malformed JSON, float/exponent tokens, unsafe integers and invalid UTF-8 before ordinary parsing loses information.
- `validateReleasePayload(value)` validates and returns the supplied object. It does not freeze it. Callers must retain canonical bytes or an immutable copy before approval.
- `canonicalReleasePayload(value)` sorts object keys recursively, preserves array order and emits JSON without insignificant whitespace. `releasePayloadDigest(value)` SHA-256 hashes those UTF-8 bytes.
- All 24 keys are required. Nullable references are explicit null. Agreements, changing phases and later timestamps are outside the payload and reject as extra keys.
- App/config/policy SHAs, tool/dependency/configuration digests, target identity, observed schema/catalog, ordered SQL/checksums, prepared artifact/deployment, target build inputs/config, secret version reference, evidence references and owner are sealed.
- DEV operations target DEV; PROD release and hotfix target PROD. Config-only may target either. SQL filenames and 14-digit migration versions are unique and ordered. App-only hotfix requires empty SQL and non-null hotfix evidence.

Evidence reference means exactly `{digest, serviceId}`. Nullable fields describe representation, not permission to omit an operational prerequisite. For example, PROD release still requires authenticated DEV acceptance and recovery evidence at the lifecycle gate. Never put secret values in a payload.

The golden canonical file has no trailing newline. Its SHA-256 is `8519f4f30cdd26413a272a9872f4c82f6696eb90439215cfb3103777ff71a3f6`. Any changed sealed input requires a new digest and fresh agreements.

## Lifecycle and holds

Module: [lifecycle-contract.mjs](../scripts/delivery/lifecycle-contract.mjs). Exports `createLifecycleState()`, `validateLifecycleState(state)`, `transitionLifecycle(state,event)` and version/operation/phase/hold constants. Transitions return a separate validated state; they perform no storage or external operation.

State v1 has exactly `schemaVersion`, `activeAttempts`, `publishedTuples`, `hold`, `reconciliationObligation`, `receipts`. `activeAttempts` retains completed history too. There is one outstanding operation globally across app/config and DEV/PROD. Failed and unknown attempts retain exclusive ownership until explicit reconciliation. No time or timeout clears a hold.

Attempt fields are `id`, `target`, `kind`, `ownerId`, `runId`, `expectedPreviousTuple`, `payloadDigest`, `phase`, `intendedOperations`, `observedResults`, `nomination`. A published tuple binds target, app/config SHA, schema prefix, catalog digest and deployment ID. A hold binds kind, owner and attempt. Receipt references bind digest and service ID.

| Event | Required behavior |
| --- | --- |
| `reserve` | Owner claims a fresh attempt, compares expected previous tuple, and takes the integration or release hold. Outstanding work blocks reservation. |
| `intent` | Record unique operation ID and immutable intent reference before performing preparation or mutation. Only `prepare` can occur before the mutation gate. |
| `result` | Record one success, failure or unknown observation for an existing intent. Failure/unknown keeps the hold. |
| `advance` | Follow reserved → prepared → mutating → verifying → succeeded, or enter failed/unknown. Unresolved operations prevent successful progression. |
| `reconcile` | Owner proves workers stopped, inspects actual external tuple and records it before marking a failed/unknown attempt reconciled and releasing its hold. |
| `transfer-hotfix` | Reconcile a failed PROD release and atomically transfer its hold to an app-only hotfix against the observed PROD tuple. |
| `nominate` | Reconciliation owner records or replaces an exact reviewed MR/SHA nomination, with review and immutable receipt. |

Every event requires `actorId` and `receipt`; attempt events bind `attemptId`. Strict event fields and examples are exercised in [lifecycle tests](../scripts/delivery/lifecycle-contract.test.mjs). Entering mutation requires CI, review, prepared-output and compatibility proofs. PROD also requires three agreements and recovery; normal PROD release requires DEV acceptance. Hotfix also requires actual PROD observation, empty SQL and compatible hotfix tests. Success requires smoke and owner acceptance. DEV reconciliation additionally requires protected CI, DEV delivery and the exact nominated candidate SHA.

A successful hotfix creates an obligation pinned to its published SHA. Only the owner's nominated reconciliation may proceed. A crash/restart preserves this obligation. Tests work through P/A/B/C/H with PROD at P and with A/B already applied after a failed release. They reject unrelated successors and wrong nominations. New out-of-order SQL hotfixes remain unsupported.

MR06 must atomically persist each returned state and full event receipt before executing its intent. A caller must not interpret an in-memory transition as a durable reservation. Recovery must authenticate worker termination and actual service state. Proof references and `workersStopped: true` are assertions whose truth later adapters must verify. They are not verified by this pure model.

The MR06 storage implementation lives in [delivery-state.md](delivery-state.md): `scripts/delivery/state-store.mjs` persists the exact lifecycle v1 object plus keyed evidence history and full receipts in one exact-parent commit, confirmed only by remote read-back. It remains disabled outside authorized rehearsals; MR05 isolation, live push credentials, worker/provider authentication, and merge/publishing adapters are explicit remaining gaps there.

## Trusted helper inputs and files

Module: [helper-input-contract.mjs](../scripts/delivery/helper-input-contract.mjs). Example: [valid-helper-input.json](../scripts/delivery/fixtures/helper-input-contract/valid-helper-input.json).

`validateHelperInput(input)` validates strict v1 keys `schemaVersion`, `invocation`, `roots`, `rootsHashes`, `policy`, `candidate`, `target`, `attempt`, `hold`, `privilegedInventory`. It returns a deep-frozen copy.

- Four canonical absolute POSIX roots are required: `approvedExecutableRoot`, `candidateDataRoot`, `approvedToolDependencyRoot`, `privateOutputRoot`. They cannot overlap, alias, traverse or use symlink ancestors.
- Invocation app/config/policy SHAs must match candidate identities and independent protected-policy allowlists. App SHA may differ from policy SHA. Candidate data cannot authorize a target or replace approved root digests.
- Policy owns target identity, approved target-contract digest, root manifest hashes and maximum observation age. Target observation includes source API reference and UTC time; stale/future observations reject relative to the trusted invocation time. Later adapters must supply that clock and observation.
- Attempt binds ID, owner and payload digest. Hold must match attempt/owner and environment kind.
- Inventory has `privilegedImports`, `subprocesses`, `dataReads`, `noRuntimeRewiring: true`. Entries bind root, relative path and SHA-256. Candidate files are data-only. Imports/subprocesses may use only approved executable/tool roots. Private output cannot be read as input.
- `rootManifestDigest(files)` hashes sorted `[path,sha256]` pairs. `verifyRootsOffline({roots,rootsHashes,files})` checks every declared file and actual byte digest, denies missing/unexpected files and symlinks, and requires initially empty output. It reads SQL/catalog bytes without importing them.
- `verifyHelperSnapshot(input,files)` composes identity validation, inventory-to-manifest checks and actual filesystem inspection. Its result also carries the validated roots and inventory so an execution entry can enforce approved identities from the checked copy. Use this composition rather than independently accepting unchecked inventory entries.

Offline inspection is a snapshot, not a race-proof sandbox. MR05 must provide immutable read-only inputs, process/environment isolation and no candidate execution with credentials. MR08 must adapt privileged helpers without runtime rewiring. Filesystem errors reject; callers must sanitize error output before exposing private paths.

MR05 isolation is implemented offline in [delivery-execution-isolation.md](delivery-execution-isolation.md): [`trusted-process.mjs`](../scripts/ci/trusted-process.mjs) per-capability env allowlists and a small caller-git-config allowlist, [`privileged-entry.mjs`](../scripts/delivery/privileged-entry.mjs) snapshot-gated entry with approved node/bash execution identities, [`policy-installation.manifest.json`](../scripts/delivery/policy-installation.manifest.json) pinned closure plus adversarial tests. Account-level CircleCI restrictions and the `ops/delivery-policy` installation remain pending owner actions; unattended execution stays disabled.

## Verification and remaining work

Run these focused tests with the VM heavy wrapper when applicable:

```bash
node --test scripts/delivery/release-contract.test.mjs scripts/delivery/evidence-contract.test.mjs scripts/delivery/lifecycle-contract.test.mjs scripts/delivery/helper-input-contract.test.mjs
```

Tests cover canonical golden bytes, strict versions/fields/types, CI job/run association, human authority and persisted barriers, all five operation kinds, restart/failure/hotfix/reconciliation, root traversal/symlinks, changed files and candidate non-execution. They use synthetic IDs, disposable files and no network or database credentials.

Activation remains blocked on authenticated read-only adapters in MR04, isolated execution in MR05, atomic persistence in MR06, controlled merging in MR07, privileged migration helpers in MR08, and later publishing/recovery/cutover work. Owners must supply verified human IDs, protected policy revisions, target/service identities, freshness policy and secret-version references. No example identity grants authority. Required exact-head hosted CI and independent human review remain merge gates for this implementation.
