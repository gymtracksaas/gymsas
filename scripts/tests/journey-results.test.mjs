import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { assertJourneyCleanup, assertJourneySelection, assertProofSources, classifyProof, completeJourney, failedJourneyExit, pairProofScreenshots, parseBalancedShardRequest, planBalancedShard, proofExit, summarize } from '../qa/journey-results.mjs';

test('journey acceptance requires one successful cleanup per actual resource, excluding synthetic probes', () => {
  const encode = (...events) => events.map(event => JSON.stringify(event)).join('\n') + '\n';
  const start = { event: 'acquire', id: 'db', resource: 'journey database', worker: 21 };
  const finish = { ...start, event: 'cleanup', status: 'passed' };
  const probe = { event: 'cleanup-probe', status: 'failed' };
  assert.deepEqual(assertJourneyCleanup(encode(start, probe, finish)), { 'journey database': 1 });
  assert.throws(() => assertJourneyCleanup(encode(start)), /incomplete/);
  assert.throws(() => assertJourneyCleanup(encode(probe)), /incomplete/);
  assert.throws(() => assertJourneyCleanup(encode(finish)), /no matching/);
  assert.throws(() => assertJourneyCleanup(encode(start, { ...finish, worker: 22 })), /no matching/);
  assert.throws(() => assertJourneyCleanup(encode(start, { ...finish, status: 'failed' })), /cleanup failed/);
  assert.throws(() => assertJourneyCleanup(encode(start, finish, finish)), /no matching/);
  assert.throws(() => assertJourneyCleanup('invalid'), SyntaxError);
  const parentAcquire = { event: 'acquire', id: 'tpl', resource: 'template database check', worker: 10 };
  const parentFinish = { ...parentAcquire, event: 'cleanup', status: 'passed' };
  assert.throws(
    () => assertJourneyCleanup(encode(parentAcquire, parentFinish), { runnerPid: 10, requireWorker: true }),
    /worker cleanup evidence is missing/,
  );
  assert.deepEqual(
    assertJourneyCleanup(encode(parentAcquire, start, finish, parentFinish), { runnerPid: 10, requireWorker: true }),
    { 'journey database': 1, 'template database check': 1 },
  );
});

function side(status = 'failed', overrides = {}) {
  const error = { message: 'expect received inactive' };
  return { cleanup: 'passed', discovered: 1, exitCode: status === 'passed' ? 0 : 1,
    summary: summarize({ suites: [{ specs: [{ title: 'regression', file: 'member-list.spec.ts', tests: [{ status: status === 'passed' ? 'expected' : 'unexpected', results: [{ status, errors: status === 'passed' ? [] : [error] }] }] }] }] }),
    steps: [{ title: 'clear filters', category: 'test.step' }, { category: 'expect', parents: ['clear filters'], error }], ...overrides };
}

test('evidence failures override a successful child exit and preserve an existing failure', () => {
  for (const code of [0, null, undefined]) assert.equal(failedJourneyExit(code), 1);
  assert.equal(failedJourneyExit(124), 124);
});

test('proof requires the selected assertion on base and a successful head', () => {
  assert.equal(proofExit(classifyProof(side(), 'clear filters'), classifyProof(side('passed'), 'clear filters')), 0);
  assert.equal(classifyProof(side(), 'unrelated assertion'), 'scenario');
  assert.equal(proofExit('passed', 'passed'), 1);
  assert.equal(proofExit('scenario', 'passed'), 3);
});

test('startup, skipped, retries, multiple tests and teardown errors cannot prove a regression', () => {
  assert.equal(classifyProof(undefined, 'clear filters'), 'setup');
  for (const status of ['skipped', 'timedOut', 'interrupted']) assert.notEqual(classifyProof(side(status), 'clear filters'), 'assertion');
  const multiple = side(); multiple.summary.selected = 2;
  assert.equal(classifyProof(multiple, 'clear filters'), 'setup');
  const teardown = side(); teardown.summary.tests[0].results[0].errors.push({ message: 'cleanup failed' });
  assert.equal(classifyProof(teardown, 'clear filters'), 'scenario');
  const retry = side(); retry.summary.tests[0].results.push({ status: 'passed' });
  assert.equal(classifyProof(retry, 'clear filters'), 'setup');
  assert.equal(proofExit('setup', 'passed'), 2);
});

test('summary separates lifecycle checks from application behavior and preserves failure evidence', () => {
  const report = { suites: [{ specs: [{ title: 'cleanup', file: 'member-lifecycle.spec.ts', tests: [{ status: 'expected', results: [{ status: 'passed' }] }] }], suites: [{ specs: [{ title: 'owner', file: 'owner-journey.spec.ts', tests: [{ status: 'unexpected', results: [{ status: 'failed' }] }] }] }] }] };
  const summary = summarize(report);
  assert.deepEqual([summary.selected, summary.passed, summary.failed, summary.harness, summary.behavior], [2, 1, 1, 1, 1]);
});

