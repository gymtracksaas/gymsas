import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const repository = 'EGA-BUILDS/gymtrack-ci-cd';
const workflowId = 435677871;
const publishWorkflowId = 457103849;
const endpoint = 'repos/' + repository + '/actions/workflows/' + workflowId + '/dispatches';
const runsEndpoint = 'repos/' + repository + '/actions/workflows/' + workflowId + '/runs?per_page=100';
const publishEndpoint = 'repos/' + repository + '/actions/workflows/' + publishWorkflowId + '/dispatches';
const publishRunsEndpoint = 'repos/' + repository + '/actions/workflows/' + publishWorkflowId + '/runs?per_page=100';
const allowedProviders = new Set(['avrea', 'blacksmith']);
const allowedShards = new Set(['2', '4']);
const terminalStatuses = new Set(['completed']);
const shardTitleSuffix = /^[24]$/;
const positiveInteger = /^[1-9]\d*$/;
const projectId = 86933795;

function isReadyMergeRequest(mergeRequest, branch, sourceSha) {
  return mergeRequest !== null && typeof mergeRequest === 'object' && !Array.isArray(mergeRequest) &&
    mergeRequest.state === 'opened' && mergeRequest.draft === false &&
    mergeRequest.target_branch === 'develop' && mergeRequest.source_branch === branch &&
    mergeRequest.sha === sourceSha &&
    mergeRequest.source_project_id === projectId && mergeRequest.target_project_id === projectId;
}

