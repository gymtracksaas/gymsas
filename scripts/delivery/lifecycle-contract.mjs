import { isDeepStrictEqual } from 'node:util';

export const SCHEMA_VERSION = 1;
export const OPERATION_KINDS = Object.freeze(['dev-integration', 'config-only', 'prod-release', 'app-only-hotfix', 'dev-reconciliation']);
export const ATTEMPT_PHASES = Object.freeze(['reserved', 'prepared', 'mutating', 'verifying', 'succeeded', 'failed', 'unknown']);
export const TERMINAL_PHASES = Object.freeze(['succeeded', 'failed', 'unknown', 'reconciled']);
export const NON_SUCCESS_TERMINAL_PHASES = Object.freeze(['failed', 'unknown']);
export const HOLD_KINDS = Object.freeze(['integration', 'release']);
const PROOF_KINDS = new Set(['ci', 'review', 'prepared', 'compatibility', 'three-agreements', 'recovery', 'dev-acceptance', 'observed-prod', 'empty-sql', 'hotfix-tests', 'smoke', 'owner-acceptance', 'protected-ci', 'dev-delivery']);
const deny = (message) => { throw new Error(`LIFECYCLE_DENIED: ${message}`); };
function shape(value, keys) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k))) deny(`Expected fields: ${keys.join(', ')}`);
}
function text(v) { if (typeof v !== 'string' || !v.trim()) deny('Expected nonempty string'); }
function hex(v, n) { if (typeof v !== 'string' || !new RegExp(`^[a-f0-9]{${n}}$`).test(v)) deny('Invalid digest/SHA'); }
function id(v) { if (!Number.isSafeInteger(v) || v < 1) deny('Invalid human ID'); }
function ref(v) { shape(v, ['digest', 'serviceId']); hex(v.digest, 64); text(v.serviceId); }
function tuple(v) {
  shape(v, ['target', 'appSha', 'configSha', 'schemaPrefix', 'catalogDigest', 'deploymentId']);
  if (!['dev', 'prod'].includes(v.target)) deny('Unknown target');
  hex(v.appSha, 40); hex(v.configSha, 40); text(v.schemaPrefix); hex(v.catalogDigest, 64); text(v.deploymentId);
}
function nomination(v) { shape(v, ['mrId', 'candidateSha']); id(v.mrId); hex(v.candidateSha, 40); }
function unique(values, label) { if (new Set(values).size !== values.length) deny(`Duplicate ${label}`); }
function attempt(v) {
  shape(v, ['id', 'target', 'kind', 'ownerId', 'runId', 'expectedPreviousTuple', 'payloadDigest', 'phase', 'intendedOperations', 'observedResults', 'nomination']);
  text(v.id); id(v.ownerId); text(v.runId); hex(v.payloadDigest, 64);
  if (!OPERATION_KINDS.includes(v.kind) || ![...ATTEMPT_PHASES, 'reconciled'].includes(v.phase)) deny('Unknown operation/phase');
  if (!['dev', 'prod'].includes(v.target)) deny('Unknown target');
  if (['prod-release', 'app-only-hotfix'].includes(v.kind) && v.target !== 'prod') deny('PROD operation on DEV');
  if (['dev-integration', 'dev-reconciliation'].includes(v.kind) && v.target !== 'dev') deny('DEV operation on PROD');
  if (v.expectedPreviousTuple !== null) { tuple(v.expectedPreviousTuple); if (v.expectedPreviousTuple.target !== v.target) deny('Previous tuple target mismatch'); }
  if (!Array.isArray(v.intendedOperations) || !Array.isArray(v.observedResults)) deny('Missing operation journal');
  v.intendedOperations.forEach(o => { shape(o, ['id', 'operation', 'intentRef']); text(o.id); text(o.operation); ref(o.intentRef); });
  unique(v.intendedOperations.map(o => o.id), 'operation');
  v.observedResults.forEach(o => {
    shape(o, ['operationId', 'status', 'receiptRef']); text(o.operationId); ref(o.receiptRef);
    if (!['success', 'failed', 'unknown'].includes(o.status) || !v.intendedOperations.some(i => i.id === o.operationId)) deny('Result without matching intent');
  });
  unique(v.observedResults.map(o => o.operationId), 'result');
  if (v.nomination !== null) nomination(v.nomination);
  if ((v.kind === 'dev-reconciliation') !== (v.nomination !== null)) deny('Reconciliation nomination mismatch');
}
export function validateLifecycleState(state) {
  shape(state, ['schemaVersion', 'activeAttempts', 'publishedTuples', 'hold', 'reconciliationObligation', 'receipts']);
  if (state.schemaVersion !== 1) deny('Unknown schema version');
  for (const key of ['activeAttempts', 'publishedTuples', 'receipts']) if (!Array.isArray(state[key])) deny(`Invalid ${key}`);
  state.activeAttempts.forEach(attempt); unique(state.activeAttempts.map(a => a.id), 'attempt');
  state.publishedTuples.forEach(tuple); unique(state.publishedTuples.map(t => t.target), 'published target');
  if (state.hold !== null) {
    shape(state.hold, ['kind', 'ownerId', 'attemptId']); id(state.hold.ownerId); text(state.hold.attemptId);
    const a = state.activeAttempts.find(a => a.id === state.hold.attemptId);
    if (!HOLD_KINDS.includes(state.hold.kind) || !a || a.ownerId !== state.hold.ownerId || ['succeeded', 'reconciled'].includes(a.phase)) deny('Invalid hold ownership');
    if (state.hold.kind !== (a.target === 'prod' ? 'release' : 'integration')) deny('Wrong hold kind');
  }
  const unresolved = state.activeAttempts.filter(a => !['succeeded', 'reconciled'].includes(a.phase));
  if (unresolved.length > 1 || (unresolved.length === 1 && state.hold?.attemptId !== unresolved[0].id)) deny('Unresolved attempt must exclusively own hold');
  if (state.reconciliationObligation !== null) {
    const o = state.reconciliationObligation;
    shape(o, ['hotfixSha', 'ownerId', 'nomination', 'hotfixReceipt']); hex(o.hotfixSha, 40); id(o.ownerId); ref(o.hotfixReceipt);
    if (o.nomination !== null) nomination(o.nomination);
    if (unresolved.some(a => a.kind !== 'dev-reconciliation' || !isDeepStrictEqual(a.nomination, o.nomination))) deny('Unrelated work under reconciliation obligation');
  }
  state.receipts.forEach(r => { shape(r, ['attemptId', 'event', 'ref']); text(r.attemptId); text(r.event); ref(r.ref); if (!state.activeAttempts.some(a => a.id === r.attemptId)) deny('Orphan receipt'); });
  unique(state.receipts.map(r => `${r.ref.serviceId}:${r.ref.digest}`), 'receipt');
  return state;
}
export function createLifecycleState() { return { schemaVersion: 1, activeAttempts: [], publishedTuples: [], hold: null, reconciliationObligation: null, receipts: [] }; }

