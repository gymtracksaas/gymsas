import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import {
  createGitCliTransport,
  createStateStore,
  makeReceipt,
  canonicalJson,
} from './state-store.mjs';
import { transitionLifecycle, createLifecycleState } from './lifecycle-contract.mjs';

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, 'state-store-cli.mjs');

// Synthetic fixture identities only. No live remotes, no credentials.
const COMMITTER = { name: 'Fixture Owner', email: 'fixture@example.invalid' };
const OWNER = 101;
let sequence = 0;
const sha = (c) => c.repeat(40);
const tuple = (target, app = 'a', prefix = 'P') => ({
  target,
  appSha: sha(app),
  configSha: sha('b'),
  schemaPrefix: prefix,
  catalogDigest: 'c'.repeat(64),
  deploymentId: `fixture-${app}`,
});
const makeAttempt = (kind, previous = null, nomination = null) => ({
  id: `attempt-${++sequence}`,
  target: ['prod-release', 'app-only-hotfix'].includes(kind) ? 'prod' : 'dev',
  kind,
  ownerId: OWNER,
  runId: `run-${sequence}`,
  expectedPreviousTuple: previous,
  payloadDigest: 'd'.repeat(64),
  phase: 'reserved',
  intendedOperations: [],
  observedResults: [],
  nomination,
});
const gates = ['ci', 'review', 'prepared', 'compatibility', 'three-agreements', 'recovery', 'dev-acceptance', 'observed-prod', 'empty-sql', 'hotfix-tests'];
const verificationFor = (attemptId) => ({
  workersStoppedEvidence: makeReceipt({ serviceId: `fixture-workers-${++sequence}`, attemptId, event: 'workers-stopped', payload: { fixture: 'synthetic' } }),
  providerInspection: makeReceipt({ serviceId: `fixture-provider-${++sequence}`, attemptId, event: 'provider-inspected', payload: { fixture: 'synthetic' } }),
});

async function git(cwd, args) {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

// Disposable bare remote + trusted working checkout (real git child processes).
async function makeDisposableRemote(t) {
  const root = await mkdtemp(join(tmpdir(), 'gymsas-state-store-'));
  t.after(async () => execFileAsync('rm', ['-rf', root]).catch(() => {}));
  const bare = join(root, 'remote.git');
  const work = join(root, 'work');
  await execFileAsync('git', ['init', '--bare', bare]);
  await execFileAsync('git', ['init', work]);
  await git(work, ['config', 'user.name', 'Fixture Owner']);
  await git(work, ['config', 'user.email', 'fixture@example.invalid']);
  await git(work, ['remote', 'add', 'origin', bare]);
  const transport = createGitCliTransport({ repoDir: work });
  const store = createStateStore({ transport });
  return { root, bare, work, transport, store };
}

async function bootstrapStore(store) {
  const initializationReceipt = makeReceipt({
    serviceId: `fixture-bootstrap-${++sequence}`,
    attemptId: 'bootstrap',
    event: 'bootstrap',
    payload: { fixture: 'synthetic', reason: 'audited first use' },
  });
  return store.bootstrap({
    ownerId: OWNER,
    initializationReceipt,
    writersDisabled: true,
    committer: COMMITTER,
  });
}

async function advanceOk(store, a, phase, proofs = [], publishedTuple = null) {
  const event = {
    type: 'advance', actorId: OWNER, attemptId: a.id, phase,
    proofs: proofs.map((kind) => ({ kind, ref: { digest: 'e'.repeat(64), serviceId: `proof-${++sequence}` } })),
    publishedTuple,
    receipt: null,
  };
  const full = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: a.id, event: 'advance', payload: { fixture: 'synthetic' } });
  event.receipt = { digest: full.digest, serviceId: full.serviceId };
  return store.applyTransition({ event, receipt: full, committer: COMMITTER });
}
async function finish(store, a, publishedTuple) {
  let claim = await advanceOk(store, a, 'prepared');
  claim = await advanceOk(store, a, 'mutating', gates);
  const intent = { type: 'intent', actorId: OWNER, attemptId: a.id, operationId: 'publish', operation: 'deploy' };
  const intentFull = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: a.id, event: 'intent', payload: { fixture: 'synthetic' } });
  claim = await store.applyTransition({ event: { ...intent, receipt: { digest: intentFull.digest, serviceId: intentFull.serviceId } }, receipt: intentFull, committer: COMMITTER });
  const resultFull = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: a.id, event: 'result', payload: { fixture: 'synthetic' } });
  claim = await store.applyTransition({ event: { type: 'result', actorId: OWNER, attemptId: a.id, operationId: 'publish', status: 'success', receipt: { digest: resultFull.digest, serviceId: resultFull.serviceId } }, receipt: resultFull, committer: COMMITTER });
  claim = await advanceOk(store, a, 'verifying');
  return advanceOk(store, a, 'succeeded', ['smoke', 'owner-acceptance', 'protected-ci', 'dev-delivery'], publishedTuple);
}
async function reserveOk(store, a) {
  const full = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  return store.applyTransition({ event: { type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: full.digest, serviceId: full.serviceId } }, receipt: full, committer: COMMITTER });
}

