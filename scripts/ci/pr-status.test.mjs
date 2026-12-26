import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluate, logExcerpt, main, parseArgs } from './pr-status.mjs';

const HEAD = 'a'.repeat(40);
const MERGE = 'b'.repeat(40);
let nextId = 1;

const run = (name, conclusion, { workflow = 'GymTrack CI', runId = 10, event = 'pull_request', id = nextId++ } = {}) => ({
  __typename: 'CheckRun',
  databaseId: id,
  name,
  status: conclusion ? 'COMPLETED' : 'IN_PROGRESS',
  conclusion,
  checkSuite: { workflowRun: { databaseId: runId, event, workflow: { name: workflow } } },
});
const commit = (oid, nodes, hasNextPage = false) => ({ oid, statusCheckRollup: { contexts: { pageInfo: { hasNextPage }, nodes } } });
const pull = (nodes, overrides = {}) => ({
  number: 12, title: 'Example', state: 'OPEN', isDraft: false, baseRefName: 'develop', headRefName: 'feat/1-example', headRefOid: HEAD,
  mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED', reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
  commits: { nodes: [{ commit: commit(HEAD, nodes) }] }, mergeCommit: null, ...overrides,
});
const merged = (nodes, overrides = {}) => pull([], { state: 'MERGED', mergeCommit: commit(MERGE, nodes), ...overrides });

function fakeGitHub(pulls, { alerts = '[]', log = '' } = {}) {
  const calls = [];
  const remaining = [...pulls];
  const gh = async args => {
    const target = args[1];
    calls.push(target);
    if (target === 'graphql') {
      const value = remaining.length > 1 ? remaining.shift() : remaining[0];
      if (value instanceof Error) throw value;
      return JSON.stringify({ data: { repository: { pullRequest: value } } });
    }
    const value = target.endsWith('/logs') ? log : alerts;
    if (value instanceof Error) throw value;
    return value;
  };
  let clock = 0;
  return { calls, deps: { gh, now: () => clock, sleep: async ms => { clock += ms; } } };
}

test('accepts one pull request number and an optional wait flag', () => {
  assert.deepEqual(parseArgs(['12']), { number: 12, wait: false });
  assert.deepEqual(parseArgs(['--wait', '12']), { number: 12, wait: true });
  for (const argv of [[], ['0'], ['12', '13'], ['1;id'], ['--watch', '12']]) assert.throws(() => parseArgs(argv), /usage/);
});