// The caller must atomically persist the returned state BEFORE carrying out an
// intent. These pure transitions neither authenticate refs nor provide storage.
export function transitionLifecycle(input, event) {
  validateLifecycleState(input);
  const state = structuredClone(input);
  if (!event || typeof event !== 'object') deny('Missing event');
  const eventKeys = {
    reserve: ['type', 'actorId', 'attempt', 'receipt'],
    intent: ['type', 'actorId', 'attemptId', 'operationId', 'operation', 'receipt'],
    result: ['type', 'actorId', 'attemptId', 'operationId', 'status', 'receipt'],
    advance: ['type', 'actorId', 'attemptId', 'phase', 'proofs', 'publishedTuple', 'receipt'],
    reconcile: ['type', 'actorId', 'attemptId', 'workersStopped', 'observedTuple', 'receipt'],
    'transfer-hotfix': ['type', 'actorId', 'attemptId', 'attempt', 'workersStopped', 'observedTuple', 'receipt'],
    nominate: ['type', 'actorId', 'nomination', 'reviewRef', 'receipt'],
  }[event.type];
  if (!eventKeys) deny('Unknown event');
  shape(event, eventKeys); id(event.actorId); ref(event.receipt);
  const a = event.attemptId ? state.activeAttempts.find(a => a.id === event.attemptId) : null;
  if (event.attemptId && (!a || a.ownerId !== event.actorId || state.hold?.attemptId !== a.id || state.hold.ownerId !== event.actorId)) deny('Attempt/hold owner mismatch');
  const append = (attemptId) => state.receipts.push({ attemptId, event: event.type, ref: event.receipt });
  const reserve = (next) => {
    attempt(next);
    if (next.ownerId !== event.actorId || next.phase !== 'reserved' || next.intendedOperations.length || next.observedResults.length || state.activeAttempts.some(a => a.id === next.id)) deny('Invalid reservation');
    const actual = state.publishedTuples.find(t => t.target === next.target) ?? null;
    if (!isDeepStrictEqual(actual, next.expectedPreviousTuple)) deny('Previous tuple mismatch');
    const ob = state.reconciliationObligation;
    if (ob && (next.kind !== 'dev-reconciliation' || ob.ownerId !== event.actorId || !ob.nomination || !isDeepStrictEqual(next.nomination, ob.nomination))) deny('Only nominated reconciliation may proceed');
    if (!ob && next.kind === 'dev-reconciliation') deny('No reconciliation obligation');
    state.activeAttempts.push(structuredClone(next)); state.hold = { kind: next.target === 'prod' ? 'release' : 'integration', ownerId: next.ownerId, attemptId: next.id }; append(next.id);
  };
  if (event.type === 'reserve') {
    if (state.hold || state.activeAttempts.some(a => !['succeeded', 'reconciled'].includes(a.phase))) deny('Outstanding attempt blocks reservation');
    reserve(event.attempt);
  } else if (event.type === 'intent') {
    if (!['reserved', 'prepared', 'mutating'].includes(a.phase) || a.intendedOperations.some(o => o.id === event.operationId) || a.intendedOperations.length !== a.observedResults.length) deny('Operation already pending or invalid phase');
    text(event.operationId); text(event.operation);
    // Preparation writes are journaled too. Live migration/publication requires
    // the pre-mutation authorization advance, never just a reserved intent.
    if (event.operation !== 'prepare' && a.phase !== 'mutating') deny('Publication requires pre-mutation authorization');
    a.intendedOperations.push({ id: event.operationId, operation: event.operation, intentRef: event.receipt }); append(a.id);
  } else if (event.type === 'result') {
    const pending = a.intendedOperations.find(o => o.id === event.operationId);
    if (!pending || a.observedResults.some(o => o.operationId === event.operationId) || !['success', 'failed', 'unknown'].includes(event.status)) deny('Invalid operation result');
    a.observedResults.push({ operationId: event.operationId, status: event.status, receiptRef: event.receipt });
    if (event.status !== 'success') a.phase = event.status;
    append(a.id);
  } else if (event.type === 'advance') {
    const allowed = { reserved: ['prepared', 'failed', 'unknown'], prepared: ['mutating', 'failed', 'unknown'], mutating: ['verifying', 'failed', 'unknown'], verifying: ['succeeded', 'failed', 'unknown'] };
    if (!allowed[a.phase]?.includes(event.phase)) deny('Illegal phase transition');
    if (!Array.isArray(event.proofs)) deny('Missing proofs');
    event.proofs.forEach(p => { shape(p, ['kind', 'ref']); if (!PROOF_KINDS.has(p.kind)) deny('Unknown proof kind'); ref(p.ref); }); unique(event.proofs.map(p => p.kind), 'proof');
    const proof = kind => { if (!event.proofs.some(p => p.kind === kind)) deny(`Missing ${kind} proof`); };
    if (!['failed', 'unknown'].includes(event.phase) && (a.intendedOperations.length !== a.observedResults.length || a.observedResults.some(r => r.status !== 'success'))) deny('Unresolved operation');
    if (event.phase === 'mutating') {
      ['ci', 'review', 'prepared', 'compatibility'].forEach(proof);
      if (a.target === 'prod') { proof('three-agreements'); proof('recovery'); }
      if (a.kind === 'prod-release') proof('dev-acceptance');
      if (a.kind === 'app-only-hotfix') ['observed-prod', 'empty-sql', 'hotfix-tests'].forEach(proof);
    }
    if (event.phase === 'succeeded') {
      if (!a.intendedOperations.some(o => o.operation !== 'prepare' && a.observedResults.some(r => r.operationId === o.id && r.status === 'success'))) deny('No observed publication operation');
      ['smoke', 'owner-acceptance'].forEach(proof);
      if (a.kind === 'dev-reconciliation') ['protected-ci', 'dev-delivery'].forEach(proof);
      tuple(event.publishedTuple); if (event.publishedTuple.target !== a.target) deny('Published target mismatch');
      state.publishedTuples = state.publishedTuples.filter(t => t.target !== a.target).concat([structuredClone(event.publishedTuple)]);
      state.hold = null;
      if (a.kind === 'app-only-hotfix') state.reconciliationObligation = { hotfixSha: event.publishedTuple.appSha, ownerId: a.ownerId, nomination: null, hotfixReceipt: event.receipt };
      if (a.kind === 'dev-reconciliation') {
        if (event.publishedTuple.appSha !== a.nomination.candidateSha) deny('Reconciliation candidate mismatch');
        state.reconciliationObligation = null;
      }
    } else if (event.publishedTuple !== null) deny('Unexpected published tuple');
    a.phase = event.phase; append(a.id);
  } else if (event.type === 'reconcile' || event.type === 'transfer-hotfix') {
    if (!['failed', 'unknown'].includes(a.phase) || event.workersStopped !== true) deny('Stop/inspect outstanding worker before reconciliation');
    tuple(event.observedTuple); if (event.observedTuple.target !== a.target) deny('Observed target mismatch');
    state.publishedTuples = state.publishedTuples.filter(t => t.target !== a.target).concat([structuredClone(event.observedTuple)]);
    a.phase = 'reconciled'; state.hold = null;
    if (event.type === 'reconcile') append(a.id);
    if (event.type === 'transfer-hotfix') {
      if (a.kind !== 'prod-release' || event.attempt.kind !== 'app-only-hotfix' || event.attempt.target !== 'prod') deny('Invalid release-to-hotfix transfer');
      reserve(event.attempt);
    }
  } else if (event.type === 'nominate') {
    const ob = state.reconciliationObligation;
    if (!ob || ob.ownerId !== event.actorId || state.hold) deny('Reconciliation owner/hold mismatch');
    nomination(event.nomination); ref(event.reviewRef); ob.nomination = structuredClone(event.nomination);
    // Nomination/replacement gets an immutable receipt on the hotfix attempt.
    const hotfix = [...state.activeAttempts].reverse().find(a => a.kind === 'app-only-hotfix' && a.phase === 'succeeded');
    if (!hotfix) deny('Missing successful hotfix'); append(hotfix.id);
  }
  return validateLifecycleState(state);
}
