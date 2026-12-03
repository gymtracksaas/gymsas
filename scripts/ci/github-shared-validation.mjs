import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const repository = 'EGA-BUILDS/gymtrack-ci-cd';
const workflowId = 435677871;
const workflowBranch = 'main';
const workflowSha = 'd2e629b4fa578a1974465fdadff001ec277c551d';
const sharedJobs = new Map([
  ['plan', 'success'],
  ['web-validation', 'success'],
  ['api-unit-validation', 'success'],
  ['database-validation', 'success'],
  ...[1, 2, 3, 4].map(shard => [`member-browser-validation (${shard}/4)`, 'success']),
  ['validation-gate', 'success'],
  ['report-start', 'skipped'],
  ['report-finish', 'skipped'],
]);
const fullJobs = new Map([
  ...sharedJobs,
  ['api-e2e-validation', 'success'],
  ['delivery-validation', 'success'],
  ['candidate-catalog', 'success'],
]);
const pendingStatuses = new Set(['pending', 'queued', 'in_progress']);
const knownStatuses = new Set(['completed', 'pending', 'queued', 'in_progress', 'waiting', 'requested']);
const knownConclusions = new Set([
  'success', 'failure', 'cancelled', 'skipped', 'timed_out',
  'action_required', 'neutral', 'stale', 'startup_failure',
]);

class SharedJobsMismatch extends Error {
  constructor(count, jobs, settling, requiredJobs, profile) {
    const observed = Array.isArray(jobs) ? jobs.map(job => [
      requiredJobs.has(job?.name) ? job.name : 'unexpected',
      knownStatuses.has(job?.status) ? job.status : 'unexpected',
      job?.conclusion === null ? null : knownConclusions.has(job?.conclusion) ? job.conclusion : 'unexpected',
    ]) : [];
    const total = Number.isSafeInteger(count) ? count : 'invalid';
    super('GitHub Actions did not return the exact ' + profile + ' validation job set. ' +
      'Observed total_count=' + total + ', jobs (name, status, conclusion): ' + JSON.stringify(observed));
    this.settling = settling;
  }
}

export function assertSharedJobs(response) {
  assertValidationJobs(response, sharedJobs, 'shared');
}

export function assertFullJobs(response) {
  assertValidationJobs(response, fullJobs, 'full');
}

function assertValidationJobs(response, requiredJobs, profile) {
  const { total_count: count, jobs } = response ?? {};
  const names = Array.isArray(jobs) ? new Set(jobs.map(job => job?.name)) : new Set();
  const missing = [...requiredJobs.keys()].filter(name => !names.has(name));
  if (!Number.isSafeInteger(count) || count < 0 || count > requiredJobs.size ||
      !Array.isArray(jobs) || jobs.length !== count || names.size !== jobs.length ||
      missing.some(name => name !== 'report-finish') ||
      jobs.some(job => {
        const expected = requiredJobs.get(job?.name);
        if (expected === undefined) return true;
        if (job.status === 'completed') return job.conclusion !== expected;
        return !pendingStatuses.has(job.status) || job.conclusion !== null;
      })) {
    throw new SharedJobsMismatch(count, jobs, false, requiredJobs, profile);
  }
  if (missing.length > 0 || jobs.some(job => job.status !== 'completed')) {
    throw new SharedJobsMismatch(count, jobs, true, requiredJobs, profile);
  }
}

export async function waitForSharedJobs(fetchJobs, retryDelayMs = 3_000) {
  for (let retries = 0; ; retries++) {
    const response = await fetchJobs();
    try {
      assertSharedJobs(response);
      return;
    } catch (error) {
      if (!(error instanceof SharedJobsMismatch) || !error.settling || retries === 5) throw error;
      await delay(retryDelayMs);
    }
  }
}

export function assertValidationRun(run, { runId, sourceRef, sha, profile, approvedWorkflowSha }) {
  if (!Number.isSafeInteger(runId) || runId < 1 || !/^refs\/heads\/.+/.test(sourceRef ?? '') ||
      !/^[a-f0-9]{40}$/.test(sha ?? '') || !/^[a-f0-9]{40}$/.test(approvedWorkflowSha ?? '') ||
      !['shared', 'full'].includes(profile)) {
    throw new Error('Missing trusted dispatch binding.');
  }
  const title = 'Gymtrack · ' + sourceRef + ' · ' + sha + ' · ' + profile + ' · browser ×4';
  if (run?.id !== runId || run.workflow_id !== workflowId || run.event !== 'workflow_dispatch' ||
      run.head_branch !== workflowBranch || run.head_sha !== approvedWorkflowSha || run.display_title !== title) {
    throw new Error('GitHub Actions run identity did not match the dispatched source and workflow.');
  }
  if (run.status !== 'completed' || run.conclusion !== 'success' || run.run_attempt !== 1) {
    throw new Error('The dispatched GitHub Actions attempt did not pass.');
  }
}

async function main() {
  const { CIRCLE_SHA1: sha, CIRCLE_BRANCH: branch, GITHUB_ACTIONS_BRIDGE_TOKEN: token } = process.env;
  if (!/^[a-f0-9]{40}$/.test(sha ?? '') || branch !== 'develop' || !token) {
    throw new Error('Shared validation requires a develop revision and its restricted dispatch credential.');
  }

  const sourceRef = 'refs/heads/' + branch;

  async function github(path, body) {
    const response = await fetch('https://api.github.com/repos/' + repository + '/actions/' + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2026-03-10',
      },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error('GitHub Actions API returned HTTP ' + response.status);
    return response.json();
  }

  const dispatch = await github('workflows/' + workflowId + '/dispatches', {
    ref: workflowBranch,
    return_run_details: true,
    inputs: {
      source_ref: sourceRef, source_sha: sha, validation_profile: 'shared',
      browser_shards: '4', report_status: 'false',
    },
  });
  const runId = dispatch.workflow_run_id;
  if (!Number.isSafeInteger(runId) || runId < 1) throw new Error('GitHub did not return a run ID.');
  console.log('GitHub Actions receipt https://github.com/' + repository + '/actions/runs/' + runId);
  const deadline = Date.now() + 15 * 60_000;
  while (Date.now() < deadline) {
    const run = await github('runs/' + runId);
    if (run.status === 'completed') {
      assertValidationRun(run, { runId, sourceRef, sha, profile: 'shared', approvedWorkflowSha: workflowSha });
      await waitForSharedJobs(() => github('runs/' + runId + '/attempts/1/jobs?per_page=100'));
      console.log('GitHub Actions and Blacksmith passed for ' + sha);
      return;
    }
    await delay(5_000);
  }
  throw new Error('Timed out waiting for GitHub Actions validation.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
