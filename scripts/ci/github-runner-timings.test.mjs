import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectGitHubRunnerTimings, runnerMinutes } from './github-runner-timings.mjs';

const started_at = '2026-12-04T12:00:00Z';
const completed_at = '2026-12-04T12:02:00Z';
const job = (id, label, conclusion = 'success') => ({
  id, labels: [label], status: 'completed', conclusion, started_at, completed_at,
});

test('runner time accounts independently for GitHub and Blacksmith vCPU minutes', () => {
  const jobs = [
    job(1, 'ubuntu-latest'), job(2, 'blacksmith-2vcpu-ubuntu-2604'),
    job(3, 'blacksmith-4vcpu-ubuntu-2604'), job(4, 'ubuntu-latest', 'skipped'),
  ];
  const fetched = path => path.includes('jobs')
    ? { jobs, total_count: jobs.length }
    : { id: Number(path.split('/').at(-1)), workflow_id: 435677871, run_attempt: 1, head_branch: 'main', status: 'completed' };
  const report = collectGitHubRunnerTimings(['242:123', '242:456'], fetched);
  assert.deepEqual(report.runs[0], { mr: '242', run: '123', githubMinutes: 2, blacksmith2VcpuMinutes: 6 });
  assert.deepEqual(report.mergeRequests, [{ mr: '242', runs: 2, githubMinutes: 4, blacksmith2VcpuMinutes: 12 }]);
  assert.throws(() => collectGitHubRunnerTimings(['242:123', '243:123'], fetched), /only appear once/);
});

test('runner time rejects incomplete or unclassified job records', () => {
  assert.throws(() => runnerMinutes({ total_count: 2, jobs: [job(1, 'ubuntu-latest')] }), /incomplete/);
  assert.throws(() => runnerMinutes({ total_count: 1, jobs: [job(1, 'unknown')] }), /runner labels/);
});
