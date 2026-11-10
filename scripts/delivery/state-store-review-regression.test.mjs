// Review-finding regression tests for MR06 (issue #6).
//
// Scope: the atomic state store's durable history and receipt boundaries.
// These tests target the offline review findings recorded for the final
// delivery plan (sections 4 and 6-8) and the shared-trust/concurrency gap
// report, namely:
//   - mutated prior history: a previously observed note's contentHash,
//     authorId, subject/MR or approval/revocation list placement must not be
//     rewriteable through a later observationUpdate;
//   - mismatched receipts: a stored full receipt must bind the lifecycle
//     receipt's attempt and event, and reconciliation verification receipts
//     must belong to the attempt being reconciled/transferred;
//   - concurrency/restart: only one exact-parent sibling claim lands, a
//     delayed worker must re-read, lost/ambiguous push responses are
//     reconciled by read-back, and blockers survive a real process restart.
//
// Synthetic fixture identities only. No live remotes, credentials, provider
// operations, merges or publishing. The tests are inert: they exercise the
// disabled state-store library/CLI against disposable local git remotes.
//
// All tests below pass on the current candidate; they lock the enforced
// contracts in place. A regression that makes one fail is an integration
// finding for the implementation owner, not a reason to weaken the assertion.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import {
  createGitCliTransport,
  createStateStore,
  makeReceipt,
  canonicalJson,
} from './state-store.mjs';
import { createLifecycleState, transitionLifecycle } from './lifecycle-contract.mjs';

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, 'state-store-cli.mjs');
const STATE_STORE_URL = pathToFileURL(join(here, 'state-store.mjs')).href;

// Synthetic fixture identities only.
const COMMITTER = { name: 'Fixture Owner', email: 'fixture@example.invalid' };
const OWNER = 101;
const PROJECT = 880001;
const MR = 12;
const SUBJECT = 'a'.repeat(40);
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
const historyEntry = (noteId, overrides = {}) => ({
  noteId,
  authorId: 201,
  subject: SUBJECT,
  mrId: MR,
  contentHash: 'e'.repeat(64),
  ...overrides,
});
const emptyHistory = () => ({ schemaVersion: 1, records: [] });
const emptyReceipts = () => ({ schemaVersion: 1, records: [] });
const isDenied = (error) => error.code === 'STATE_DENIED';

async function git(cwd, args) {
  const { stdout } = await execFileAsync('git', args, { cwd });
  return stdout.trim();
}