test('one status read reports the gate, merge state, alerts and unresolved threads', async () => {
  const threads = { pageInfo: { hasNextPage: false }, nodes: [
    { isResolved: false, path: 'a.ts', line: 4, comments: { nodes: [{ author: { login: 'reviewer' }, body: 'Check\nthis\u001b[31m' }] } },
    { isResolved: true, path: 'b.ts', line: 1, comments: { nodes: [] } },
  ] };
  const github = fakeGitHub([pull([run('validation / app', 'SUCCESS'), run('validation-gate', 'SUCCESS')], { reviewThreads: threads })]);
  const { exitCode, output } = await main(['12'], github.deps);
  assert.equal(exitCode, 0);
  assert.equal(github.calls.length, 2);
  assert.match(output, new RegExp(`^head ${HEAD}$`, 'm'));
  assert.match(output, /^gate validation-gate in run 10: PASSED$/m);
  assert.match(output, /code scanning alerts 0$/m);
  assert.match(output, /^unresolved threads 1\n {2}a\.ts:4 reviewer: Check this \[31m$/m);
  assert.doesNotMatch(output, /b\.ts/);
});

test('a pending gate is never reported as passed', () => {
  for (const nodes of [[], [run('validation / app', 'SUCCESS')], [run('validation / app', null), run('validation-gate', 'SUCCESS')], [run('validation-gate', 'SKIPPED')]]) {
    assert.equal(evaluate(pull(nodes)).verdict, 'PENDING');
  }
});

test('the gate must come from the right workflow, event and newest run', () => {
  const cases = [
    [run('validation-gate', 'SUCCESS', { workflow: 'GymTrack release' })],
    [run('validation-gate', 'SUCCESS', { event: 'workflow_dispatch' })],
    [run('validation-gate', 'SUCCESS', { runId: 10 }), run('validation / app', null, { runId: 11 })],
  ];
  for (const nodes of cases) assert.equal(evaluate(pull(nodes)).verdict, 'PENDING');
  const rerun = [run('validation-gate', 'FAILURE', { id: 100 }), run('validation-gate', 'SUCCESS', { id: 101 })];
  assert.equal(evaluate(pull(rerun)).verdict, 'PASSED');
});

test('a release pull request needs release-gate, and a merged release waits for every production job', () => {
  const release = { workflow: 'GymTrack release' };
  const open = [run('validation-gate', 'SUCCESS'), run('validation-gate', 'SUCCESS', release)];
  assert.equal(evaluate(pull(open, { baseRefName: 'main' })).verdict, 'PENDING');
  assert.equal(evaluate(pull([...open, run('release-gate', 'SUCCESS', release)], { baseRefName: 'main' })).verdict, 'PASSED');
  const push = { ...release, event: 'push' };
  const live = [run('release-gate', 'SUCCESS', push), run('production', null, push)];
  assert.equal(evaluate(merged(live, { baseRefName: 'main' })).verdict, 'PENDING');
});

test('a merged pull request reports the push run on the merge commit and skips alerts', async () => {
  const github = fakeGitHub([merged([run('validation-gate', 'SUCCESS', { event: 'push' })])]);
  const { exitCode, output } = await main(['12'], github.deps);
  assert.equal(exitCode, 0);
  assert.deepEqual(github.calls, ['graphql']);
  assert.match(output, new RegExp(`^merge commit ${MERGE}$`, 'm'));
  assert.equal(evaluate(merged([run('validation-gate', 'SUCCESS')])).verdict, 'PENDING');
});

test('incomplete or unknown evidence is unverified', async () => {
  const truncated = pull([], { commits: { nodes: [{ commit: commit(HEAD, [run('validation-gate', 'SUCCESS')], true) }] } });
  const cases = [truncated, pull([], { baseRefName: 'feat/other' }), pull([], { baseRefName: 'constructor' }), pull([], { headRefOid: MERGE }), merged([], { mergeCommit: null }), null, new Error('HTTP 502')];
  for (const value of cases) {
    const { exitCode, output } = await main(['12'], fakeGitHub([value]).deps);
    assert.equal(exitCode, 2, output);
    assert.doesNotMatch(output, /PASSED/);
  }
});

test('an unreadable alert list is reported as unavailable, not zero', async () => {
  for (const alerts of [new Error('HTTP 403'), '{"message":"denied"}']) {
    const { output } = await main(['12'], fakeGitHub([pull([run('validation-gate', 'SUCCESS')])], { alerts }).deps);
    assert.match(output, /code scanning alerts unavailable$/m);
  }
});

test('waiting stops when the gate settles and survives a short read failure', async () => {
  const pending = pull([run('validation / app', null)]);
  const github = fakeGitHub([pending, new Error('HTTP 502'), pending, pull([run('validation-gate', 'SUCCESS')])]);
  const { exitCode } = await main(['12', '--wait'], github.deps);
  assert.equal(exitCode, 0);
  assert.equal(github.calls.filter(call => call === 'graphql').length, 4);
});

test('waiting stops at the first failed job and prints its error', async () => {
  const pending = pull([run('validation / app', null), run('validation / database', null)]);
  const failed = pull([run('validation / app', 'FAILURE', { id: 77 }), run('validation / database', null)]);
  const github = fakeGitHub([pending, failed], { log: '2026-12-26T09:00:00.1234567Z not ok 1 - example\n2026-12-26T09:00:01.0000000Z ##[error]Process completed with exit code 1.\n' });
  const { exitCode, output } = await main(['12', '--wait'], github.deps);
  assert.equal(exitCode, 1);
  assert.ok(github.calls.includes('repos/gymtracksaas/gymsas/actions/jobs/77/logs'));
  assert.match(output, /log GymTrack CI \/ validation \/ app FAILURE\n {2}not ok 1 - example\n {2}##\[error\]Process completed with exit code 1\./);
});

test('failed logs allow color codes and still load with an older GitHub CLI', async () => {
  const requests = [];
  const gh = async args => {
    if (args[1] === 'graphql') return JSON.stringify({ data: { repository: { pullRequest: pull([run('validation / app', 'FAILURE')]) } } });
    if (!args[1].endsWith('/logs')) return '[]';
    requests.push(args.slice(2));
    if (args.includes('--allow-escape-sequences')) throw new Error('unknown flag: --allow-escape-sequences');
    return '\u001b[31mbroken\u001b[0m\n##[error]exit 1';
  };
  const { output } = await main(['12'], { gh });
  assert.deepEqual(requests, [['--allow-escape-sequences'], []]);
  assert.match(output, /^ {2}broken\n {2}##\[error\]exit 1$/m);
});

test('waiting never carries evidence over to a new commit', async () => {
  const moved = pull([], { headRefOid: MERGE, commits: { nodes: [{ commit: commit(MERGE, [run('validation-gate', 'SUCCESS')]) }] } });
  const { exitCode, output } = await main(['12', '--wait'], fakeGitHub([pull([run('validation / app', null)]), moved]).deps);
  assert.equal(exitCode, 2);
  assert.match(output, /the commit changed from a{40} while waiting/);
});

test('waiting ends as pending at its deadline and fails after repeated read errors', async () => {
  const pending = pull([run('validation / app', null)]);
  assert.equal((await main(['12', '--wait'], fakeGitHub([pending]).deps)).exitCode, 3);
  const broken = await main(['12', '--wait'], fakeGitHub([pending, new Error('HTTP 502')]).deps);
  assert.equal(broken.exitCode, 2);
  assert.match(broken.output, /HTTP 502/);
});

test('a log excerpt keeps the lines before the first error and drops timestamps and colors', () => {
  const noise = Array.from({ length: 60 }, (_, index) => `2026-12-26T09:00:00.0000000Z line ${index}`);
  const excerpt = logExcerpt([...noise, '2026-12-26T09:00:01.0000000Z \u001b[31mboom\u001b[0m', '2026-12-26T09:00:02.0000000Z ##[error]exit 1', '2026-12-26T09:00:03.0000000Z Post job cleanup.'].join('\n'));
  assert.equal(excerpt.length, 25);
  assert.deepEqual(excerpt.slice(-2), ['boom', '##[error]exit 1']);
});
