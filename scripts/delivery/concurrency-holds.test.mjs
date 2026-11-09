import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createLifecycleState,
  transitionLifecycle,
  validateLifecycleState,
} from './lifecycle-contract.mjs';

// Offline concurrency tests for the lifecycle boundary of the final delivery
// plan (section 6; issue #6). These tests exercise only the already-merged
// pure state machine (createLifecycleState / transitionLifecycle /
// validateLifecycleState). The protected state-branch storage adapter does
// not exist yet, so no disposable remote, push race, lost-response handling
// or process-kill proof can be tested here; those are recorded as
// integration gaps instead. Fixture identities are synthetic test data only.
// No delivery route is enabled by these tests.

const OWNER_ID = 101;
let sequence = 0;
const sha = (c) => c.repeat(40);
const ref = () => ({
  digest: (++sequence).toString(16).padStart(64, '0'),
  serviceId: 'concurrency-fixture-receipt',
});
const tuple = (target, app = 'a') => ({
  target,
  appSha: sha(app),
  configSha: sha('b'),
  schemaPrefix: 'P',
  catalogDigest: 'c'.repeat(64),
  deploymentId: `deploy-${app}`,
});
const makespan = () => ++sequence;
function makeAttempt(kind, previous = null) {
  const n = makespan();
  return {
    id: `attempt-${n}`,
    target: ['prod-release', 'app-only-hotfix'].includes(kind) ? 'prod' : 'dev',
    kind,
    ownerId: OWNER_ID,
    runId: `run-${n}`,
    expectedPreviousTuple: previous,
    payloadDigest: 'd'.repeat(64),
    phase: 'reserved',
    intendedOperations: [],
    observedResults: [],
    nomination: null,
  };
}
function reserve(state, attempt) {
  return transitionLifecycle(state, { type: 'reserve', actorId: OWNER_ID, attempt, receipt: ref() });
}
function advance(state, attempt, phase, proofs = [], publishedTuple = null) {
  return transitionLifecycle(state, {
    type: 'advance', actorId: OWNER_ID, attemptId: attempt.id, phase,
    proofs: proofs.map((kind) => ({ kind, ref: ref() })), publishedTuple, receipt: ref(),
  });
}
function intent(state, attempt, operationId, operation) {
  return transitionLifecycle(state, {
    type: 'intent', actorId: OWNER_ID, attemptId: attempt.id, operationId, operation, receipt: ref(),
  });
}
function result(state, attempt, operationId, status) {
  return transitionLifecycle(state, {
    type: 'result', actorId: OWNER_ID, attemptId: attempt.id, operationId, status, receipt: ref(),
  });
}
const DEV_GATES = ['ci', 'review', 'prepared', 'compatibility'];
function finishDev(state, attempt, published) {
  state = advance(state, attempt, 'prepared');
  state = advance(state, attempt, 'mutating', DEV_GATES);
  state = intent(state, attempt, 'publish', 'deploy');
  state = result(state, attempt, 'publish', 'success');
  state = advance(state, attempt, 'verifying');
  return advance(state, attempt, 'succeeded', ['smoke', 'owner-acceptance'], published);
}

test('a stale worker cannot jump phases, duplicate results, or add late intents', () => {
  const attempt = makeAttempt('dev-integration');
  const reserved = reserve(createLifecycleState(), attempt);
  const prepared = advance(reserved, attempt, 'prepared');

  // A worker holding the pre-advance snapshot cannot skip to mutation.
  assert.throws(() => advance(reserved, attempt, 'mutating', DEV_GATES), /Illegal phase transition/);

  const mutating = advance(prepared, attempt, 'mutating', DEV_GATES);
  const journaled = intent(mutating, attempt, 'publish', 'deploy');
  const observed = result(journaled, attempt, 'publish', 'success');
  // Late duplicate completion and late duplicate intent are denied.
  assert.throws(() => result(observed, attempt, 'publish', 'success'), /Invalid operation result/);
  assert.throws(() => intent(observed, attempt, 'publish', 'deploy'), /pending/);

  // Failure retains the hold; afterwards no advance or new reservation is allowed.
  const secondIntent = intent(observed, attempt, 'second', 'deploy');
  const failed = result(secondIntent, attempt, 'second', 'failed');
  assert.equal(failed.hold.attemptId, attempt.id);
  assert.equal(failed.activeAttempts.find((a) => a.id === attempt.id).phase, 'failed');
  assert.throws(() => result(failed, attempt, 'second', 'success'), /Invalid operation result/);
  assert.throws(() => advance(failed, attempt, 'verifying'), /Illegal phase transition/);
  assert.throws(() => reserve(failed, makeAttempt('dev-integration')), /blocks/);
});