test('bootstrap requires audited owner authorization and writers disabled; missing state blocks normal operation', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await assert.rejects(() => store.readState(), /absent/);
  const receipt = makeReceipt({ serviceId: `fixture-bootstrap-${++sequence}`, attemptId: 'bootstrap', event: 'bootstrap', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.bootstrap({ ownerId: OWNER, initializationReceipt: receipt, writersDisabled: false, committer: COMMITTER }),
    /writersDisabled/,
  );
  const claim = await bootstrapStore(store);
  assert.match(claim.stateCommit, /^[0-9a-f]{40}$/);
  assert.equal(claim.hold, null);
  assert.equal(claim.authority, 'state-only');
  const again = makeReceipt({ serviceId: `fixture-bootstrap-${++sequence}`, attemptId: 'bootstrap', event: 'bootstrap', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.bootstrap({ ownerId: OWNER, initializationReceipt: again, writersDisabled: true, committer: COMMITTER }),
    /already exists/,
  );
  // Restart: reading the same remote again yields the bootstrap commit.
  assert.equal((await store.readState()).commitSha, claim.stateCommit);
});

test('sibling claims: only the exact-parent push that lands gains authority', async (t) => {
  const { store } = await makeDisposableRemote(t);
  const boot = await bootstrapStore(store);
  // Both siblings build on the same parent from pure transitions.
  const base = (await store.readState()).bundle.lifecycle;
  const a = makeAttempt('dev-integration');
  const b = makeAttempt('config-only');
  const nextA = transitionLifecycle(base, { type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: 'a'.repeat(64), serviceId: 'sib-a' } });
  const nextB = transitionLifecycle(base, { type: 'reserve', actorId: OWNER, attempt: b, receipt: { digest: 'b'.repeat(64), serviceId: 'sib-b' } });
  const receiptsA = { schemaVersion: 1, records: [makeReceipt({ serviceId: 'sib-a', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } })] };
  const receiptsB = { schemaVersion: 1, records: [makeReceipt({ serviceId: 'sib-b', attemptId: b.id, event: 'reserve', payload: { fixture: 'synthetic' } })] };
  // Fix receipt digests to match the lifecycle refs.
  receiptsA.records[0] = makeReceipt({ serviceId: 'sib-a', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  nextA.receipts[0].ref = { digest: receiptsA.records[0].digest, serviceId: 'sib-a' };
  receiptsB.records[0] = makeReceipt({ serviceId: 'sib-b', attemptId: b.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  nextB.receipts[0].ref = { digest: receiptsB.records[0].digest, serviceId: 'sib-b' };
  const history = { schemaVersion: 1, records: [] };
  const winner = await store.commitBundle({
    expectedParentSha: boot.stateCommit,
    bundle: { lifecycle: nextA, history, receipts: receiptsA },
    committer: COMMITTER,
  });
  assert.equal(winner.attemptId, a.id);
  await assert.rejects(
    () => store.commitBundle({
      expectedParentSha: boot.stateCommit,
      bundle: { lifecycle: nextB, history, receipts: receiptsB },
      committer: COMMITTER,
    }),
    (error) => error.code === 'STATE_CONFLICT',
  );
  const after = await store.readState();
  assert.equal(after.commitSha, winner.stateCommit);
  assert.equal(after.bundle.lifecycle.hold.attemptId, a.id);
});

test('delayed/stale worker and cross-environment claims are denied; tip unchanged', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const a = makeAttempt('dev-integration');
  await reserveOk(store, a);
  const { commitSha: tipBefore } = await store.readState();
  // Stale worker: different actor completing a's attempt.
  const staleFull = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: a.id, event: 'advance', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'advance', actorId: 999, attemptId: a.id, phase: 'prepared', proofs: [], publishedTuple: null, receipt: { digest: staleFull.digest, serviceId: staleFull.serviceId } },
      receipt: staleFull, committer: COMMITTER,
    }),
    (error) => error.code === 'STATE_DENIED',
  );
  // Cross-environment: a PROD release cannot reserve under the DEV hold.
  const prod = makeAttempt('prod-release');
  const prodFull = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: prod.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'reserve', actorId: OWNER, attempt: prod, receipt: { digest: prodFull.digest, serviceId: prodFull.serviceId } },
      receipt: prodFull, committer: COMMITTER,
    }),
    (error) => error.code === 'STATE_DENIED',
  );
  assert.equal((await store.readState()).commitSha, tipBefore);
});

