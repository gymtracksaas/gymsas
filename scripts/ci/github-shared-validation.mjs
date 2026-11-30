import { setTimeout as delay } from 'node:timers/promises';

const { CIRCLE_SHA1: sha, CIRCLE_BRANCH: branch, GITHUB_ACTIONS_BRIDGE_TOKEN: token } = process.env;
if (!/^[a-f0-9]{40}$/.test(sha ?? '') || branch !== 'ci/shared-validation-pilot' || !token) {
  throw new Error('The isolated pilot requires its GitLab source revision and restricted dispatch credential.');
}

const repository = 'EGA-BUILDS/gymtrack-ci-cd';
const workflowId = 435677871;
const workflowBranch = 'ci/four-shard-pilot';
const workflowSha = 'f8596faf72a1b16b5a7f5706476f76e6bb501655';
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
    if (run.conclusion !== 'success') throw new Error('GitHub Actions validation did not pass.');
    console.log('GitHub Actions and Blacksmith passed for ' + sha);
    process.exit(0);
  }
  await delay(10_000);
}
throw new Error('Timed out waiting for GitHub Actions validation.');
