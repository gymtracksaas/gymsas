import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const repository = 'EGA-BUILDS/gymtrack-ci-cd';
const workflowId = 435677871;
const workflowBranch = 'main';
const workflowSha = 'b4ff63d21a4ff6b540fd2a2279d0cab0e09cd0fb';
const requiredJobs = new Map([
  ['plan', 'success'],
  ['web-validation', 'success'],
  ['api-unit-validation', 'success'],
  ['database-validation', 'success'],
  ...[1, 2, 3, 4].map(shard => [`member-browser-validation (${shard}/4)`, 'success']),
  ['validation-gate', 'success'],
  ['report-start', 'skipped'],
  ['report-finish', 'skipped'],
]);
const pendingStatuses = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);

class SharedJobsMismatch extends Error {
  constructor(count, jobs, settling) {
    const observed = Array.isArray(jobs) ? jobs.map(job =>
      [job?.name, job?.status, job?.conclusion].map(value =>
        typeof value === 'string' ? value.slice(0, 100) : null)) : [];
    const total = Number.isSafeInteger(count) ? count : 'invalid';
    super('GitHub Actions did not return the exact shared validation job set. ' +
      'Observed total_count=' + total + ', jobs (name, status, conclusion): ' + JSON.stringify(observed));
    this.settling = settling;
  }
}

export function assertSharedJobs(response) {
  const { total_count: count, jobs } = response ?? {};
  if (!Number.isSafeInteger(count) || count < 0 || count > requiredJobs.size ||
      !Array.isArray(jobs) || jobs.length > requiredJobs.size ||
      new Set(jobs.map(job => job?.name)).size !== jobs.length ||
      jobs.some(job => {
        const expected = requiredJobs.get(job?.name);
        if (expected === undefined) return true;
        if (job.status === 'completed') return job.conclusion !== expected;
        return !pendingStatuses.has(job.status) || (job.conclusion !== null && job.conclusion !== expected);
      })) {
    throw new SharedJobsMismatch(count, jobs, false);
  }
  if (count !== requiredJobs.size || jobs.length !== count ||
      jobs.some(job => job.status !== 'completed')) {
    throw new SharedJobsMismatch(count, jobs, true);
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

async function main() {
  const { CIRCLE_SHA1: sha, CIRCLE_BRANCH: branch, GITHUB_ACTIONS_BRIDGE_TOKEN: token } = process.env;
  if (!/^[a-f0-9]{40}$/.test(sha ?? '') || branch !== 'develop' || !token) {
    throw new Error('Shared validation requires a develop revision and its restricted dispatch credential.');
  }

  const sourceRef = 'refs/heads/' + branch;
  const title = 'Gymtrack · ' + sourceRef + ' · ' + sha + ' · shared · browser ×4';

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
      if (run.id !== runId || run.workflow_id !== workflowId || run.event !== 'workflow_dispatch' ||
          run.head_branch !== workflowBranch || run.head_sha !== workflowSha || run.display_title !== title) {
        throw new Error('GitHub Actions run identity did not match the dispatched source and workflow.');
      }
      if (run.conclusion !== 'success' || run.run_attempt !== 1) {
        throw new Error('The dispatched GitHub Actions attempt did not pass.');
      }
      await waitForSharedJobs(() => github('runs/' + runId + '/attempts/1/jobs?per_page=100'));
      console.log('GitHub Actions and Blacksmith passed for ' + sha);
      return;
    }
    await delay(5_000);
  }
  throw new Error('Timed out waiting for GitHub Actions validation.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