function run(command, args, input) {
  return execFileSync(command, args, {
    encoding: 'utf8', input, maxBuffer: 16 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

function readRunInventory(command, url) {
  const inventory = command('gh', ['api', url]);
  let parsed;
  try {
    parsed = JSON.parse(inventory);
  } catch {
    throw new Error('GitHub Actions returned an unreadable run inventory; refusing to dispatch.');
  }
  if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.workflow_runs)) {
    throw new Error('GitHub Actions returned an unexpected run inventory; refusing to dispatch.');
  }
  return parsed.workflow_runs;
}

function hasLivePlanArtifact(command, runId) {
  try {
    const receipt = JSON.parse(command('gh', ['api', 'repos/' + repository + '/actions/runs/' + String(runId) + '/artifacts?per_page=100']));
    if (!receipt || !Array.isArray(receipt.artifacts)) return false;
    return receipt.artifacts.filter(item =>
      item && item.name === 'plan-policy-1' && item.expired === false &&
      String(item.workflow_run?.id) === String(runId)).length === 1;
  } catch {
    return false;
  }
}

function findReusablePassingRun(command, runs, titlePrefix) {
  for (const item of runs) {
    if (item === null || typeof item !== 'object' || typeof item.display_title !== 'string') continue;
    if (!item.display_title.startsWith(titlePrefix) || !shardTitleSuffix.test(item.display_title.slice(titlePrefix.length))) continue;
    if (item.status !== 'completed' || item.conclusion !== 'success') continue;
    if (item.event !== 'workflow_dispatch' || item.head_branch !== 'main' || item.run_attempt !== 1) continue;
    if (!Number.isSafeInteger(item.id) || item.id < 1) continue;
    if (hasLivePlanArtifact(command, item.id)) return item.id;
  }
  return null;
}

function dispatchPublishVerifiedStatus(command, runId, mergeRequestIid, watch) {
  const title = 'Publish status · run ' + String(runId) + ' · MR !' + String(mergeRequestIid);
  const runs = readRunInventory(command, publishRunsEndpoint);
  const active = runs.find(item =>
    item !== null && typeof item === 'object' && item.display_title === title &&
    !terminalStatuses.has(item.status));
  if (active && !Number.isSafeInteger(active.id)) {
    throw new Error('GitHub Actions reported an active status publish run without a usable ID; refusing to dispatch.');
  }
  if (active) {
    throw new Error('Status publication is already active for this exact run: https://github.com/' +
      repository + '/actions/runs/' + active.id);
  }
  const response = JSON.parse(command('gh', [
    'api', '--method', 'POST', publishEndpoint, '--input', '-',
    '-H', 'X-GitHub-Api-Version: 2026-03-10',
  ], JSON.stringify({
    ref: 'main',
    return_run_details: true,
    inputs: { run_id: String(runId), merge_request_iid: String(mergeRequestIid) },
  })));
  if (!Number.isSafeInteger(response.workflow_run_id) || response.workflow_run_id < 1) {
    throw new Error('GitHub did not return the dispatched run ID.');
  }
  return { runId: response.workflow_run_id, watch, publishedFromRunId: Number(runId) };
}

export function dispatchValidation(argv, command = run) {
  const { values } = parseArgs({
    args: argv,
    options: {
      mr: { type: 'string' },
      provider: { type: 'string' },
      shards: { type: 'string' },
      'with-browser': { type: 'boolean' },
      'publish-run': { type: 'string' },
      'force-rerun': { type: 'boolean' },
      'no-report': { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'allow-dirty': { type: 'boolean' },
      watch: { type: 'boolean' },
    },
  });
  const provider = values.provider ?? 'avrea';
  const shards = values.shards ?? '4';
  if (!allowedProviders.has(provider)) {
    throw new Error('--provider must be "avrea" or "blacksmith".');
  }
  if (!allowedShards.has(shards)) {
    throw new Error('--shards must be "2" or "4".');
  }
  if (values['publish-run'] !== undefined && !positiveInteger.test(values['publish-run'])) {
    throw new Error('--publish-run requires a positive GitHub Actions run ID.');
  }
  if (values['publish-run'] && (values['no-report'] || values['force-rerun'] || values['with-browser'])) {
    throw new Error('--publish-run cannot be combined with --no-report, --force-rerun, or --with-browser.');
  }
  if (values['allow-dirty'] && !values['dry-run']) throw new Error('--allow-dirty requires --dry-run.');
  if (values.watch && values['dry-run']) throw new Error('--watch requires a dispatch.');
  const get = (tool, ...args) => command(tool, args);
  if (!values['allow-dirty'] && get('git', 'status', '--porcelain')) {
    throw new Error('Commit or stash local changes before dispatching validation.');
  }
  const branch = get('git', 'symbolic-ref', '--quiet', '--short', 'HEAD');
  const sourceRef = 'refs/heads/' + branch;
  const sourceSha = get('git', 'rev-parse', 'HEAD');
  const remote = get('git', 'ls-remote', '--exit-code', 'origin', sourceRef);
  if (!/^[a-f0-9]{40}$/.test(sourceSha) || remote !== sourceSha + '\t' + sourceRef) {
    throw new Error('Push the exact branch HEAD before dispatching validation.');
  }
  const protectedBranch = branch === 'develop' || branch === 'main';
  const runBrowser = protectedBranch || values['with-browser'] === true;
  if (values.shards !== undefined && !runBrowser) {
    throw new Error('--shards requires --with-browser on feature branches.');
  }
  if (values.mr !== undefined && (protectedBranch || !positiveInteger.test(values.mr))) {
    throw new Error('--mr requires a positive feature merge request IID.');
  }
  if (values['publish-run'] && protectedBranch) {
    throw new Error('--publish-run requires a feature merge request.');
  }
  const reportStatus = !values['no-report'] && !protectedBranch;
  let mergeRequestIid = values.mr;
  if (reportStatus && !protectedBranch) {
    if (mergeRequestIid) {
      let mergeRequest;
      try {
        mergeRequest = JSON.parse(get('glab', 'api', 'projects/' + projectId + '/merge_requests/' + mergeRequestIid));
      } catch {
        throw new Error('Could not read the GitLab merge request.');
      }
      if (!isReadyMergeRequest(mergeRequest, branch, sourceSha) || String(mergeRequest.iid) !== mergeRequestIid) {
        throw new Error('Status publication requires a ready GitLab merge request for this exact SHA.');
      }
    } else {
      const mergeRequestsEndpoint = 'projects/' + projectId + '/merge_requests?state=opened&target_branch=develop&source_branch='
        + encodeURIComponent(branch);
      let mergeRequests;
      try {
        mergeRequests = JSON.parse(get('glab', 'api', mergeRequestsEndpoint));
      } catch {
        throw new Error('Could not find the GitLab merge request. Pass --mr <iid> or use --no-report.');
      }
      if (!Array.isArray(mergeRequests)) {
        throw new Error('Could not find the GitLab merge request. Pass --mr <iid> or use --no-report.');
      }
      const exact = mergeRequests.filter((mr) => isReadyMergeRequest(mr, branch, sourceSha));
      if (exact.length !== 1 || !Number.isSafeInteger(exact[0].iid) || exact[0].iid < 1) {
        throw new Error('Status publication requires one ready GitLab merge request for this exact SHA.');
      }
      mergeRequestIid = String(exact[0].iid);
    }
  }
  if (values['publish-run']) {
    const publishInputs = { run_id: values['publish-run'], merge_request_iid: mergeRequestIid };
    if (values['dry-run']) return { inputs: publishInputs, mergeRequestIid, workflow: 'publish-verified-status' };
    return dispatchPublishVerifiedStatus(command, values['publish-run'], mergeRequestIid, values.watch === true);
  }
  const inputs = {
    source_ref: sourceRef,
    source_sha: sourceSha,
    validation_profile: 'full',
    run_browser: String(runBrowser),
    browser_shards: shards,
    runner_provider: provider,
    report_status: String(reportStatus),
    ...(mergeRequestIid ? { merge_request_iid: mergeRequestIid } : {}),
  };
  if (values['dry-run']) return { inputs, mergeRequestIid: mergeRequestIid ?? null };
  const titlePrefix = 'Gymtrack · ' + sourceRef + ' · ' + sourceSha + ' · full · browser ×';
  const workflowRuns = readRunInventory(command, runsEndpoint);
  const active = workflowRuns.find(item =>
    item !== null && typeof item === 'object' && typeof item.display_title === 'string' &&
    item.display_title.startsWith(titlePrefix) &&
    shardTitleSuffix.test(item.display_title.slice(titlePrefix.length)) &&
    !terminalStatuses.has(item.status));
  if (active && !Number.isSafeInteger(active.id)) {
    throw new Error('GitHub Actions reported an active run without a usable ID; refusing to dispatch.');
  }
  if (active) {
    throw new Error('Validation is already active for this exact SHA: https://github.com/' +
      repository + '/actions/runs/' + active.id);
  }
  if (reportStatus && !protectedBranch && !values['force-rerun'] && !runBrowser) {
    const reusableRunId = findReusablePassingRun(command, workflowRuns, titlePrefix);
    if (reusableRunId !== null) {
      return dispatchPublishVerifiedStatus(command, reusableRunId, mergeRequestIid, values.watch === true);
    }
  }
  const response = JSON.parse(command('gh', [
    'api', '--method', 'POST', endpoint, '--input', '-',
    '-H', 'X-GitHub-Api-Version: 2026-03-10',
  ], JSON.stringify({ ref: 'main', return_run_details: true, inputs })));
  if (!Number.isSafeInteger(response.workflow_run_id) || response.workflow_run_id < 1) {
    throw new Error('GitHub did not return the dispatched run ID.');
  }
  return { runId: response.workflow_run_id, watch: values.watch === true };
}

export async function waitForRunReady(runId, command = run, {
  maxAttempts = 10,
  retryDelayMs = 2_000,
  sleep = delay,
} = {}) {
  const runEndpoint = 'repos/' + repository + '/actions/runs/' + String(runId);
  for (let attempt = 1; ; attempt++) {
    try {
      command('gh', ['api', runEndpoint]);
      return;
    } catch (error) {
      const detail = `${error?.message ?? ''}\n${error?.stderr ?? ''}`;
      if (!/\b404\b|not found/i.test(detail) || attempt >= maxAttempts) throw error;
      await sleep(retryDelayMs);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const argv = process.argv.slice(2);
    const { inputs, mergeRequestIid, workflow, runId, watch, publishedFromRunId } = dispatchValidation(argv);
    if (inputs) console.log(JSON.stringify({ inputs, mergeRequestIid, ...(workflow ? { workflow } : {}) }, null, 2));
    if (publishedFromRunId) {
      console.error('Reusing passing exact-SHA validation run ' + publishedFromRunId + ' to publish GitLab status without re-running CI.');
    } else if (argv.includes('--no-report') && runId) {
      console.error('Note: --no-report skips GitLab status publication. Once the MR is Ready, run `pnpm ci:run --mr <iid> --watch` to publish the verified status without re-running CI.');
    }
    if (runId) console.log('https://github.com/' + repository + '/actions/runs/' + runId);
    if (watch) {
      await waitForRunReady(runId);
      execFileSync('gh', ['run', 'watch', String(runId), '-R', repository, '--exit-status'], { stdio: 'inherit' });
    }
  } catch (error) {
    console.error(error.message.split('\n')[0]);
    process.exitCode = 1;
  }
}