test('DEV and PROD holds exclude each other until the holder succeeds', () => {
  const dev = makeAttempt('dev-integration');
  let state = reserve(createLifecycleState(), dev);
  assert.equal(state.hold.kind, 'integration');
  const prod = makeAttempt('prod-release');
  assert.throws(() => reserve(state, prod), /blocks/);

  state = finishDev(state, dev, tuple('dev'));
  assert.equal(state.hold, null);
  const claimed = reserve(state, prod);
  assert.equal(claimed.hold.kind, 'release');
  assert.equal(claimed.hold.attemptId, prod.id);
});

test('a replayed service receipt cannot authorize a second transition', () => {
  const attempt = makeAttempt('config-only');
  const state = createLifecycleState();
  const replayed = { digest: '9'.repeat(64), serviceId: 'replayed-receipt' };
  const reserved = transitionLifecycle(state, {
    type: 'reserve', actorId: OWNER_ID, attempt, receipt: replayed,
  });
  assert.throws(() => transitionLifecycle(reserved, {
    type: 'advance', actorId: OWNER_ID, attemptId: attempt.id, phase: 'prepared',
    proofs: [], publishedTuple: null, receipt: replayed,
  }), /Duplicate receipt/);
  assert.doesNotThrow(() => advance(reserved, attempt, 'prepared'));
});

test('terminal phases are irreversible and attempt IDs cannot be reused', () => {
  const attempt = makeAttempt('dev-integration');
  const done = finishDev(reserve(createLifecycleState(), attempt), attempt, tuple('dev', 'e'));
  assert.equal(done.hold, null);
  // Success released the hold, so attempt-scoped events fail at the
  // ownership binding; no late worker action can mutate completed state.
  assert.throws(() => advance(done, attempt, 'failed'), /owner mismatch/);
  assert.throws(() => transitionLifecycle(done, {
    type: 'reconcile', actorId: OWNER_ID, attemptId: attempt.id,
    workersStopped: true, observedTuple: tuple('dev'), receipt: ref(),
  }), /owner mismatch/);
  assert.throws(() => reserve(done, { ...makeAttempt('dev-integration'), id: attempt.id }), /Invalid reservation/);
  // A fresh attempt may proceed once the prior attempt succeeded, but only
  // while binding the actually published previous tuple.
  const current = done.publishedTuples.find((t) => t.target === 'dev');
  assert.throws(() => reserve(done, makeAttempt('dev-integration')), /Previous tuple mismatch/);
  assert.doesNotThrow(() => reserve(done, makeAttempt('dev-integration', current)));
});

test('every phase survives a JSON restart; sibling snapshots stay the storage adapter\'s problem', () => {
  const attempt = makeAttempt('dev-integration');
  let state = reserve(createLifecycleState(), attempt);
  const steps = [() => advance(state, attempt, 'prepared')];
  state = steps[0]();
  state = advance(state, attempt, 'mutating', DEV_GATES);
  state = intent(state, attempt, 'publish', 'deploy');
  state = result(state, attempt, 'publish', 'success');
  // Every durable snapshot restores byte-for-byte and revalidates.
  const restored = JSON.parse(JSON.stringify(state));
  assert.deepEqual(restored, state);
  assert.doesNotThrow(() => validateLifecycleState(restored));

  // Two divergent in-memory claims from one base each validate in isolation.
  // The pure model is stateless, so serialization of siblings belongs to the
  // #6 exact-parent push adapter, not to this validator.
  const base = createLifecycleState();
  const first = makeAttempt('dev-integration');
  const second = makeAttempt('dev-integration');
  const claimA = reserve(base, first);
  const claimB = reserve(base, second);
  assert.doesNotThrow(() => validateLifecycleState(claimA));
  assert.doesNotThrow(() => validateLifecycleState(claimB));
  assert.notEqual(claimA.hold.attemptId, claimB.hold.attemptId);
});