test('Playwright JSON formatted errors match the original reporter error without accepting unrelated errors', () => {
  const recorded = side();
  recorded.summary.tests[0].results[0].error = { message: 'expect received inactive' };
  recorded.summary.tests[0].results[0].errors[0] = { message: 'expect received inactive\n source snippet\n stack trace' };
  assert.equal(classifyProof(recorded, 'clear filters'), 'assertion');
  recorded.summary.tests[0].results[0].error.message = 'different error';
  assert.equal(classifyProof(recorded, 'clear filters'), 'scenario');
});

test('proof rejects the wrong semantic assertion and a head that never reaches the target', () => {
  assert.equal(classifyProof(side(), 'clear filters', 'different expectation'), 'scenario');
  assert.equal(classifyProof(side(), 'clear filters', 'received inactive'), 'assertion');
  assert.equal(classifyProof(side('passed', { steps: [] }), 'clear filters'), 'scenario');
});
test('acceptance rejects missing inventory, skips, expected failures and report errors', () => {
  const good = side('passed').summary;
  assert.equal(completeJourney(good, 1), true);
  assert.equal(completeJourney(good, 0), false);
  assert.equal(completeJourney(good, 2), false);
  assert.equal(completeJourney({ ...good, passed: 0 }, 1), false);
  assert.equal(completeJourney({ ...good, skipped: 1 }, 1), false);
  assert.equal(completeJourney({ ...good, errors: [{}] }, 1), false);
});

test('proof accepts recovered polling attempts only under a completed successful expectation', () => {
  const recorded = side();
  const earlier = { id: 1, parentId: 2, category: 'expect', parents: ['poll until ready'], error: { message: 'not ready yet' } };
  const polling = { id: 2, category: 'expect', parents: [] };
  recorded.steps.unshift(earlier, polling);
  assert.equal(classifyProof(recorded, 'clear filters'), 'assertion');
  polling.error = { message: 'polling timed out' };
  assert.equal(classifyProof(recorded, 'clear filters'), 'scenario');
  delete polling.error;
  polling.category = 'test.step';
  assert.equal(classifyProof(recorded, 'clear filters'), 'scenario');
  polling.category = 'expect';
  earlier.parentId = 99;
  assert.equal(classifyProof(recorded, 'clear filters'), 'scenario');
  earlier.parentId = 1;
  assert.equal(classifyProof(recorded, 'clear filters'), 'scenario');
});

test('an earlier caught assertion inside the target cannot hide behind the final matching error', () => {
  const recorded = side();
  recorded.steps.splice(1, 0, { category: 'expect', parents: ['clear filters'], error: { message: 'earlier wrong state' } });
  assert.equal(classifyProof(recorded, 'clear filters', 'received inactive'), 'scenario');
});

test('grouped journey proof requires a passing case from every explicitly selected file', () => {
  const rootDir = resolve('fixture/tests/e2e');
  const files = ['member-permissions/a.spec.ts', 'member-permissions/b.spec.ts'];
  const report = { config: { rootDir }, suites: [{ specs: files.map(file => ({ file, title: 'new case', tests: [{ status: 'expected', results: [{ status: 'passed' }] }] })) }] };
  assert.doesNotThrow(() => assertJourneySelection(report, files.map(file => resolve(rootDir, file))));
  report.suites[0].specs[1].tests[0].results[0].status = 'skipped';
  assert.throws(() => assertJourneySelection(report, files.map(file => resolve(rootDir, file))), /b.spec/);
  report.suites[0].specs.pop();
  assert.throws(() => assertJourneySelection(report, files.map(file => resolve(rootDir, file))), /b.spec/);
});

test('proof screenshot pairing links matching base/head checkpoints, flags missing counterparts and ignores non-proof attachments', () => {
  const proofRoot = resolve('fixture/proof-1');
  const baseAttempts = [
    {
      attempt: 1,
      attachments: [
        { project: 'chromium-member-permissions', test: ['member-list.spec.ts', 'regression'], retry: 0, name: 'proof:before-assert', contentType: 'image/png', path: resolve(proofRoot, 'base/1/test-results/proof-before-assert.png') },
        { project: 'chromium-member-permissions', test: ['member-list.spec.ts', 'regression'], retry: 0, name: 'proof:base-only', contentType: 'image/png', path: resolve(proofRoot, 'base/1/test-results/proof-base-only.png') },
        { project: 'chromium-member-permissions', test: ['member-list.spec.ts', 'regression'], retry: 0, name: 'screenshot', contentType: 'image/png', path: resolve(proofRoot, 'base/1/test-results/test-failed-1.png') },
        { project: 'chromium-member-permissions', test: ['member-list.spec.ts', 'regression'], retry: 1, name: 'proof:retry-only', contentType: 'image/png', path: resolve(proofRoot, 'base/1/test-results/proof-retry-only.png') },
      ],
    },
  ];
  const headAttempts = [
    {
      attempt: 1,
      attachments: [
        { project: 'chromium-member-permissions', test: ['member-list.spec.ts', 'regression'], retry: 0, name: 'proof:before-assert', contentType: 'image/png', path: resolve(proofRoot, 'head/1/test-results/proof-before-assert.png') },
        { project: 'chromium-member-permissions', test: ['member-list.spec.ts', 'regression'], retry: 0, name: 'proof:head-only', contentType: 'image/png', path: resolve(proofRoot, 'head/1/test-results/proof-head-only.png') },
      ],
    },
  ];
  const pairs = pairProofScreenshots(baseAttempts, headAttempts, proofRoot);
  assert.deepEqual(pairs, [
    {
      attempt: 1,
      project: 'chromium-member-permissions',
      test: ['member-list.spec.ts', 'regression'],
      label: 'base-only',
      base: 'base/1/test-results/proof-base-only.png',
      head: null,
      status: 'missing-head',
    },
    {
      attempt: 1,
      project: 'chromium-member-permissions',
      test: ['member-list.spec.ts', 'regression'],
      label: 'before-assert',
      base: 'base/1/test-results/proof-before-assert.png',
      head: 'head/1/test-results/proof-before-assert.png',
      status: 'paired',
    },
    {
      attempt: 1,
      project: 'chromium-member-permissions',
      test: ['member-list.spec.ts', 'regression'],
      label: 'head-only',
      base: null,
      head: 'head/1/test-results/proof-head-only.png',
      status: 'missing-base',
    },
  ]);
});

