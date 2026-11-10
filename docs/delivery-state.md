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

1. Requires no unresolved controller journal entry, then validates the complete
   bundle (lifecycle + history + receipts, including
   that every lifecycle receipt reference has a stored full receipt whose
   `attemptId` and `event` match the lifecycle receipt, and that every
   history-initialization receipt has a stored full record).
2. Re-fetches the remote tip and requires it to equal `expectedParentSha`
   (`null` only for the bootstrap root commit).
3. Creates a commit whose **sole parent** is that tip (git plumbing:
   blob/tree/commit-tree), persists a local pending ref before attempting the
   push, and pushes ordinarily (`git push`, never `--force`, no rebase, no merge).
4. **Reads the remote tip back in every case** — success, rejection, or a
   lost push response. The claim is confirmed only when the observed tip
   equals the proposed commit. A lost accepted-push response is therefore
   proven by the fetched exact commit. Its files are read and validated at that
   SHA before clearing the pending ref. A failed push with a changed tip is
   reported as a conflict; any other mismatch or unavailable read-back is
   uncertain. Both retain the pending ref and block another mutation.
   A push is never retried blindly.

An in-memory transition is never a reservation: sibling claims built on the
same parent race on the push, exactly one lands, and the loser observes
`STATE_CONFLICT`. If a push was attempted, its journal must also be reconciled
before another mutation. A pre-push stale-parent conflict needs only a fresh
read and re-evaluation.

The Git transport stores the pending commit under
`refs/delivery-pending/<sha256(remote + NUL + branch)>` in the controller's
Git repository. The commit pins its expected parent and survives process
restart and Git garbage collection. Creation is compare-and-swap, so a second
worker sharing the controller cannot replace an unresolved proposal. Do not
delete or replace this repository, change the remote alias, or switch to a
fresh clone to bypass the journal. Separate controllers still rely on the
remote fast-forward race; owner-enforced controller identity/isolation remains
an activation requirement. Custom transports must implement durable
`readPending`, `recordPending` (exclusive creation), and `clearPending`
(compare-and-swap) methods; the in-memory implementations in tests are fixtures
only.

### Transitions

`applyTransition({event, receipt, extraReceipts, reconciliationVerification,
committer})` reads committed state, applies `transitionLifecycle`, merges the
full receipt record for the event, and commits through `commitBundle`. The
full receipt must match the event's receipt reference and event type; the
authoritative attempt/event binding is enforced when the bundle is validated
against the lifecycle receipt the transition appends. `extraReceipts` have no
lifecycle reference, so each is bound to the event's attempt and event type
before it is persisted; events with no attempt context (`nominate`) reject
extra receipts. Durable intent (the new state, including journaled
`intendedOperations`) is therefore persisted **before** any caller could
perform the external operation the intent describes. State outage, missing
state, corrupt state, or an illegal transition denies the operation and
performs no push.

For `reconcile` and `transfer-hotfix`, `reconciliationVerification`
(`workersStoppedEvidence` and `providerInspection` full receipt records) is
additionally required, bound to the reconciled attempt (`event.attemptId`), and
persisted. These records make the caller's worker-termination and
provider-inspection assertions auditable; this store cannot prove their truth
(see integration gaps). Release or transfer of a hold on the basis of
`workersStopped: true` alone is not possible through this API. Passing
`reconciliationVerification` for any other event type is denied; the CLI
rejects `reconcile`/`transfer-hotfix` without `--verification-file` before it
calls the store. Note that `transfer-hotfix` appends its lifecycle receipt to
the incoming hotfix attempt (the `reserve` inside the transfer), so the full
transfer receipt is bound to the hotfix attempt, while the verification
receipts remain bound to the reconciled release attempt.

### Evidence history

`applyHistoryUpdate({service, projectId, mrId, kind, subject,
observationUpdate, initialization, committer})` persists the GitLab
collector's `observationUpdate` ([evidence-collection.md](evidence-collection.md))
on **both accepted and denied** collector results. Records are keyed
`gitlab:<projectId>:<mrId>:<kind>:<subject>`; each entry's subject/MR must
match the record key, `complete` must be true, and every previously observed
entry must survive byte-for-byte in the same bucket (approvals vs
revocations). A changed `contentHash`/`authorId`/subject/MR is an edited
note, and moving an entry between buckets is a changed observation; both
deny rather than overwrite a deletion/edit/revocation barrier.
A subject change creates a **new** record and preserves prior subjects'
records. First use of a record requires an audited initialization
(`ownerId`, full receipt, reason); missing, unreadable, or incomplete
history is denied and never silently becomes an empty complete history.
Every update increments the record's `revision`.

### Bootstrap and recovery commands

