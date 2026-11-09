import test from 'node:test';
import assert from 'node:assert/strict';
import { createLifecycleState, validateLifecycleState, transitionLifecycle } from './lifecycle-contract.mjs';
const sha = c => c.repeat(40);
let sequence = 0;
const ref = () => ({ digest: (++sequence).toString(16).padStart(64, '0'), serviceId: 'fixture-receipt' });
const tuple = (target, app = 'a', prefix = 'P') => ({ target, appSha: sha(app), configSha: sha('b'), schemaPrefix: prefix, catalogDigest: 'c'.repeat(64), deploymentId: `fixture-${app}` });
const makeAttempt = (kind, previous = null, nomination = null) => ({ id: `attempt-${++sequence}`, target: ['prod-release', 'app-only-hotfix'].includes(kind) ? 'prod' : 'dev', kind, ownerId: 101, runId: `run-${sequence}`, expectedPreviousTuple: previous, payloadDigest: 'd'.repeat(64), phase: 'reserved', intendedOperations: [], observedResults: [], nomination });
function reserve(state, a) { return transitionLifecycle(state, { type: 'reserve', actorId: 101, attempt: a, receipt: ref() }); }
function advance(state, a, phase, proofs = [], publishedTuple = null) { return transitionLifecycle(state, { type: 'advance', actorId: 101, attemptId: a.id, phase, proofs: proofs.map(kind => ({ kind, ref: ref() })), publishedTuple, receipt: ref() }); }
const gates = ['ci', 'review', 'prepared', 'compatibility', 'three-agreements', 'recovery', 'dev-acceptance', 'observed-prod', 'empty-sql', 'hotfix-tests'];
function finish(state, a, publishedTuple) {
  state = advance(state, a, 'prepared'); state = advance(state, a, 'mutating', gates);
  state = transitionLifecycle(state, { type: 'intent', actorId: 101, attemptId: a.id, operationId: 'publish', operation: 'deploy', receipt: ref() });
  state = transitionLifecycle(state, { type: 'result', actorId: 101, attemptId: a.id, operationId: 'publish', status: 'success', receipt: ref() });
  state = advance(state, a, 'verifying');
  return advance(state, a, 'succeeded', ['smoke', 'owner-acceptance', 'protected-ci', 'dev-delivery'], publishedTuple);
}
for (const kind of ['dev-integration', 'config-only', 'prod-release']) test(`${kind}: exclusive hold, publication and immutable input`, () => {
  const initial = createLifecycleState(); const a = makeAttempt(kind); const reserved = reserve(initial, a);
  assert.deepEqual(initial, createLifecycleState());
  assert.throws(() => reserve(reserved, makeAttempt(kind)), /blocks/);
  const done = finish(reserved, a, tuple(a.target)); assert.equal(done.hold, null); assert.equal(done.publishedTuples[0].appSha, sha('a'));
});
test('strict state/event schemas, IDs, phases, owners, targets and previous tuples', () => {
  const s = createLifecycleState(); assert.throws(() => validateLifecycleState({ ...s, hold: undefined }));
  assert.throws(() => validateLifecycleState({ ...s, extra: true }));
  const a = makeAttempt('dev-integration'); assert.throws(() => reserve(s, { ...a, phase: 'succeeded' }));
  assert.throws(() => reserve(s, { ...a, kind: 'unknown' })); assert.throws(() => reserve(s, { ...a, target: 'prod' }));
  assert.throws(() => reserve(s, { ...a, expectedPreviousTuple: tuple('dev') }));
  const reserved = reserve(s, a);
  assert.throws(() => transitionLifecycle(reserved, { type: 'advance', actorId: 102, attemptId: a.id, phase: 'prepared', proofs: [], publishedTuple: null, receipt: ref() }), /owner/);
  assert.throws(() => transitionLifecycle(reserved, { type: 'timeout', actorId: 101 }), /Unknown/);
  assert.throws(() => advance(reserved, a, 'succeeded'));
  assert.throws(() => validateLifecycleState({ ...reserved, activeAttempts: [reserved.activeAttempts[0], reserved.activeAttempts[0]] }));
});
test('every mutation needs a prior journaled intent, including preparation', () => {
  const a = makeAttempt('dev-integration'); let s = reserve(createLifecycleState(), a);
  assert.throws(() => transitionLifecycle(s, { type: 'result', actorId: 101, attemptId: a.id, operationId: 'missing', status: 'success', receipt: ref() }), /Invalid/);
  assert.throws(() => transitionLifecycle(s, { type: 'intent', actorId: 101, attemptId: a.id, operationId: 'one', operation: 'deploy', receipt: ref() }), /authorization/);
  s = transitionLifecycle(s, { type: 'intent', actorId: 101, attemptId: a.id, operationId: 'prep', operation: 'prepare', receipt: ref() });
  assert.throws(() => advance(s, a, 'prepared'), /Unresolved/);
  const restarted = JSON.parse(JSON.stringify(s)); assert.throws(() => reserve(restarted, makeAttempt('config-only')));
  s = transitionLifecycle(restarted, { type: 'result', actorId: 101, attemptId: a.id, operationId: 'prep', status: 'unknown', receipt: ref() });
  assert.equal(s.hold.attemptId, a.id); assert.throws(() => reserve(s, makeAttempt('dev-integration')));
  assert.throws(() => transitionLifecycle(s, { type: 'reconcile', actorId: 101, attemptId: a.id, workersStopped: false, observedTuple: tuple('dev'), receipt: ref() }));
  s = transitionLifecycle(s, { type: 'reconcile', actorId: 101, attemptId: a.id, workersStopped: true, observedTuple: tuple('dev'), receipt: ref() });
  assert.equal(s.hold, null); assert.equal(s.publishedTuples[0].target, 'dev');
});
test('authorization gates apply before PROD mutation, not after publication', () => {
  for (const kind of ['prod-release', 'app-only-hotfix']) {
    const a = makeAttempt(kind); const s = advance(reserve(createLifecycleState(), a), a, 'prepared');
    for (const required of kind === 'prod-release' ? ['three-agreements', 'dev-acceptance', 'recovery'] : ['three-agreements', 'empty-sql', 'observed-prod', 'hotfix-tests']) {
      assert.throws(() => advance(s, a, 'mutating', gates.filter(k => k !== required)), /Missing/);
    }
  }
});
for (const prefix of ['P', 'P,A,B']) test(`worked P/A/B/C/H hotfix and restart: actual PROD prefix ${prefix}`, () => {
  let s = createLifecycleState(); const prod = tuple('prod', 'a', prefix); s.publishedTuples = [prod, tuple('dev', 'b', 'P,A,B')];
  // C is on main but undeployed; failed normal release retains its hold.
  const release = makeAttempt('prod-release', prod); s = reserve(s, release); s = advance(s, release, 'unknown');
  const hotfix = makeAttempt('app-only-hotfix', prod);
  assert.throws(() => reserve(s, hotfix));
  s = transitionLifecycle(s, { type: 'transfer-hotfix', actorId: 101, attemptId: release.id, attempt: hotfix, workersStopped: true, observedTuple: prod, receipt: ref() });
  s = finish(s, hotfix, tuple('prod', 'f', prefix));
  s = JSON.parse(JSON.stringify(s)); assert.equal(s.reconciliationObligation.hotfixSha, sha('f'));
  assert.throws(() => reserve(s, makeAttempt('dev-integration', s.publishedTuples.find(t => t.target === 'dev'))));
  const nomination = { mrId: 77, candidateSha: sha('e') };
  s = transitionLifecycle(s, { type: 'nominate', actorId: 101, nomination, reviewRef: ref(), receipt: ref() });
  const reconciliation = makeAttempt('dev-reconciliation', s.publishedTuples.find(t => t.target === 'dev'), nomination);
  assert.throws(() => reserve(s, { ...reconciliation, nomination: { ...nomination, candidateSha: sha('d') } }));
  s = reserve(s, reconciliation);
  const done = finish(s, reconciliation, tuple('dev', 'e', 'P,A,B'));
  assert.equal(done.reconciliationObligation, null); assert.equal(done.hold, null);
});

test('unknown proofs and success without a journaled publication are denied', () => {
  const a = makeAttempt('dev-integration'); let s = reserve(createLifecycleState(), a);
  assert.throws(() => advance(s, a, 'prepared', ['invented-proof']), /Unknown proof/);
  s = advance(s, a, 'prepared'); s = advance(s, a, 'mutating', gates);
  s = advance(s, a, 'verifying');
  assert.throws(() => advance(s, a, 'succeeded', ['smoke', 'owner-acceptance'], tuple('dev')), /publication/);
});