test('either side with cleanup, inventory or runner errors makes the proof a setup failure', () => {
  for (const failure of [{ cleanup: 'failed' }, { discovered: 0 }, { error: 'runner failed' }, { cleanupError: 'teardown failed' }]) {
    assert.equal(proofExit(classifyProof(side('failed', failure), 'clear filters'), 'passed'), 2);
    assert.equal(proofExit('assertion', classifyProof(side('passed', failure), 'clear filters')), 2);
  }
});

test('proof requires stable application source per side and stable test source across sides', () => {
  const source = { sha: 'base', diffHash: 'app', untrackedHash: 'tracked' };
  const testSource = { sha: 'head', diffHash: 'harness', untrackedHash: 'tracked' };
  const first = { attempt: 1, source, testSource };
  const second = { ...first, attempt: 2 };
  assert.doesNotThrow(() => assertProofSources('base', [first, second]));
  assert.doesNotThrow(() => assertProofSources('head', [{ ...first, source: { ...source, sha: 'head' } }], testSource));
  assert.throws(() => assertProofSources('base', [first, { ...second, source: { ...source, diffHash: 'drift' } }]), /base source changed/);
  assert.throws(() => assertProofSources('head', [first, { ...second, testSource: { ...testSource, untrackedHash: 'drift' } }], testSource), /head testSource changed/);
  assert.throws(() => assertProofSources('head', [first], { ...testSource, sha: 'different' }), /between base and head/);
});

test('balanced shard parsing handles --shard forms, rejects malformed specs, and defers filtered runs', () => {
  assert.equal(parseBalancedShardRequest(['--project=chromium-member-permissions']), null);
  assert.deepEqual(
    parseBalancedShardRequest(['--shard=2/4', '--project', 'chromium-member-permissions']),
    { index: 2, total: 4, remainingArgs: ['--project', 'chromium-member-permissions'] },
  );
  assert.deepEqual(
    parseBalancedShardRequest(['--shard', '1/2']),
    { index: 1, total: 2, remainingArgs: [] },
  );
  assert.equal(parseBalancedShardRequest(['--shard=1/4', 'member-list.spec.ts']), null);
  assert.equal(parseBalancedShardRequest(['--shard=1/4', '--grep', 'owner']), null);
  assert.equal(parseBalancedShardRequest(['--shard=1/4'], ['tests/e2e/member-permissions/member-list.spec.ts']), null);
  for (const invalid of [['--shard=0/4'], ['--shard=5/4'], ['--shard=abc'], ['--shard=1/4', '--shard=2/4']]) {
    assert.throws(() => parseBalancedShardRequest(invalid), /shard/i, invalid.join(' '));
  }
});

test('balanced shard planning partitions every spec file exactly once and accounts for smoke-shard overhead', () => {
  const sampleFiles = [
    'member-permissions/screen-requests.spec.ts',
    'member-permissions/frontend-screens.spec.ts',
    'member-permissions/cash-checkout.spec.ts',
    'member-permissions/roles-staff.spec.ts',
    'member-permissions/member-list.spec.ts',
    'member-permissions/new-unweighted.spec.ts',
  ];
  const tests = sampleFiles.flatMap(file => [{ file }, { file }]);
  const assigned = [];
  const shard3Files = planBalancedShard(tests, 3, 4).files;
  for (let s = 1; s <= 4; s += 1) {
    const plan = planBalancedShard(tests, s, 4);
    assigned.push(...plan.files);
    for (const pattern of plan.patterns) {
      assert.match(pattern, /^\(\?:\^\|\/\)/);
      assert.match(pattern, /\$$/);
    }
  }
  assert.deepEqual([...assigned].sort(), [...sampleFiles].sort());
  assert.equal(new Set(assigned).size, sampleFiles.length);
  assert.ok(!shard3Files.includes('member-permissions/screen-requests.spec.ts'));
  assert.throws(() => planBalancedShard(tests, 0, 4), /Invalid shard/);
  assert.throws(() => planBalancedShard(tests, 5, 4), /Invalid shard/);
});