`scripts/delivery/state-store-cli.mjs` exposes `read`, `bootstrap`,
`apply-transition`, `apply-history`, and `resolve-uncertain`. Flags accept
`--name value` or `--name=value`; the boolean flags `--writers-disabled` and
`--initialize` also accept an explicit `true`/`false` (with or without `=`).
Bootstrap creates the branch as a root commit only when the branch is absent,
with `--owner-id`, an initialization receipt file, and `--writers-disabled`;
normal operation treats an absent branch as a blocker. `apply-transition`
requires `--event-file` and `--receipt-file`; `reconcile` and
`transfer-hotfix` additionally require `--verification-file` containing
`workersStoppedEvidence` and `providerInspection` full receipt records, and
passing `--verification-file` for any other event type is denied.
`apply-history` requires `--update-file`; first use requires `--initialize`
with `--owner-id`, `--receipt-file`, and `--reason`. `resolve-uncertain` is
read-back only: it reports whether `--proposed-commit` is the current remote
tip and never pushes. It reads the bundle directly from that verified SHA,
never from a second tip fetch. If a pending proposal exists, recovery must
name that exact proposal. Successful validation clears its journal; a mismatch
leaves it intact. An uncertain error includes `proposedCommitSha` and
`expectedParentSha` in CLI JSON. `read` remains available for inspection.
If the proposal never landed or the branch has advanced, automatic recovery
cannot confirm it and writes remain blocked. There is deliberately no automatic
abandon/retry command: an owner must stop writers, inspect any outstanding push
and the remote history, preserve the proposal, and authorize journal recovery
before further writes. The CLI prints one JSON object per invocation, exits
non-zero on denial, and never echoes file contents or payloads.

### Handoff to #7 and #9

Confirmed claims return `{stateCommit, parentSha, hold, attemptId,
payloadDigest, phase, durableIntent, evidenceHistoryRevision,
authority: 'state-only'}`. Consumers must treat this as **state
provenance, not mutation authority**: they must re-fetch committed state,
re-verify current evidence (including a fresh history read-back), and
authenticate worker/provider observations themselves. Candidate-supplied
proof booleans never grant authority at this layer.

## Integration gaps (explicit, not activation-ready)

- **MR05 isolation remains unintegrated.** The transport interface
  (`fetchTip`, `readFiles`, `createCommit`, `push`, `readPending`,
  `recordPending`, `clearPending`) takes no tokens, and
  `createGitCliTransport` reaches only remotes available without
  candidate-supplied credentials (disposable local remotes in tests). MR05
  as merged does **not** satisfy the remaining gap: it exposes no `state`
  capability or credentialed state-push adapter, and this transport is not
  MR05-isolated. It inherits `PATH`/`HOME` and ambient git configuration
  (no forced `GIT_CONFIG_NOSYSTEM`/`GLOBAL`/`SYSTEM`, no `-c` overrides, no
  approved absolute executable), performs no helper-snapshot verification or
  private-output-root/cwd/drain semantics, and is absent from the
  `policy-installation.manifest.json` / `ops/delivery-policy` closure. A live
  GitLab push therefore requires a later owner-authorized integration: a
  narrow `state` capability/askpass adapter (or a documented equivalent
  owner-run route), `runPrivileged` wiring, and policy-closure inclusion.
  Merging MR05 or this code does not provide it. Remote/branch/binary
  argument restrictions (git option, refspec and `ext::` rejection) are
  defense-in-depth only, not a substitute for that boundary.
- **Worker/provider verification.** State ownership alone cannot stop a
  request already accepted by a provider. Before releasing or transferring
  a hold, the caller must authenticate actual worker termination and
  inspect outstanding requests/results; unknown outcomes retain their hold.
  This store records the caller's verification receipts but does not
  authenticate them.
- **No live rehearsal.** Tests
  (`scripts/delivery/state-store.test.mjs`,
  `scripts/delivery/state-store-cli.test.mjs`,
  `scripts/delivery/state-store-review-regression.test.mjs`) run against a
  disposable bare git remote with real child-process git operations and
  synthetic fixture identities, including concurrent sibling pushes, separate
  CLI processes, and a real `SIGKILL` after an accepted push. They prove the
  storage protocol, not live GitLab permissions, target state, or provider
  behavior. GitLab file-update APIs and SQL advisory locks are not substitutes
  for this exact-parent reservation and are not used here.
- **Merge and publishing adapters (#7, #9)** are separate packages that
  must consume confirmed claims as described above; they are not present
  in this package.

## Verification

```bash
node --test scripts/delivery/state-store.test.mjs scripts/delivery/state-store-cli.test.mjs scripts/delivery/state-store-review-regression.test.mjs
node --test scripts/delivery/lifecycle-contract.test.mjs scripts/delivery/evidence-contract.test.mjs scripts/delivery/evidence-collector.test.mjs
```

Coverage: audited bootstrap and missing-state blockers; sibling claims
(sequential and concurrent) where only the landed exact-parent push gains
authority; delayed/stale workers and cross-environment claims denied with the
tip unchanged; a lost accepted-push response confirmed by read-back; read,
commit, and post-push read-back outages blocking the mutation (a post-push
read-back outage is `STATE_UNCERTAIN`, retains the proposed commit and parent,
and blocks the next mutation across a fresh process until exact-SHA recovery);
unknown schema versions and corrupt/missing files; illegal
transitions, receipt attempt/event binding, extra-receipt binding,
reconciliation-verification attempt binding, and secret-like payloads denied
without a commit; history first-use initialization, denial-update persistence
and byte-for-byte approval/revocation barriers across restart,
dropped/edited/moved-prior-observation and incomplete-history denials,
wrong-subject binding, and subject-change preservation; the full hotfix →
obligation → nominated-reconciliation path through persisted commits; and CLI
read / resolve-uncertain, bootstrap/history flag forms, and reconciliation
verification behavior.