test('lost accepted-push response is confirmed by read-back; resolve-uncertain never pushes', async (t) => {
  const { store, transport, work } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const a = makeAttempt('dev-integration');
  const full = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  const event = { type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: full.digest, serviceId: full.serviceId } };
  const wrapped = {
    ...transport,
    push: async (args) => {
      await transport.push(args);
      throw new Error('simulated lost push response');
    },
  };
  const lossyStore = createStateStore({ transport: wrapped });
  const claim = await lossyStore.applyTransition({ event, receipt: full, committer: COMMITTER });
  const { commitSha } = await store.readState();
  assert.equal(claim.stateCommit, commitSha, 'confirmed by fetched exact commit, not by push response');
  const remoteTip = (await git(work, ['ls-remote', 'origin', 'refs/heads/ops/delivery-state'])).split(/\s+/)[0];
  assert.equal(remoteTip, commitSha, 'the exact claim commit is the remote tip');
  const resolved = await store.resolveUncertain({ proposedCommitSha: commitSha });
  assert.equal(resolved.confirmed, true);
  const unresolved = await store.resolveUncertain({ proposedCommitSha: '0'.repeat(40) });
  assert.equal(unresolved.confirmed, false);
  assert.equal(unresolved.observedTipSha, commitSha);
});

test('illegal transition, missing full receipt and secret-like payload deny without a commit', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const a = makeAttempt('dev-integration');
  await reserveOk(store, a);
  const { commitSha: tipBefore } = await store.readState();
  // Illegal: reserved -> succeeded directly.
  const full = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: a.id, event: 'advance', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'advance', actorId: OWNER, attemptId: a.id, phase: 'succeeded', proofs: [], publishedTuple: tuple('dev'), receipt: { digest: full.digest, serviceId: full.serviceId } },
      receipt: full, committer: COMMITTER,
    }),
    (error) => error.code === 'STATE_DENIED',
  );
  // Full receipt does not match the event reference.
  const other = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: a.id, event: 'advance', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'advance', actorId: OWNER, attemptId: a.id, phase: 'prepared', proofs: [], publishedTuple: null, receipt: { digest: other.digest, serviceId: other.serviceId } },
      receipt: { ...other, serviceId: 'tampered-service' }, committer: COMMITTER,
    }),
    (error) => error.code === 'STATE_DENIED',
  );
  // Tampered digest.
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'advance', actorId: OWNER, attemptId: a.id, phase: 'prepared', proofs: [], publishedTuple: null, receipt: { digest: '9'.repeat(64), serviceId: other.serviceId } },
      receipt: { ...other, digest: '9'.repeat(64) }, committer: COMMITTER,
    }),
    (error) => error.code === 'STATE_DENIED',
  );
  // Secrets are never stored.
  assert.throws(() => makeReceipt({ serviceId: 'x', attemptId: 'y', event: 'z', payload: { api_token: 'nope' } }), (error) => error.code === 'STATE_DENIED');
  assert.equal((await store.readState()).commitSha, tipBefore);
});

