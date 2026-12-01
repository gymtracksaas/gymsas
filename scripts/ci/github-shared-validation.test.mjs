import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertSharedJobs, waitForSharedJobs } from './github-shared-validation.mjs';

const jobs = [
  'plan', 'web-validation', 'api-unit-validation', 'database-validation',
  'member-browser-validation (1/4)', 'member-browser-validation (2/4)',
  'member-browser-validation (3/4)', 'member-browser-validation (4/4)',
  'validation-gate', 'report-start', 'report-finish',
].map(name => ({ name, status: 'completed', conclusion: name.startsWith('report-') ? 'skipped' : 'success' }));

test('shared validation accepts the complete hosted job set', () => {
  assert.doesNotThrow(() => assertSharedJobs({ total_count: jobs.length, jobs }));
});

test('shared validation rejects missing, duplicate, skipped or failed required jobs', () => {
  for (const invalid of [
    jobs.slice(1),
    [jobs[1], ...jobs.slice(1)],
    [{ ...jobs[0], conclusion: 'skipped' }, ...jobs.slice(1)],
    [{ ...jobs[0], conclusion: 'failure' }, ...jobs.slice(1)],
    [{ ...jobs[0], status: 'in_progress' }, ...jobs.slice(1)],
    [{ ...jobs[0], name: 'unexpected-job' }, ...jobs.slice(1)],
  ]) {
    assert.throws(() => assertSharedJobs({ total_count: invalid.length, jobs: invalid }), /exact shared validation job set/);
  }
  assert.throws(() => assertSharedJobs({ total_count: jobs.length + 1, jobs }), /exact shared validation job set/);
});

test('shared validation retries while report-finish is absent or queued', async () => {
  const snapshots = [
    jobs.slice(0, -1),
    [...jobs.slice(0, -1), { name: 'report-finish', status: 'queued', conclusion: null }],
    jobs,
  ];
  let requests = 0;
  await waitForSharedJobs(async () => {
    const snapshot = snapshots[requests++];
    return { total_count: snapshot.length, jobs: snapshot };
  }, 0);
  assert.equal(requests, 3);
});

test('shared validation immediately rejects a terminal mismatch even with jobs missing', async () => {
  for (const conclusion of ['failure', 'cancelled', 'skipped']) {
    let requests = 0;
    await assert.rejects(waitForSharedJobs(async () => {
      requests++;
      return { total_count: 1, jobs: [{ ...jobs[0], conclusion }] };
    }, 0), new RegExp('plan.*completed.*' + conclusion));
    assert.equal(requests, 1);
  }
});

test('shared validation fails after five retries with the last observed job states', async () => {
  let requests = 0;
  await assert.rejects(waitForSharedJobs(async () => {
    requests++;
    const snapshot = requests === 1 ? [] : [{ ...jobs[0], status: 'in_progress', conclusion: null }];
    return { total_count: snapshot.length, jobs: snapshot };
  }, 0), /total_count=1.*plan.*in_progress.*null/);
  assert.equal(requests, 6);
});
