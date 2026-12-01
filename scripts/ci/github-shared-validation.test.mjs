import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertSharedJobs } from './github-shared-validation.mjs';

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