// In-memory fake transport for outage / corrupt-state unit cases.
function fakeTransport({ tip = 'a'.repeat(40), files = null, failFetch = false } = {}) {
  const state = { tip, files, pushes: 0 };
  return {
    state,
    async readPending() { return state.pending ?? null; },
    async recordPending(proposal) {
      assert.equal(state.pending ?? null, null);
      state.pending = structuredClone(proposal);
    },
    async clearPending() { state.pending = null; },
    async fetchTip() {
      if (failFetch) { const e = new Error('down'); e.code = 'STATE_OUTAGE'; throw e; }
      return { tipSha: state.tip };
    },
    async readFiles() { return state.files; },
    async createCommit() { return { commitSha: 'b'.repeat(40) }; },
    async push() { state.pushes += 1; return { pushed: true }; },
  };
}

test('state outage blocks the next mutation and performs no push', async () => {
  const transport = fakeTransport({ failFetch: true });
  const store = createStateStore({ transport });
  const event = { type: 'reserve', actorId: OWNER, attempt: makeAttempt('dev-integration'), receipt: { digest: 'c'.repeat(64), serviceId: 's' } };
  const full = makeReceipt({ serviceId: 's', attemptId: event.attempt.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({ event: { ...event, receipt: { digest: full.digest, serviceId: 's' } }, receipt: full, committer: COMMITTER }),
    (error) => error.code === 'STATE_OUTAGE',
  );
  assert.equal(transport.state.pushes, 0);
});

test('unknown schema versions and corrupt state deny operation', async () => {
  const lifecycle = createLifecycleState();
  const files = {
    'state/v1/lifecycle.json': canonicalJson({ ...lifecycle, schemaVersion: 999 }),
    'state/v1/evidence-history.json': canonicalJson({ schemaVersion: 1, records: [] }),
    'state/v1/receipts.json': canonicalJson({ schemaVersion: 1, records: [] }),
  };
  const store = createStateStore({ transport: fakeTransport({ files }) });
  await assert.rejects(() => store.readState(), (error) => error.code === 'STATE_CORRUPT');
  const corruptStore = createStateStore({
    transport: fakeTransport({ files: { ...files, 'state/v1/lifecycle.json': '{not json' } }),
  });
  await assert.rejects(() => corruptStore.readState(), (error) => error.code === 'STATE_CORRUPT');
  const missingStore = createStateStore({
    transport: fakeTransport({ files: { 'state/v1/lifecycle.json': canonicalJson(lifecycle) } }),
  });
  await assert.rejects(() => missingStore.readState(), (error) => error.code === 'STATE_CORRUPT');
});

const HISTORY_SUBJECT = 'a'.repeat(40);
const historyEntry = (noteId, authorId = 201) => ({ noteId, authorId, subject: HISTORY_SUBJECT, mrId: 12, contentHash: 'e'.repeat(64) });
async function initHistory(store) {
  const initializationReceipt = makeReceipt({ serviceId: `fixture-history-init-${++sequence}`, attemptId: 'bootstrap', event: 'history-init', payload: { fixture: 'synthetic' } });
  return store.applyHistoryUpdate({
    projectId: 880001, mrId: 12, kind: 'review', subject: HISTORY_SUBJECT,
    observationUpdate: { complete: true, approvals: [historyEntry(5001)], revocations: [] },
    initialization: { ownerId: OWNER, receipt: initializationReceipt, reason: 'audited first use' },
    committer: COMMITTER,
  });
}

test('history: first use needs audited initialization; denial updates persist across restart', async (t) => {
  const { store, transport } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  // No silent first use.
  await assert.rejects(
    () => store.applyHistoryUpdate({
      projectId: 880001, mrId: 12, kind: 'review', subject: HISTORY_SUBJECT,
      observationUpdate: { complete: true, approvals: [], revocations: [] },
      committer: COMMITTER,
    }),
    /audited first-use/,
  );
  const first = await initHistory(store);
  assert.equal(first.historyRevision, 1);
  // A denied collector result still hands over a complete update with a
  // newly observed revocation: it must persist, not be discarded.
  const deniedUpdateClaim = await store.applyHistoryUpdate({
    projectId: 880001, mrId: 12, kind: 'review', subject: HISTORY_SUBJECT,
    observationUpdate: { complete: true, approvals: [historyEntry(5001)], revocations: [historyEntry(5002)] },
    committer: COMMITTER,
  });
  assert.equal(deniedUpdateClaim.historyRevision, 2);
  // Restart: fresh store instance over the same remote sees the barrier.
  const restarted = createStateStore({ transport });
  const { bundle } = await restarted.readState();
  const record = bundle.history.records.find((r) => r.key === `gitlab:880001:12:review:${HISTORY_SUBJECT}`);
  assert.deepEqual(record.priorObserved.revocations.map((e) => e.noteId), [5002]);
  assert.equal(record.revision, 2);
  // Dropping a prior observation is denied.
  await assert.rejects(
    () => restarted.applyHistoryUpdate({
      projectId: 880001, mrId: 12, kind: 'review', subject: HISTORY_SUBJECT,
      observationUpdate: { complete: true, approvals: [], revocations: [] },
      committer: COMMITTER,
    }),
    /drops prior observation/,
  );
  // Incomplete history is never stored as complete.
  await assert.rejects(
    () => restarted.applyHistoryUpdate({
      projectId: 880001, mrId: 12, kind: 'review', subject: HISTORY_SUBJECT,
      observationUpdate: { complete: false, approvals: [], revocations: [] },
      committer: COMMITTER,
    }),
    /complete must be true/,
  );
  // Wrong subject binding is denied.
  await assert.rejects(
    () => restarted.applyHistoryUpdate({
      projectId: 880001, mrId: 12, kind: 'review', subject: HISTORY_SUBJECT,
      observationUpdate: { complete: true, approvals: [{ ...historyEntry(5003), subject: 'f'.repeat(40) }], revocations: [] },
      committer: COMMITTER,
    }),
    /subject does not match/,
  );
});

test('history: subject change creates a new record and preserves prior observations', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  await initHistory(store);
  const otherSubject = 'd'.repeat(40);
  const initializationReceipt = makeReceipt({ serviceId: `fixture-history-init-${++sequence}`, attemptId: 'bootstrap', event: 'history-init', payload: { fixture: 'synthetic' } });
  await store.applyHistoryUpdate({
    projectId: 880001, mrId: 12, kind: 'review', subject: otherSubject,
    observationUpdate: { complete: true, approvals: [{ noteId: 6001, authorId: 201, subject: otherSubject, mrId: 12, contentHash: 'e'.repeat(64) }], revocations: [] },
    initialization: { ownerId: OWNER, receipt: initializationReceipt, reason: 'audited first use for new subject' },
    committer: COMMITTER,
  });
  const { bundle } = await store.readState();
  assert.equal(bundle.history.records.length, 2);
  const original = bundle.history.records.find((r) => r.subject === HISTORY_SUBJECT);
  assert.deepEqual(original.priorObserved.approvals.map((e) => e.noteId), [5001]);
});

