# Delivery state store (MR06)

MR06 implements the atomic durable state and persistent lifecycle holds for
issue #6 (final delivery plan MR06, sections 6–8). This is **disabled outside
explicitly authorized rehearsals**: the modules below are not wired to CI,
the merge adapter (#7), migration helpers (#8), publishing (#9), or any live
service, and they hold no credentials. Merging this code does not enable
live delivery and does not authorize service-setting changes, credentials,
or hosted writes. Operational activation remains blocked on MR05 isolation,
MR07–MR11 proofs, and the supervised MR12 cutover under owner authorization.

## What this module does

`scripts/delivery/state-store.mjs` persists the merged MR03 lifecycle v1
object **unchanged** — it reuses `transitionLifecycle`,
`validateLifecycleState`, and `createLifecycleState` from
[lifecycle-contract.mjs](../scripts/delivery/lifecycle-contract.mjs) and
adds storage around that pure model rather than a second state machine.
There is one outstanding operation globally across app/config and DEV/PROD;
failed and unknown attempts retain their exclusive hold until explicit
reconciliation. No timeout, TTL, or clock clears a hold.

Three versioned files are committed **atomically** (one commit) on the
protected state branch (default `ops/delivery-state`):

| File | Contents |
| --- | --- |
| `state/v1/lifecycle.json` | The exact MR03 lifecycle v1 object: `schemaVersion`, `activeAttempts`, `publishedTuples`, `hold`, `reconciliationObligation`, `receipts`. Unknown schema versions deny operation. |
| `state/v1/evidence-history.json` | GitLab `priorObserved` history records, keyed by service/project/MR/kind/subject (see below). |
| `state/v1/receipts.json` | Full immutable receipt records backing every `{digest, serviceId}` reference in the lifecycle state and every history initialization. |

Files use canonical JSON (sorted keys, no insignificant whitespace). No
secrets or business records are stored: receipt payloads containing
secret-like keys (`token`, `secret`, `password`, `api_key`, `credential`,
…) are denied, and receipt digests are
`SHA-256(canonical({serviceId, attemptId, event, payload}))`.

### Exact-parent commits, confirmed only by read-back

`commitBundle({expectedParentSha, bundle, committer})` is the single commit
path. It:

1. Validates the complete bundle (lifecycle + history + receipts, including
   that every lifecycle receipt reference has a stored full receipt).
2. Re-fetches the remote tip and requires it to equal `expectedParentSha`
   (`null` only for the bootstrap root commit).
3. Creates a commit whose **sole parent** is that tip (git plumbing:
   blob/tree/commit-tree) and pushes ordinarily (`git push`, never
   `--force`, no rebase, no merge).
4. **Reads the remote tip back in every case** — success, rejection, or a
   lost push response. The claim is confirmed only when the observed tip
   equals the proposed commit. A lost accepted-push response is therefore
   proven by the fetched exact commit; a rejected push whose tip moved is a
   conflict; any other mismatch is uncertain and blocks further operation.
   A push is never retried blindly.

An in-memory transition is never a reservation: sibling claims built on the
same parent race on the push, exactly one lands, and the loser observes
`STATE_CONFLICT` and must re-read and re-evaluate against fresh state.

### Transitions

`applyTransition({event, receipt, extraReceipts, reconciliationVerification,
committer})` reads committed state, applies `transitionLifecycle`, merges the
full receipt record for the event (which must match the event's receipt
reference and attempt), and commits through `commitBundle`. Durable intent
(the new state, including journaled `intendedOperations`) is therefore
persisted **before** any caller could perform the external operation the
intent describes. State outage, missing state, corrupt state, or an illegal
transition denies the operation and performs no push.

For `reconcile` and `transfer-hotfix`, `reconciliationVerification`
(`workersStoppedEvidence` and `providerInspection` full receipt records) is
additionally required and persisted. These records make the caller's
worker-termination and provider-inspection assertions auditable; this store
cannot prove their truth (see integration gaps). Release or transfer of a
hold on the basis of `workersStopped: true` alone is not possible through
this API.

### Evidence history

`applyHistoryUpdate({service, projectId, mrId, kind, subject,
observationUpdate, initialization, committer})` persists the GitLab
collector's `observationUpdate` ([evidence-collection.md](evidence-collection.md))
on **both accepted and denied** collector results. Records are keyed
`gitlab:<projectId>:<mrId>:<kind>:<subject>`; each entry's subject/MR must
match the record key, `complete` must be true, and an update may never drop
a previously observed note ID (deletion/edit/revocation barriers survive).
A subject change creates a **new** record and preserves prior subjects'
records. First use of a record requires an audited initialization
(`ownerId`, full receipt, reason); missing, unreadable, or incomplete
history is denied and never silently becomes an empty complete history.
Every update increments the record's `revision`.

### Bootstrap and recovery commands

`scripts/delivery/state-store-cli.mjs` exposes `read`, `bootstrap`,
`apply-transition`, `apply-history`, and `resolve-uncertain`. Bootstrap
creates the branch as a root commit only when the branch is absent, with
`--owner-id`, an initialization receipt file, and `--writers-disabled`;
normal operation treats an absent branch as a blocker. `resolve-uncertain`
is read-back only: it reports whether `--proposed-commit` is the current
remote tip and never pushes. The CLI prints one JSON object per invocation,
exits non-zero on denial, and never echoes file contents or payloads.

### Handoff to #7 and #9

Confirmed claims return `{stateCommit, parentSha, hold, attemptId,
payloadDigest, phase, durableIntent, evidenceHistoryRevision,
authority: 'state-only'}`. Consumers must treat this as **state
provenance, not mutation authority**: they must re-fetch committed state,
re-verify current evidence (including a fresh history read-back), and
authenticate worker/provider observations themselves. Candidate-supplied
proof booleans never grant authority at this layer.

## Integration gaps (explicit, not activation-ready)

- **Credentials and isolation (#5, not yet integrated).** The transport
  interface (`fetchTip`, `readFiles`, `createCommit`, `push`) takes no
  tokens. `createGitCliTransport` runs `git` in a trusted checkout and only
  reaches remotes available without candidate-supplied credentials
  (disposable local remotes in tests). Live GitLab push authentication,
  protected-branch permissions, and candidate isolation must be supplied by
  the MR05 trusted execution environment behind this same interface.
- **Worker/provider verification.** State ownership alone cannot stop a
  request already accepted by a provider. Before releasing or transferring
  a hold, the caller must authenticate actual worker termination and
  inspect outstanding requests/results; unknown outcomes retain their hold.
  This store records the caller's verification receipts but does not
  authenticate them.
- **No live rehearsal.** Tests
  (`scripts/delivery/state-store.test.mjs`) run against a disposable bare
  git remote with real child-process git operations and synthetic fixture
  identities. They prove the storage protocol, not live GitLab permissions,
  target state, or provider behavior. GitLab file-update APIs and SQL
  advisory locks are not substitutes for this exact-parent reservation and
  are not used here.
- **Merge and publishing adapters (#7, #9)** are separate packages that
  must consume confirmed claims as described above; they are not present
  in this package.

## Verification

```bash
node --test scripts/delivery/state-store.test.mjs
node --test scripts/delivery/lifecycle-contract.test.mjs scripts/delivery/evidence-contract.test.mjs scripts/delivery/evidence-collector.test.mjs
```

Coverage: audited bootstrap and missing-state blockers; sibling claims
where only the landed exact-parent push gains authority; delayed/stale
workers and cross-environment claims denied with the tip unchanged; a lost
accepted-push response confirmed by read-back; state outage with no push;
unknown schema versions and corrupt/missing files; illegal transitions,
receipt mismatches, and secret-like payloads denied without a commit;
history first-use initialization, denial-update persistence and revocation
barriers across restart, dropped/prior-observation and incomplete-history
denials, wrong-subject binding, and subject-change preservation; the full
hotfix → obligation → nominated-reconciliation path through persisted
commits; and CLI read / resolve-uncertain behavior.
