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

export function assertSharedJobs({ total_count: count, jobs }) {
  if (count !== requiredJobs.size || jobs?.length !== count ||
      new Set(jobs.map(job => job.name)).size !== count ||
      jobs.some(job => job.status !== 'completed' || requiredJobs.get(job.name) !== job.conclusion)) {
    throw new Error('GitHub Actions did not return the exact shared validation job set.');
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
      assertSharedJobs(await github('runs/' + runId + '/attempts/1/jobs?per_page=100'));
      console.log('GitHub Actions and Blacksmith passed for ' + sha);
      return;
    }
    await delay(5_000);
  }
  throw new Error('Timed out waiting for GitHub Actions validation.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