test('hotfix success retains its reconciliation obligation; only nominated work proceeds', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  // Seed published tuples through a bootstrap-adjacent direct bundle commit:
  // use a completed dev-integration to publish DEV, then reconcile setup is
  // exercised only via the lifecycle paths below for PROD.
  const prod = tuple('prod', 'a', 'P');
  // Seed published tuples via an exact-parent bundle commit (fixture setup).
  const booted = await store.readState();
  const seeded = structuredClone(booted.bundle.lifecycle);
  seeded.publishedTuples = [prod, tuple('dev', 'b', 'P,A,B')];
  await store.commitBundle({
    expectedParentSha: booted.commitSha,
    bundle: { lifecycle: seeded, history: booted.bundle.history, receipts: booted.bundle.receipts },
    committer: COMMITTER,
  });
  const release = makeAttempt('prod-release', prod);
  let claim = await reserveOk(store, release);
  claim = await advanceOk(store, release, 'unknown');
  assert.equal(claim.phase, 'unknown');
  assert.ok(claim.hold, 'failed/unknown attempt retains its hold');
  // Reconcile without worker/provider verification receipts is denied.
  const reconcileEvent = { type: 'reconcile', actorId: OWNER, attemptId: release.id, workersStopped: true, observedTuple: prod };
  const reconcileFull = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: release.id, event: 'reconcile', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({ event: { ...reconcileEvent, receipt: { digest: reconcileFull.digest, serviceId: reconcileFull.serviceId } }, receipt: reconcileFull, committer: COMMITTER }),
    /reconciliationVerification/,
  );
  // Transfer the hold to an app-only hotfix with verification receipts.
  const hotfix = makeAttempt('app-only-hotfix', prod);
  // transfer-hotfix appends its lifecycle receipt to the incoming hotfix
  // attempt (reserve), not to the reconciled release attempt, so the full
  // receipt must bind the hotfix attempt.
  const transferFull = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: hotfix.id, event: 'transfer-hotfix', payload: { fixture: 'synthetic' } });
  claim = await store.applyTransition({
    event: { type: 'transfer-hotfix', actorId: OWNER, attemptId: release.id, attempt: hotfix, workersStopped: true, observedTuple: prod, receipt: { digest: transferFull.digest, serviceId: transferFull.serviceId } },
    receipt: transferFull,
    reconciliationVerification: verificationFor(release.id),
    committer: COMMITTER,
  });
  assert.equal(claim.hold.attemptId, hotfix.id);
  claim = await finish(store, hotfix, tuple('prod', 'f', 'P'));
  assert.equal(claim.lifecycle.reconciliationObligation.hotfixSha, sha('f'));
  assert.equal(claim.hold, null);
  // Unrelated work is blocked while the obligation stands.
  const { commitSha: tipBefore } = await store.readState();
  const unrelated = makeAttempt('dev-integration', tuple('dev', 'b', 'P,A,B'));
  const unrelatedFull = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: unrelated.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'reserve', actorId: OWNER, attempt: unrelated, receipt: { digest: unrelatedFull.digest, serviceId: unrelatedFull.serviceId } },
      receipt: unrelatedFull, committer: COMMITTER,
    }),
    (error) => error.code === 'STATE_DENIED',
  );
  assert.equal((await store.readState()).commitSha, tipBefore);
  // Nominate and complete only the nominated reconciliation.
  const nomination = { mrId: 77, candidateSha: sha('e') };
  const nominateFull = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: hotfix.id, event: 'nominate', payload: { fixture: 'synthetic' } });
  claim = await store.applyTransition({
    event: { type: 'nominate', actorId: OWNER, nomination, reviewRef: { digest: 'a'.repeat(64), serviceId: `review-${++sequence}` }, receipt: { digest: nominateFull.digest, serviceId: nominateFull.serviceId } },
    receipt: nominateFull, committer: COMMITTER,
  });
  const reconciliation = makeAttempt('dev-reconciliation', tuple('dev', 'b', 'P,A,B'), nomination);
  await reserveOk(store, reconciliation);
  claim = await finish(store, reconciliation, tuple('dev', 'e', 'P,A,B'));
  assert.equal(claim.lifecycle.reconciliationObligation, null);
});

test('CLI read and resolve-uncertain operate against a disposable remote', async (t) => {
  const { store, work } = await makeDisposableRemote(t);
  const claim = await bootstrapStore(store);
  const runCli = (args) => execFileAsync('node', [CLI, ...args]);
  const { stdout } = await runCli(['read', '--repo', work]);
  const summary = JSON.parse(stdout);
  assert.equal(summary.stateCommit, claim.stateCommit);
  assert.equal(summary.authority, 'state-only');
  const ok = await runCli(['resolve-uncertain', '--repo', work, '--proposed-commit', claim.stateCommit]);
  assert.equal(JSON.parse(ok.stdout).confirmed, true);
  await assert.rejects(
    () => runCli(['resolve-uncertain', '--repo', work, '--proposed-commit', '0'.repeat(40)]),
    (error) => error.code === 1,
  );
  const denied = await runCli(['read', '--repo', work, '--branch', 'ops/nonexistent-state']).catch((error) => error);
  assert.equal(denied.code, 1);
  assert.equal(JSON.parse(denied.stdout).code, 'STATE_DENIED');
});