async function makeDisposableRemote(t) {
  const root = await mkdtemp(join(tmpdir(), 'gymsas-state-regression-'));
  t.after(async () => rm(root, { recursive: true, force: true }).catch(() => {}));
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

async function reserveOk(store, a) {
  const full = makeReceipt({ serviceId: `fixture-receipt-${++sequence}`, attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  return store.applyTransition({
    event: { type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: full.digest, serviceId: full.serviceId } },
    receipt: full,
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

async function initHistory(store, approvals = [historyEntry(5001)], revocations = []) {
  const initializationReceipt = makeReceipt({
    serviceId: `fixture-history-init-${++sequence}`,
    attemptId: 'bootstrap',
    event: 'history-init',
    payload: { fixture: 'synthetic' },
  });
  return store.applyHistoryUpdate({
    projectId: PROJECT,
    mrId: MR,
    kind: 'review',
    subject: SUBJECT,
    observationUpdate: { complete: true, approvals, revocations },
    initialization: { ownerId: OWNER, receipt: initializationReceipt, reason: 'audited first use' },
    committer: COMMITTER,
  });
}

function fakeTransport({ tip = 'a'.repeat(40), files = null, failFetch = false, failRead = false, failCommit = false } = {}) {
  const state = { tip, files, pushes: 0, fetches: 0 };
  return {
    state,
    async readPending() { return state.pending ?? null; },
    async recordPending(proposal) {
      assert.equal(state.pending ?? null, null);
      state.pending = structuredClone(proposal);
    },
    async clearPending() { state.pending = null; },
    async fetchTip() {
      state.fetches += 1;
      if (failFetch) {
        const error = new Error('state branch unavailable');
        error.code = 'STATE_OUTAGE';
        throw error;
      }
      return { tipSha: state.tip };
    },
    async readFiles() {
      if (failRead) {
        const error = new Error('state files unavailable');
        error.code = 'STATE_OUTAGE';
        throw error;
      }
      return state.files;
    },
    async createCommit() {
      if (failCommit) {
        const error = new Error('commit could not be created');
        error.code = 'STATE_OUTAGE';
        throw error;
      }
      return { commitSha: 'b'.repeat(40) };
    },
    async push() {
      state.pushes += 1;
      return { pushed: true };
    },
  };
}

// ---------------------------------------------------------------------------
// Mutated prior history (review findings: content-hash/edit barriers and
// prior-entry immutability from MR03/MR04 reviews and plan section 4).
// ---------------------------------------------------------------------------

test('mutated prior history: a prior note contentHash/authorId/subject/MR cannot be rewritten', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  await initHistory(store);
  const { commitSha: tipAfterInit } = await store.readState();

  const mutations = [
    ['contentHash', historyEntry(5001, { contentHash: 'f'.repeat(64) })],
    ['authorId', historyEntry(5001, { authorId: 999 })],
    ['subject', historyEntry(5001, { subject: 'f'.repeat(40) })],
    ['mrId', historyEntry(5001, { mrId: 999 })],
  ];
  for (const [field, entry] of mutations) {
    await assert.rejects(
      () => store.applyHistoryUpdate({
        projectId: PROJECT,
        mrId: MR,
        kind: 'review',
        subject: SUBJECT,
        observationUpdate: { complete: true, approvals: [entry], revocations: [] },
        committer: COMMITTER,
      }),
      (error) => isDenied(error),
      `a prior ${field} mutation must be denied`,
    );
  }
  assert.equal((await store.readState()).commitSha, tipAfterInit, 'no mutation may commit');
});

test('mutated prior history: a prior revocation cannot move into approvals or an approval into revocations', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  await initHistory(store, [historyEntry(5001)], [historyEntry(5002)]);
  const { commitSha: tipAfterInit } = await store.readState();

  // Revocation 5002 re-listed as an approval: this would erase a barrier.
  await assert.rejects(
    () => store.applyHistoryUpdate({
      projectId: PROJECT, mrId: MR, kind: 'review', subject: SUBJECT,
      observationUpdate: { complete: true, approvals: [historyEntry(5001), historyEntry(5002)], revocations: [] },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
    'a prior revocation must not be re-listed as an approval',
  );
  // Approval 5001 re-listed as a revocation: history is still rewritten.
  await assert.rejects(
    () => store.applyHistoryUpdate({
      projectId: PROJECT, mrId: MR, kind: 'review', subject: SUBJECT,
      observationUpdate: { complete: true, approvals: [], revocations: [historyEntry(5001), historyEntry(5002)] },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
    'a prior approval must not be re-listed as a revocation',
  );
  assert.equal((await store.readState()).commitSha, tipAfterInit, 'no list move may commit');
});

test('mutated prior history: duplicate note IDs across approvals/revocations and malformed entries are denied', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  await initHistory(store);
  await assert.rejects(
    () => store.applyHistoryUpdate({
      projectId: PROJECT, mrId: MR, kind: 'review', subject: SUBJECT,
      observationUpdate: { complete: true, approvals: [historyEntry(5001)], revocations: [historyEntry(5001)] },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
  );
  await assert.rejects(
    () => store.applyHistoryUpdate({
      projectId: PROJECT, mrId: MR, kind: 'review', subject: SUBJECT,
      observationUpdate: { complete: true, approvals: [{ ...historyEntry(5001), contentHash: 'not-hex' }], revocations: [] },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
  );
  await assert.rejects(
    () => store.applyHistoryUpdate({
      projectId: PROJECT, mrId: MR, kind: 'review', subject: SUBJECT,
      observationUpdate: { complete: true, approvals: [{ ...historyEntry(5001), noteId: 0 }], revocations: [] },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
  );
});

test('mutated prior history: the reader rejects a committed record whose key does not bind its fields', async () => {
  const lifecycle = createLifecycleState();
  const initReceipt = makeReceipt({ serviceId: 's-init', attemptId: 'bootstrap', event: 'history-init', payload: { fixture: 'synthetic' } });
  const record = {
    key: `gitlab:${PROJECT}:${MR}:review:${SUBJECT}`,
    service: 'gitlab', projectId: PROJECT, mrId: MR, kind: 'review', subject: SUBJECT,
    priorObserved: { complete: true, approvals: [historyEntry(5001)], revocations: [] },
    revision: 1,
    initialization: { ownerId: OWNER, receipt: initReceipt, reason: 'audited first use' },
  };
  const filesFor = (history) => ({
    'state/v1/lifecycle.json': canonicalJson(lifecycle),
    'state/v1/evidence-history.json': canonicalJson(history),
    'state/v1/receipts.json': canonicalJson({ schemaVersion: 1, records: [initReceipt] }),
  });
  const keyMismatch = createStateStore({
    transport: fakeTransport({ files: filesFor({ schemaVersion: 1, records: [{ ...record, subject: 'f'.repeat(40) }] }) }),
  });
  await assert.rejects(() => keyMismatch.readState(), (error) => error.code === 'STATE_CORRUPT');
  const incomplete = createStateStore({
    transport: fakeTransport({ files: filesFor({ schemaVersion: 1, records: [{ ...record, priorObserved: { complete: false, approvals: [], revocations: [] } }] }) }),
  });
  await assert.rejects(() => incomplete.readState(), (error) => error.code === 'STATE_CORRUPT');
  const unknownService = createStateStore({
    transport: fakeTransport({ files: filesFor({ schemaVersion: 1, records: [{ ...record, service: 'github' }] }) }),
  });
  await assert.rejects(() => unknownService.readState(), (error) => error.code === 'STATE_CORRUPT');
});

// ---------------------------------------------------------------------------
// Mismatched receipts (review findings: immutable receipt references must
// bind the attempt/event they back; plan section 6 and issue handoff).
// ---------------------------------------------------------------------------

test('mismatched receipts: commitBundle rejects a lifecycle receipt ref with no stored full receipt', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const a = makeAttempt('dev-integration');
  const full = makeReceipt({ serviceId: 's-r', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  const lifecycle = transitionLifecycle(createLifecycleState(), {
    type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: full.digest, serviceId: 's-r' },
  });
  const parent = (await store.readState()).commitSha;
  await assert.rejects(
    () => store.commitBundle({
      expectedParentSha: parent,
      bundle: { lifecycle, history: emptyHistory(), receipts: emptyReceipts() },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
  );
});

test('mismatched receipts: a stored full receipt must bind the lifecycle receipt attempt', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const a = makeAttempt('dev-integration');
  const full = makeReceipt({ serviceId: 'sib-a', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  const lifecycle = transitionLifecycle(createLifecycleState(), {
    type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: full.digest, serviceId: 'sib-a' },
  });
  const wrongAttempt = makeReceipt({ serviceId: 'sib-a', attemptId: 'attempt-other', event: 'reserve', payload: { fixture: 'synthetic' } });
  const attemptMismatch = structuredClone(lifecycle);
  attemptMismatch.receipts[0].ref = { digest: wrongAttempt.digest, serviceId: 'sib-a' };
  const parent = (await store.readState()).commitSha;
  await assert.rejects(
    () => store.commitBundle({
      expectedParentSha: parent,
      bundle: { lifecycle: attemptMismatch, history: emptyHistory(), receipts: { schemaVersion: 1, records: [wrongAttempt] } },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
    'a full receipt for a different attempt must not back a lifecycle receipt',
  );
});

test('mismatched receipts: a stored full receipt must bind the lifecycle receipt event', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const a = makeAttempt('dev-integration');
  const full = makeReceipt({ serviceId: 'sib-a', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  const lifecycle = transitionLifecycle(createLifecycleState(), {
    type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: full.digest, serviceId: 'sib-a' },
  });
  const wrongEvent = makeReceipt({ serviceId: 'sib-a', attemptId: a.id, event: 'advance', payload: { fixture: 'synthetic' } });
  const eventMismatch = structuredClone(lifecycle);
  eventMismatch.receipts[0].ref = { digest: wrongEvent.digest, serviceId: 'sib-a' };
  const parent = (await store.readState()).commitSha;
  await assert.rejects(
    () => store.commitBundle({
      expectedParentSha: parent,
      bundle: { lifecycle: eventMismatch, history: emptyHistory(), receipts: { schemaVersion: 1, records: [wrongEvent] } },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
    'a full receipt for a different event must not back a lifecycle receipt',
  );
});

test('mismatched receipts: a history initialization receipt must be stored as a full receipt', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const initReceipt = makeReceipt({ serviceId: 's-init', attemptId: 'bootstrap', event: 'history-init', payload: { fixture: 'synthetic' } });
  const record = {
    key: `gitlab:${PROJECT}:${MR}:review:${SUBJECT}`,
    service: 'gitlab', projectId: PROJECT, mrId: MR, kind: 'review', subject: SUBJECT,
    priorObserved: { complete: true, approvals: [historyEntry(5001)], revocations: [] },
    revision: 1,
    initialization: { ownerId: OWNER, receipt: initReceipt, reason: 'audited first use' },
  };
  const parent = (await store.readState()).commitSha;
  await assert.rejects(
    () => store.commitBundle({
      expectedParentSha: parent,
      bundle: { lifecycle: createLifecycleState(), history: { schemaVersion: 1, records: [record] }, receipts: emptyReceipts() },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
  );
});

test('mismatched receipts: duplicate or malformed receipt records are denied', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const parent = (await store.readState()).commitSha;
  const base = makeReceipt({ serviceId: 's-r', attemptId: 'attempt-x', event: 'reserve', payload: { fixture: 'synthetic' } });
  const variants = [
    { label: 'duplicate', records: [base, structuredClone(base)] },
    { label: 'unknown field', records: [{ ...base, extra: 1 }] },
    { label: 'missing field', records: [{ serviceId: base.serviceId, attemptId: base.attemptId, event: base.event, payload: base.payload }] },
    { label: 'bad digest', records: [{ ...base, digest: '0'.repeat(64) }] },
    { label: 'secret payload', records: [{ ...base, payload: { api_token: 'nope' } }] },
  ];
  for (const variant of variants) {
    await assert.rejects(
      () => store.commitBundle({
        expectedParentSha: parent,
        bundle: { lifecycle: createLifecycleState(), history: emptyHistory(), receipts: { schemaVersion: 1, records: variant.records } },
        committer: COMMITTER,
      }),
      (error) => isDenied(error),
      `receipt variant ${variant.label} must be denied`,
    );
  }
});

test('mismatched receipts: applyTransition binds attemptId and event to the full receipt', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const a = makeAttempt('dev-integration');
  const reserveFull = makeReceipt({ serviceId: 's-r', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  await store.applyTransition({
    event: { type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: reserveFull.digest, serviceId: 's-r' } },
    receipt: reserveFull,
    committer: COMMITTER,
  });
  const { commitSha: tipAfterReserve } = await store.readState();

  // Attempt mismatch.
  const wrongAttempt = { ...reserveFull, attemptId: 'attempt-other' };
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'advance', actorId: OWNER, attemptId: a.id, phase: 'prepared', proofs: [], publishedTuple: null, receipt: { digest: wrongAttempt.digest, serviceId: 's-r' } },
      receipt: wrongAttempt,
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
  );
  // Event mismatch: the full receipt says reserve but the lifecycle event is advance.
  const wrongEvent = makeReceipt({ serviceId: 's-a', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'advance', actorId: OWNER, attemptId: a.id, phase: 'prepared', proofs: [], publishedTuple: null, receipt: { digest: wrongEvent.digest, serviceId: 's-a' } },
      receipt: wrongEvent,
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
    'a full receipt event must match the lifecycle event type',
  );
  // Ref mismatch.
  const other = makeReceipt({ serviceId: 's-o', attemptId: a.id, event: 'advance', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'advance', actorId: OWNER, attemptId: a.id, phase: 'prepared', proofs: [], publishedTuple: null, receipt: { digest: '9'.repeat(64), serviceId: 's-o' } },
      receipt: other,
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
  );
  assert.equal((await store.readState()).commitSha, tipAfterReserve, 'no mismatched receipt may commit');
});

test('mismatched receipts: extra receipts must bind the lifecycle event attempt and type', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const a = makeAttempt('dev-integration');
  const full = makeReceipt({ serviceId: 's-r', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  const event = { type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: full.digest, serviceId: 's-r' } };
  const extraWrongEvent = makeReceipt({ serviceId: 's-x', attemptId: a.id, event: 'advance', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({ event, receipt: full, extraReceipts: [extraWrongEvent], committer: COMMITTER }),
    (error) => isDenied(error),
    'an extra receipt for a different event must not be persisted',
  );
  const extraWrongAttempt = makeReceipt({ serviceId: 's-x2', attemptId: 'attempt-other', event: 'reserve', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({ event, receipt: full, extraReceipts: [extraWrongAttempt], committer: COMMITTER }),
    (error) => isDenied(error),
    'an extra receipt for a different attempt must not be persisted',
  );
});

test('mismatched receipts: extra receipts are denied when the event has no attempt context', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const prod = tuple('prod');
  const hotfix = makeAttempt('app-only-hotfix', prod);
  hotfix.phase = 'succeeded';
  const hotfixReceipt = makeReceipt({ serviceId: 's-hotfix', attemptId: hotfix.id, event: 'advance', payload: { fixture: 'synthetic' } });
  const lifecycle = {
    ...createLifecycleState(),
    activeAttempts: [hotfix],
    publishedTuples: [prod],
    reconciliationObligation: {
      hotfixSha: prod.appSha,
      ownerId: OWNER,
      nomination: null,
      hotfixReceipt: { digest: hotfixReceipt.digest, serviceId: 's-hotfix' },
    },
    receipts: [{ attemptId: hotfix.id, event: 'advance', ref: { digest: hotfixReceipt.digest, serviceId: 's-hotfix' } }],
  };
  await store.commitBundle({
    expectedParentSha: (await store.readState()).commitSha,
    bundle: { lifecycle, history: emptyHistory(), receipts: { schemaVersion: 1, records: [hotfixReceipt] } },
    committer: COMMITTER,
  });
  const nominateReceipt = makeReceipt({ serviceId: 's-nominate', attemptId: hotfix.id, event: 'nominate', payload: { fixture: 'synthetic' } });
  const extra = makeReceipt({ serviceId: 's-extra', attemptId: hotfix.id, event: 'nominate', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({
      event: {
        type: 'nominate', actorId: OWNER,
        nomination: { mrId: 77, candidateSha: sha('e') },
        reviewRef: { digest: 'a'.repeat(64), serviceId: 's-review' },
        receipt: { digest: nominateReceipt.digest, serviceId: 's-nominate' },
      },
      receipt: nominateReceipt,
      extraReceipts: [extra],
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
    'nominate has no event attempt context for extra receipts',
  );
});

test('mismatched receipts: reconciliation verification receipts must belong to the reconciled attempt', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const prod = tuple('prod');
  const seeded = structuredClone(createLifecycleState());
  seeded.publishedTuples = [prod];
  await store.commitBundle({
    expectedParentSha: (await store.readState()).commitSha,
    bundle: { lifecycle: seeded, history: emptyHistory(), receipts: emptyReceipts() },
    committer: COMMITTER,
  });
  const release = makeAttempt('prod-release', prod);
  await reserveOk(store, release);
  await advanceOk(store, release, 'unknown');
  const reconcileFull = makeReceipt({ serviceId: 's-rec', attemptId: release.id, event: 'reconcile', payload: { fixture: 'synthetic' } });
  const provider = makeReceipt({ serviceId: 's-p', attemptId: release.id, event: 'provider-inspected', payload: { fixture: 'synthetic' } });
  const wrongWorkers = makeReceipt({ serviceId: 's-w', attemptId: 'attempt-other', event: 'workers-stopped', payload: { fixture: 'synthetic' } });
  const wrongProvider = makeReceipt({ serviceId: 's-wp', attemptId: 'attempt-other', event: 'provider-inspected', payload: { fixture: 'synthetic' } });

  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'reconcile', actorId: OWNER, attemptId: release.id, workersStopped: true, observedTuple: prod, receipt: { digest: reconcileFull.digest, serviceId: 's-rec' } },
      receipt: reconcileFull,
      reconciliationVerification: { workersStoppedEvidence: wrongWorkers, providerInspection: provider },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
    'workers-stopped evidence for another attempt must not release the hold',
  );
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'reconcile', actorId: OWNER, attemptId: release.id, workersStopped: true, observedTuple: prod, receipt: { digest: reconcileFull.digest, serviceId: 's-rec' } },
      receipt: reconcileFull,
      reconciliationVerification: { workersStoppedEvidence: makeReceipt({ serviceId: 's-w2', attemptId: release.id, event: 'workers-stopped', payload: { fixture: 'synthetic' } }), providerInspection: wrongProvider },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
    'provider inspection for another attempt must not release the hold',
  );
  // Both records are required.
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'reconcile', actorId: OWNER, attemptId: release.id, workersStopped: true, observedTuple: prod, receipt: { digest: reconcileFull.digest, serviceId: 's-rec' } },
      receipt: reconcileFull,
      reconciliationVerification: { workersStoppedEvidence: makeReceipt({ serviceId: 's-w3', attemptId: release.id, event: 'workers-stopped', payload: { fixture: 'synthetic' } }), providerInspection: null },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
  );
});

test('mismatched receipts: reconciliationVerification is rejected for non-reconcile events', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const a = makeAttempt('dev-integration');
  const full = makeReceipt({ serviceId: 's-r', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: full.digest, serviceId: 's-r' } },
      receipt: full,
      reconciliationVerification: {
        workersStoppedEvidence: makeReceipt({ serviceId: 's-w', attemptId: a.id, event: 'workers-stopped', payload: { fixture: 'synthetic' } }),
        providerInspection: makeReceipt({ serviceId: 's-p', attemptId: a.id, event: 'provider-inspected', payload: { fixture: 'synthetic' } }),
      },
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
    'verification receipts must not be persisted for an unrelated event',
  );
});

// ---------------------------------------------------------------------------
// Concurrency, ambiguous pushes and restart (plan section 6; gap report #6).
// ---------------------------------------------------------------------------

test('concurrent sibling claims: exactly one exact-parent push lands', async (t) => {
  const { root, bare, store } = await makeDisposableRemote(t);
  const boot = await bootstrapStore(store);
  const base = (await store.readState()).bundle.lifecycle;
  const a = makeAttempt('dev-integration');
  const b = makeAttempt('config-only');
  const nextA = transitionLifecycle(base, { type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: 'a'.repeat(64), serviceId: 'sib-a' } });
  const nextB = transitionLifecycle(base, { type: 'reserve', actorId: OWNER, attempt: b, receipt: { digest: 'b'.repeat(64), serviceId: 'sib-b' } });
  const receiptA = makeReceipt({ serviceId: 'sib-a', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  nextA.receipts[0].ref = { digest: receiptA.digest, serviceId: 'sib-a' };
  const receiptB = makeReceipt({ serviceId: 'sib-b', attemptId: b.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  nextB.receipts[0].ref = { digest: receiptB.digest, serviceId: 'sib-b' };
  const bundleA = { lifecycle: nextA, history: emptyHistory(), receipts: { schemaVersion: 1, records: [receiptA] } };
  const bundleB = { lifecycle: nextB, history: emptyHistory(), receipts: { schemaVersion: 1, records: [receiptB] } };

  // Sibling claims come from separate workers/checkouts. Give the second
  // claim its own checkout so concurrent fetches do not contend on one .git;
  // the exact-parent push against the shared remote is the real mutex.
  const work2 = join(root, 'work2');
  await execFileAsync('git', ['init', work2]);
  await git(work2, ['config', 'user.name', 'Fixture Owner']);
  await git(work2, ['config', 'user.email', 'fixture@example.invalid']);
  await git(work2, ['remote', 'add', 'origin', bare]);
  const siblingStore = createStateStore({ transport: createGitCliTransport({ repoDir: work2 }) });

  const [ra, rb] = await Promise.allSettled([
    store.commitBundle({ expectedParentSha: boot.stateCommit, bundle: bundleA, committer: COMMITTER }),
    siblingStore.commitBundle({ expectedParentSha: boot.stateCommit, bundle: bundleB, committer: COMMITTER }),
  ]);
  const fulfilled = [ra, rb].filter((r) => r.status === 'fulfilled');
  const rejected = [ra, rb].filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1, 'exactly one sibling claim may land');
  assert.equal(rejected.length, 1, 'the other sibling must be rejected');
  assert.equal(rejected[0].reason.code, 'STATE_CONFLICT');
  const winner = fulfilled[0].value;
  const after = await store.readState();
  assert.equal(after.commitSha, winner.stateCommit);
  assert.equal(after.bundle.lifecycle.hold.attemptId, winner.attemptId);
});

test('delayed claim: a stale parent is a conflict and the loser cannot gain authority on the new tip', async (t) => {
  const { store } = await makeDisposableRemote(t);
  const boot = await bootstrapStore(store);
  const base = (await store.readState()).bundle.lifecycle;
  const a = makeAttempt('dev-integration');
  await reserveOk(store, a);
  const { commitSha: tipAfterA } = await store.readState();

  // A delayed worker built its claim on the bootstrap tip, before a landed.
  const b = makeAttempt('config-only');
  const nextB = transitionLifecycle(base, { type: 'reserve', actorId: OWNER, attempt: b, receipt: { digest: 'b'.repeat(64), serviceId: 'sib-b' } });
  const receiptB = makeReceipt({ serviceId: 'sib-b', attemptId: b.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  nextB.receipts[0].ref = { digest: receiptB.digest, serviceId: 'sib-b' };
  await assert.rejects(
    () => store.commitBundle({
      expectedParentSha: boot.stateCommit,
      bundle: { lifecycle: nextB, history: emptyHistory(), receipts: { schemaVersion: 1, records: [receiptB] } },
      committer: COMMITTER,
    }),
    (error) => error.code === 'STATE_CONFLICT',
  );
  assert.equal((await store.readState()).commitSha, tipAfterA, 'the delayed claim must not move the tip');
  // Re-reading and replaying the same intent on the fresh tip is denied by the
  // lifecycle: a's hold is outstanding.
  const fresh = (await store.readState()).bundle.lifecycle;
  assert.throws(
    () => transitionLifecycle(fresh, { type: 'reserve', actorId: OWNER, attempt: b, receipt: { digest: 'b'.repeat(64), serviceId: 'sib-b' } }),
    /Outstanding attempt/,
  );
});

test('ambiguous push: a failed response retains the journal; a foreign tip cannot confirm it', async (t) => {
  const { store, transport } = await makeDisposableRemote(t);
  const boot = await bootstrapStore(store);
  const base = (await store.readState()).bundle.lifecycle;

  const a = makeAttempt('dev-integration');
  const fullA = makeReceipt({ serviceId: 's-a', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  const bundleA = {
    lifecycle: transitionLifecycle(base, { type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: fullA.digest, serviceId: 's-a' } }),
    history: emptyHistory(),
    receipts: { schemaVersion: 1, records: [fullA] },
  };

  // Rejected push: tip unchanged, no blind retry.
  const rejecting = createStateStore({ transport: { ...transport, push: async () => { throw new Error('rejected'); } } });
  await assert.rejects(
    () => rejecting.commitBundle({ expectedParentSha: boot.stateCommit, bundle: bundleA, committer: COMMITTER }),
    (error) => error.code === 'STATE_UNCERTAIN' && error.expectedParentSha === boot.stateCommit,
  );
  assert.equal((await store.readState()).commitSha, boot.stateCommit, 'a rejected push must not move the tip');
  // Fixture-only owner reset: this mock never called the real push at all.
  await transport.clearPending(await transport.readPending());

  // Success response while a foreign commit lands: uncertain, reconcile first.
  const b = makeAttempt('config-only');
  const fullB = makeReceipt({ serviceId: 's-b', attemptId: b.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  const bundleB = {
    lifecycle: transitionLifecycle(base, { type: 'reserve', actorId: OWNER, attempt: b, receipt: { digest: fullB.digest, serviceId: 's-b' } }),
    history: emptyHistory(),
    receipts: { schemaVersion: 1, records: [fullB] },
  };

  const liar = createStateStore({
    transport: {
      ...transport,
      push: async (args) => {
        // A foreign writer lands while this push response is "in flight".
        const files = {
          'state/v1/lifecycle.json': canonicalJson(bundleB.lifecycle),
          'state/v1/evidence-history.json': canonicalJson(bundleB.history),
          'state/v1/receipts.json': canonicalJson(bundleB.receipts),
        };
        const { commitSha } = await transport.createCommit({ parentSha: args.expectedParentSha, files, message: 'External writer', committer: COMMITTER });
        await transport.push({ commitSha, expectedParentSha: args.expectedParentSha });
        return { pushed: true };
      },
    },
  });
  await assert.rejects(
    () => liar.commitBundle({ expectedParentSha: boot.stateCommit, bundle: bundleA, committer: COMMITTER }),
    (error) => error.code === 'STATE_UNCERTAIN',
  );
  const after = await store.readState();
  assert.equal(after.bundle.lifecycle.hold.attemptId, b.id);
  await assert.rejects(() => store.resolveUncertain({ proposedCommitSha: after.commitSha }),
    (error) => error.code === 'STATE_UNCERTAIN');
  const pending = await transport.readPending();
  const resolved = await store.resolveUncertain({ proposedCommitSha: pending.proposedCommitSha });
  assert.equal(resolved.confirmed, false);
  assert.deepEqual(await transport.readPending(), pending);
});

test('state outage: read, commit and post-push read-back outages block the mutation', async (t) => {
  const lifecycle = createLifecycleState();
  const files = {
    'state/v1/lifecycle.json': canonicalJson(lifecycle),
    'state/v1/evidence-history.json': canonicalJson(emptyHistory()),
    'state/v1/receipts.json': canonicalJson(emptyReceipts()),
  };
  const a = makeAttempt('dev-integration');
  const full = makeReceipt({ serviceId: 's-r', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  const event = { type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: full.digest, serviceId: 's-r' } };

  const readOutageTransport = fakeTransport({ files, failRead: true });
  const readOutage = createStateStore({ transport: readOutageTransport });
  await assert.rejects(
    () => readOutage.applyTransition({ event, receipt: full, committer: COMMITTER }),
    (error) => error.code === 'STATE_OUTAGE',
  );
  assert.equal(readOutageTransport.state.pushes, 0);

  const commitOutageTransport = fakeTransport({ files, failCommit: true });
  const commitOutage = createStateStore({ transport: commitOutageTransport });
  await assert.rejects(
    () => commitOutage.commitBundle({
      expectedParentSha: 'a'.repeat(40),
      bundle: { lifecycle, history: emptyHistory(), receipts: { schemaVersion: 1, records: [full] } },
      committer: COMMITTER,
    }),
    (error) => error.code === 'STATE_OUTAGE',
  );
  assert.equal(commitOutageTransport.state.pushes, 0);

  // The push was attempted, but the post-push read-back is unavailable: the
  // state is unavailable, so the mutation is blocked and no confirmed claim
  // or blind retry is allowed.
  let fetches = 0;
  const readBackTransport = {
    ...fakeTransport({ files }),
    async fetchTip() {
      fetches += 1;
      if (fetches > 1) {
        const error = new Error('state branch unavailable after push');
        error.code = 'STATE_OUTAGE';
        throw error;
      }
      return { tipSha: 'a'.repeat(40) };
    },
  };
  const readBackOutage = createStateStore({ transport: readBackTransport });
  await assert.rejects(
    () => readBackOutage.commitBundle({
      expectedParentSha: 'a'.repeat(40),
      bundle: { lifecycle, history: emptyHistory(), receipts: { schemaVersion: 1, records: [full] } },
      committer: COMMITTER,
    }),
    (error) => error.code === 'STATE_UNCERTAIN' && error.proposedCommitSha === 'b'.repeat(40) && error.expectedParentSha === 'a'.repeat(40),
  );
  assert.equal(readBackTransport.state.pushes, 1, 'the push was attempted once; the read-back outage blocks the claim');
});

test('cross-environment: a PROD release hold blocks a DEV reservation', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const prod = tuple('prod');
  const seeded = structuredClone(createLifecycleState());
  seeded.publishedTuples = [prod];
  await store.commitBundle({
    expectedParentSha: (await store.readState()).commitSha,
    bundle: { lifecycle: seeded, history: emptyHistory(), receipts: emptyReceipts() },
    committer: COMMITTER,
  });
  const release = makeAttempt('prod-release', prod);
  await reserveOk(store, release);
  const dev = makeAttempt('dev-integration');
  const devFull = makeReceipt({ serviceId: 's-dev', attemptId: dev.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'reserve', actorId: OWNER, attempt: dev, receipt: { digest: devFull.digest, serviceId: 's-dev' } },
      receipt: devFull,
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
    'a DEV reservation must not run under a PROD release hold',
  );
});

test('stale completion after success is denied and does not recreate a hold', async (t) => {
  const { store } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  const a = makeAttempt('dev-integration');
  await reserveOk(store, a);
  await finish(store, a, tuple('dev'));
  const { commitSha: tipAfterSuccess } = await store.readState();
  assert.equal((await store.readState()).bundle.lifecycle.hold, null);
  const staleFull = makeReceipt({ serviceId: 's-stale', attemptId: a.id, event: 'advance', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => store.applyTransition({
      event: { type: 'advance', actorId: OWNER, attemptId: a.id, phase: 'verifying', proofs: [], publishedTuple: null, receipt: { digest: staleFull.digest, serviceId: 's-stale' } },
      receipt: staleFull,
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
  );
  const after = await store.readState();
  assert.equal(after.commitSha, tipAfterSuccess);
  assert.equal(after.bundle.lifecycle.hold, null);
});

test('real process restart: bootstrap, transition and blockers survive separate CLI processes', async (t) => {
  const { store, work } = await makeDisposableRemote(t);
  const boot = await bootstrapStore(store);
  const fixtureDir = await mkdtemp(join(tmpdir(), 'gymsas-state-cli-'));
  const writeJson = (name, value) => writeFile(join(fixtureDir, name), JSON.stringify(value));
  const runCli = (command, args = []) => execFileAsync('node', [CLI, command, '--repo', work, ...args]);

  // A separate process reads the bootstrapped state.
  const read1 = JSON.parse((await runCli('read')).stdout);
  assert.equal(read1.stateCommit, boot.stateCommit);

  // A separate process applies a reservation.
  const a = makeAttempt('dev-integration');
  const reserveFull = makeReceipt({ serviceId: 's-cli', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  await writeJson('event.json', { type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: reserveFull.digest, serviceId: 's-cli' } });
  await writeJson('receipt.json', reserveFull);
  const applied = JSON.parse((await runCli('apply-transition', [
    '--event-file', join(fixtureDir, 'event.json'), '--receipt-file', join(fixtureDir, 'receipt.json'),
    '--committer-name', COMMITTER.name, '--committer-email', COMMITTER.email,
  ])).stdout);
  assert.equal(applied.attemptId, a.id);
  assert.equal(applied.hold.attemptId, a.id);

  // Another process sees the blocker and cannot reserve a sibling.
  const read2 = JSON.parse((await runCli('read')).stdout);
  assert.equal(read2.stateCommit, applied.stateCommit);
  assert.equal(read2.hold.attemptId, a.id);
  const b = makeAttempt('config-only');
  const siblingFull = makeReceipt({ serviceId: 's-cli-b', attemptId: b.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  await writeJson('event-b.json', { type: 'reserve', actorId: OWNER, attempt: b, receipt: { digest: siblingFull.digest, serviceId: 's-cli-b' } });
  await writeJson('receipt-b.json', siblingFull);
  const denied = await runCli('apply-transition', [
    '--event-file', join(fixtureDir, 'event-b.json'), '--receipt-file', join(fixtureDir, 'receipt-b.json'),
    '--committer-name', COMMITTER.name, '--committer-email', COMMITTER.email,
  ]).then(() => null, (error) => error);
  assert.equal(denied.code, 1);
  assert.equal(JSON.parse(denied.stdout).code, 'STATE_DENIED');
  const read3 = JSON.parse((await runCli('read')).stdout);
  assert.equal(read3.stateCommit, applied.stateCommit, 'the denied sibling must not move the tip');
  await rm(fixtureDir, { recursive: true, force: true }).catch(() => {});
});

test('real process kill after push: the exact commit lands and a fresh process confirms it', async (t) => {
  const { store, work } = await makeDisposableRemote(t);
  const boot = await bootstrapStore(store);
  const a = makeAttempt('dev-integration');
  const full = makeReceipt({ serviceId: 's-kill', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  const event = { type: 'reserve', actorId: OWNER, attempt: a, receipt: { digest: full.digest, serviceId: 's-kill' } };

  const helperDir = await mkdtemp(join(tmpdir(), 'gymsas-state-kill-'));
  const helperPath = join(helperDir, 'kill-after-push.mjs');
  await writeFile(helperPath, `import { createGitCliTransport, createStateStore } from ${JSON.stringify(STATE_STORE_URL)};
const { repoDir, event, receipt, committer } = JSON.parse(process.env.STATE_KILL_CONFIG);
const transport = createGitCliTransport({ repoDir });
const wrapped = {
  ...transport,
  push: async (args) => {
    const result = await transport.push(args);
    process.kill(process.pid, 'SIGKILL');
    return result;
  },
};
const store = createStateStore({ transport: wrapped });
await store.applyTransition({ event, receipt, committer });
`);
  const exit = await new Promise((resolve) => {
    const child = spawn(process.execPath, [helperPath], {
      env: { ...process.env, STATE_KILL_CONFIG: JSON.stringify({ repoDir: work, event, receipt: full, committer: COMMITTER }) },
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    child.on('exit', (code, signal) => resolve({ code, signal }));
  });
  assert.equal(exit.signal, 'SIGKILL', 'the probe must die after the push, before returning');

  // A fresh process/store confirms the exact committed claim and the blocker.
  const restarted = createStateStore({ transport: createGitCliTransport({ repoDir: work }) });
  const { commitSha, bundle } = await restarted.readState();
  assert.notEqual(commitSha, boot.stateCommit);
  assert.equal(bundle.lifecycle.hold.attemptId, a.id);
  await assert.rejects(() => restarted.commitBundle({ expectedParentSha: commitSha, bundle, committer: COMMITTER }),
    (error) => error.code === 'STATE_UNCERTAIN' && error.proposedCommitSha === commitSha);
  const resolved = await restarted.resolveUncertain({ proposedCommitSha: commitSha });
  assert.equal(resolved.confirmed, true);
  assert.equal(resolved.hold.attemptId, a.id);
  const sibling = makeAttempt('config-only');
  const siblingFull = makeReceipt({ serviceId: 's-kill-b', attemptId: sibling.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  await assert.rejects(
    () => restarted.applyTransition({
      event: { type: 'reserve', actorId: OWNER, attempt: sibling, receipt: { digest: siblingFull.digest, serviceId: 's-kill-b' } },
      receipt: siblingFull,
      committer: COMMITTER,
    }),
    (error) => isDenied(error),
  );
  await rm(helperDir, { recursive: true, force: true }).catch(() => {});
});

test('transport argument restrictions: unsafe remote/branch/binary names are denied', () => {
  const base = { repoDir: process.cwd() };
  const unsafe = [
    ['remote', { remote: '--upload-pack=touch /tmp/pwned' }],
    ['remote', { remote: 'ext::touch /tmp/pwned' }],
    ['branch', { branch: '--upload-pack=x' }],
    ['branch', { branch: 'refs/heads/ops/delivery-state' }],
    ['branch', { branch: 'a..b' }],
    ['gitBinary', { gitBinary: 'git -c x=y' }],
  ];
  for (const [label, options] of unsafe) {
    assert.throws(
      () => createGitCliTransport({ ...base, ...options }),
      (error) => isDenied(error),
      `unsafe ${label} must be denied`,
    );
  }
});

test('real process restart: corrupted committed state is denied by the CLI reader', async (t) => {
  const { store, work } = await makeDisposableRemote(t);
  await bootstrapStore(store);
  // Forge a corrupt fast-forward commit directly on the disposable state branch.
  await git(work, ['fetch', '--no-tags', 'origin', 'ops/delivery-state']);
  await git(work, ['checkout', '--quiet', '-B', 'tmp-corrupt', 'origin/ops/delivery-state']);
  await writeFile(join(work, 'state/v1/lifecycle.json'), '{not json');
  await git(work, ['add', 'state/v1/lifecycle.json']);
  await git(work, ['commit', '--quiet', '-m', 'corrupt state fixture']);
  await git(work, ['push', '--quiet', 'origin', 'HEAD:refs/heads/ops/delivery-state']);
  const denied = await execFileAsync('node', [CLI, 'read', '--repo', work]).then(() => null, (error) => error);
  assert.equal(denied.code, 1);
  assert.equal(JSON.parse(denied.stdout).code, 'STATE_CORRUPT');
  await assert.rejects(() => store.readState(), (error) => error.code === 'STATE_CORRUPT');
});


test('recovery pins the verified commit when the remote advances during the read', async (t) => {
  const { store, transport } = await makeDisposableRemote(t);
  const boot = await bootstrapStore(store);
  const original = await store.readState();
  const a = makeAttempt('dev-integration');
  const receipt = makeReceipt({ serviceId: 'race-receipt', attemptId: a.id, event: 'reserve', payload: { fixture: 'synthetic' } });
  let reads = 0;
  const recovering = createStateStore({ transport: {
    ...transport,
    async fetchTip() {
      reads += 1;
      const observed = await transport.fetchTip();
      if (reads === 1) {
        await store.applyTransition({
          event: { type: 'reserve', actorId: OWNER, attempt: a, receipt: { serviceId: receipt.serviceId, digest: receipt.digest } },
          receipt, committer: COMMITTER,
        });
      }
      return observed;
    },
  } });
  const result = await recovering.resolveUncertain({ proposedCommitSha: boot.stateCommit });
  assert.equal(result.stateCommit, boot.stateCommit);
  assert.deepEqual(result.lifecycle, original.bundle.lifecycle);
  assert.equal(reads, 1, 'recovery must not fetch a second, different tip');
  assert.equal((await store.readState()).bundle.lifecycle.hold.attemptId, a.id);
});

for (const landed of [false, true]) {
  test(`post-push outage survives a fresh process, landed=${landed}`, async (t) => {
    const { store, transport, work } = await makeDisposableRemote(t);
    const boot = await bootstrapStore(store);
    const { bundle } = await store.readState();
    let pushed = false;
    const interrupted = createStateStore({ transport: {
      ...transport,
      async push(args) {
        pushed = true;
        if (landed) await transport.push(args);
        return { pushed: true };
      },
      async fetchTip() {
        if (pushed) { const error = new Error('synthetic read-back outage'); error.code = 'STATE_OUTAGE'; throw error; }
        return transport.fetchTip();
      },
    } });
    let failure;
    await assert.rejects(() => interrupted.commitBundle({ expectedParentSha: boot.stateCommit, bundle, message: 'Uncertain proposal', committer: COMMITTER }),
      (error) => { failure = error; return error.code === 'STATE_UNCERTAIN'; });
    assert.equal(failure.expectedParentSha, boot.stateCommit);
    assert.match(failure.proposedCommitSha, /^[a-f0-9]{40}$/);
    const probe = `
      import {createGitCliTransport, createStateStore} from ${JSON.stringify(STATE_STORE_URL)};
      const store = createStateStore({transport:createGitCliTransport({repoDir:process.argv[1]})});
      const current = await store.readState();
      try { await store.commitBundle({expectedParentSha:current.commitSha,bundle:current.bundle,committer:${JSON.stringify(COMMITTER)}}); console.log(JSON.stringify({code:'UNEXPECTED_WRITE'})); }
      catch(error) { console.log(JSON.stringify({code:error.code,proposedCommitSha:error.proposedCommitSha,expectedParentSha:error.expectedParentSha})); }
    `;
    const before = await transport.fetchTip();
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e', probe, work]);
    assert.deepEqual(JSON.parse(stdout), { code: 'STATE_UNCERTAIN', proposedCommitSha: failure.proposedCommitSha, expectedParentSha: boot.stateCommit });
    assert.deepEqual(await transport.fetchTip(), before, 'restart must not push another proposal');
    const restarted = createStateStore({ transport: createGitCliTransport({ repoDir: work }) });
    const recovered = await restarted.resolveUncertain({ proposedCommitSha: failure.proposedCommitSha });
    assert.equal(recovered.confirmed, landed);
    if (landed) {
      assert.equal(recovered.parentSha, boot.stateCommit);
      assert.equal(await transport.readPending(), null);
      await restarted.commitBundle({ expectedParentSha: recovered.stateCommit, bundle, message: 'After reconciliation', committer: COMMITTER });
    } else {
      assert.equal((await transport.readPending()).proposedCommitSha, failure.proposedCommitSha);
      await assert.rejects(() => restarted.commitBundle({ expectedParentSha: boot.stateCommit, bundle, committer: COMMITTER }), (error) => error.code === 'STATE_UNCERTAIN');
    }
  });
}
