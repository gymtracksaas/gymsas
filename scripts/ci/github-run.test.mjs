import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatchValidation, waitForRunReady } from './github-run.mjs';

const sha = 'a'.repeat(40);

function checkout({
  branch = 'ci/example', remote = sha, dirty = '', mergeRequests = [], mergeRequest,
  recentRuns = [], runsInventory, publishRuns = [], artifactsByRun = {},
} = {}) {
  const calls = [];
  const reads = [];
  const glabReads = [];
  return {
    calls,
    reads,
    glabReads,
    run(tool, args, input) {
      if (tool === 'glab') {
        glabReads.push(args[1]);
        return JSON.stringify(/\/merge_requests\/\d+$/.test(args[1] ?? '') ? mergeRequest : mergeRequests);
      }
      if (tool === 'gh') {
        if (args[0] === 'api' && args[1]?.includes('/workflows/435677871/runs?per_page=100')) {
          reads.push(args[1]);
          return runsInventory ?? JSON.stringify({ workflow_runs: recentRuns });
        }
        if (args[0] === 'api' && args[1]?.includes('/workflows/457103849/runs?per_page=100')) {
          reads.push(args[1]);
          return JSON.stringify({ workflow_runs: publishRuns });
        }
        if (args[0] === 'api' && /\/actions\/runs\/(\d+)\/artifacts\?per_page=100$/.test(args[1] ?? '')) {
          reads.push(args[1]);
          const runId = args[1].match(/\/actions\/runs\/(\d+)\/artifacts/)?.[1];
          return JSON.stringify({ artifacts: artifactsByRun[runId] ?? [] });
        }
        calls.push({ args, body: JSON.parse(input) });
        return JSON.stringify({ workflow_run_id: 123 });
      }
      return {
        status: dirty,
        'symbolic-ref': branch,
        'rev-parse': sha,
        'ls-remote': remote + '\trefs/heads/' + branch,
      }[args[0]];
    },
  };
}

const title = (sourceRef = 'refs/heads/ci/example', sourceSha = sha, profile = 'full') =>
  'Gymtrack · ' + sourceRef + ' · ' + sourceSha + ' · ' + profile + ' · browser ×4';

const readyMergeRequest = (overrides = {}) => ({
  iid: 243, state: 'opened', draft: false, source_branch: 'ci/example',
  target_branch: 'develop', source_project_id: 86933795, target_project_id: 86933795, sha,
  ...overrides,
});

test('refuses dirty and unpushed candidates before dispatch', () => {
  for (const options of [{ dirty: ' M package.json' }, { remote: 'b'.repeat(40) }]) {
    const { calls, run } = checkout(options);
    assert.throws(() => dispatchValidation(['--no-report'], run), /commit or stash|push the exact/i);
    assert.deepEqual(calls, []);
  }
});

test('dispatches standalone validation with an exact SHA, default Avrea provider, and no status write', () => {
  const { calls, run } = checkout();
  assert.deepEqual(dispatchValidation(['--no-report', '--watch'], run), { runId: 123, watch: true });
  assert.equal(calls[0].args[3], 'repos/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/435677871/dispatches');
  assert.deepEqual(calls[0].body, {
    ref: 'main', return_run_details: true,
    inputs: {
      source_ref: 'refs/heads/ci/example', source_sha: sha,
      validation_profile: 'full', run_browser: 'false', browser_shards: '4', runner_provider: 'avrea', report_status: 'false',
    },
  });
});

test('supports explicit provider, browser, and shard allowlists and rejects unknown values', () => {
  const inline = checkout();
  dispatchValidation(['--no-report', '--provider=blacksmith', '--with-browser', '--shards=2'], inline.run);
  assert.equal(inline.calls[0].body.inputs.runner_provider, 'blacksmith');
  assert.equal(inline.calls[0].body.inputs.run_browser, 'true');
  assert.equal(inline.calls[0].body.inputs.browser_shards, '2');

  for (const [argv, pattern] of [
    [['--dry-run', '--provider', 'ubicloud'], /--provider must be/],
    [['--dry-run', '--provider', ''], /--provider must be/],
    [['--dry-run', '--provider', 'Avrea'], /--provider must be/],
    [['--dry-run', '--shards', '8'], /--shards must be/],
    [['--dry-run', '--shards', ''], /--shards must be/],
    [['--dry-run', '--shards', '3'], /--shards must be/],
  ]) {
    const { calls, reads, run } = checkout();
    assert.throws(() => dispatchValidation(argv, run), pattern, argv.join(' '));
    assert.deepEqual(calls, []);
    assert.deepEqual(reads, []);
  }
});

test('blocks dispatch while any run for this exact SHA is active on the full profile', () => {
  for (const status of ['queued', 'in_progress', 'waiting', 'pending', 'requested']) {
    const { calls, reads, run } = checkout({ recentRuns: [{ id: 999, status, display_title: title() }] });
    assert.throws(() => dispatchValidation(['--no-report'], run), /already active.*runs\/999/, status);
    assert.deepEqual(calls, [], status);
    assert.deepEqual(reads, ['repos/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/435677871/runs?per_page=100']);
  }
  const { calls, run } = checkout({ recentRuns: [{ id: 999, display_title: title() }] });
  assert.throws(() => dispatchValidation(['--no-report'], run), /already active.*runs\/999/);
  assert.deepEqual(calls, []);
});

test('ignores completed runs and runs for another SHA, ref, or profile', () => {
  const unrelated = [
    { id: 1, status: 'completed', conclusion: 'success', display_title: title() },
    { id: 2, status: 'completed', conclusion: 'failure', display_title: title() },
    { id: 3, status: 'in_progress', display_title: title('refs/heads/ci/example', 'b'.repeat(40)) },
    { id: 4, status: 'in_progress', display_title: title('refs/heads/other') },
    { id: 5, status: 'in_progress', display_title: title('refs/heads/ci/example', sha, 'shared') },
    { id: 6, status: 'in_progress', display_title: 'Gymtrack · refs/heads/ci/example' },
    null,
    { id: 7, status: 'in_progress' },
    { id: 8, status: 'in_progress', display_title: 42 },
  ];
  const { calls, run } = checkout({ recentRuns: unrelated });
  assert.deepEqual(dispatchValidation(['--no-report'], run), { runId: 123, watch: false });
  assert.equal(calls.length, 1);
});

test('refuses to dispatch on an unreadable or unexpected run inventory', () => {
  for (const runsInventory of ['not json', 'null', '"workflow_runs"', '{}', '[]', '{"workflow_runs":{}}']) {
    const { calls, run } = checkout({ runsInventory });
    assert.throws(() => dispatchValidation(['--no-report'], run), /run inventory|refusing to dispatch/, runsInventory);
    assert.deepEqual(calls, [], runsInventory);
  }
  const { calls, run } = checkout({ recentRuns: [{ status: 'in_progress', display_title: title() }] });
  assert.throws(() => dispatchValidation(['--no-report'], run), /without a usable ID/);
  assert.deepEqual(calls, []);
});

test('a dry run never reads the run inventory', () => {
  const { calls, reads, run } = checkout();
  assert.deepEqual(dispatchValidation(['--dry-run', '--no-report'], run).inputs.validation_profile, 'full');
  assert.deepEqual(calls, []);
  assert.deepEqual(reads, []);
});

test('rejects malformed --mr values before reading GitLab or the run inventory', () => {
  for (const argv of [['--mr', ''], ['--mr', '0'], ['--mr', '007'], ['--mr', '243abc'], ['--mr', ' 243']]) {
    const { calls, glabReads, reads, run } = checkout();
    assert.throws(() => dispatchValidation(argv, run), /positive feature merge request IID/, argv.join(' '));
    assert.deepEqual(calls, [], argv.join(' '));
    assert.deepEqual(reads, [], argv.join(' '));
    assert.deepEqual(glabReads, [], argv.join(' '));
  }
});

test('dispatches protected branches with report_status=false and no merge request IID', () => {
  for (const branch of ['develop', 'main']) {
    const { calls, run } = checkout({ branch });
    assert.throws(() => dispatchValidation(['--mr', '243'], run), /feature merge request/);
    const { inputs } = dispatchValidation(['--dry-run'], run);
    assert.equal(inputs.source_ref, 'refs/heads/' + branch);
    assert.equal(inputs.run_browser, 'true');
    assert.equal(inputs.report_status, 'false');
    assert.equal(inputs.merge_request_iid, undefined);
    assert.equal(dispatchValidation(['--dry-run', '--shards=2'], run).inputs.browser_shards, '2');
    assert.deepEqual(calls, []);
  }
});

test('dispatches publication with an explicit feature merge request IID after verifying it', () => {
  const { calls, glabReads, run } = checkout({ mergeRequest: readyMergeRequest() });
  dispatchValidation(['--mr', '243'], run);
  assert.deepEqual(glabReads, ['projects/86933795/merge_requests/243']);
  assert.equal(calls[0].body.inputs.report_status, 'true');
  assert.equal(calls[0].body.inputs.merge_request_iid, '243');
});

test('explicit --mr fails closed unless the targeted merge request is opened, ready, and matches this branch and SHA', () => {
  for (const invalid of [
    { iid: 999 }, { state: 'closed' }, { state: 'merged' }, { draft: true }, { draft: 'false' },
    { sha: 'b'.repeat(40) }, { target_branch: 'main' }, { source_branch: 'ci/other' },
    { source_project_id: 1 }, { target_project_id: 1 }, { state: undefined },
  ]) {
    const { calls, glabReads, run } = checkout({ mergeRequest: readyMergeRequest(invalid) });
    assert.throws(() => dispatchValidation(['--mr', '243'], run), /ready GitLab merge request/, JSON.stringify(invalid));
    assert.deepEqual(calls, [], JSON.stringify(invalid));
    assert.deepEqual(glabReads, ['projects/86933795/merge_requests/243'], JSON.stringify(invalid));
  }
  const unreadable = checkout({ mergeRequest: undefined });
  assert.throws(() => dispatchValidation(['--mr', '243'], unreadable.run), /Could not read the GitLab merge request/);
  assert.deepEqual(unreadable.calls, []);
  for (const mergeRequest of [null, 'not json']) {
    const { calls, run } = checkout({ mergeRequest });
    assert.throws(() => dispatchValidation(['--mr', '243'], run), /ready GitLab merge request/);
    assert.deepEqual(calls, []);
  }
});

test('dry-run verifies an explicit --mr without dispatching or reading the run inventory', () => {
  const ready = checkout({ mergeRequest: readyMergeRequest() });
  assert.equal(dispatchValidation(['--mr', '243', '--dry-run'], ready.run).inputs.merge_request_iid, '243');
  assert.deepEqual(ready.calls, []);
  assert.deepEqual(ready.reads, []);
  assert.deepEqual(ready.glabReads, ['projects/86933795/merge_requests/243']);

  const draft = checkout({ mergeRequest: readyMergeRequest({ draft: true }) });
  assert.throws(() => dispatchValidation(['--mr', '243', '--dry-run'], draft.run), /ready GitLab merge request/);
  assert.deepEqual(draft.calls, []);
  assert.deepEqual(draft.reads, []);
});

test('detects only an exact ready merge request in the target project', () => {
  const mr = readyMergeRequest();
  const { calls, run } = checkout({ mergeRequests: [mr] });
  dispatchValidation([], run);
  assert.equal(calls[0].body.inputs.merge_request_iid, '243');
  for (const invalid of [
    { draft: true }, { state: 'closed' }, { sha: 'b'.repeat(40) },
    { target_branch: 'main' }, { source_branch: 'ci/other' }, { source_project_id: 1 }, { target_project_id: 1 },
  ]) {
    const { calls, run } = checkout({ mergeRequests: [{ ...mr, ...invalid }] });
    assert.throws(() => dispatchValidation([], run), /one ready GitLab merge request/);
    assert.deepEqual(calls, []);
  }
});

test('waitForRunReady retries initial GitHub 404 responses and fails fast on non-404 errors', async () => {
  let attempts = 0;
  await waitForRunReady(123, () => {
    attempts++;
    if (attempts < 3) throw new Error('HTTP 404: Not Found');
    return '{}';
  }, { maxAttempts: 5, retryDelayMs: 0, sleep: async () => {} });
  assert.equal(attempts, 3);

  let exhausted = 0;
  await assert.rejects(waitForRunReady(123, () => {
    exhausted++;
    throw new Error('HTTP 404: Not Found');
  }, { maxAttempts: 3, retryDelayMs: 0, sleep: async () => {} }), /404/);
  assert.equal(exhausted, 3);

  let authErrors = 0;
  await assert.rejects(waitForRunReady(123, () => {
    authErrors++;
    throw new Error('HTTP 403: Forbidden');
  }, { maxAttempts: 5, retryDelayMs: 0, sleep: async () => {} }), /403/);
  assert.equal(authErrors, 1);
});

test('reuses an existing passing exact-SHA full run with a live plan-policy-1 artifact to publish GitLab status', () => {
  const passingRun = {
    id: 777,
    status: 'completed',
    conclusion: 'success',
    event: 'workflow_dispatch',
    head_branch: 'main',
    run_attempt: 1,
    display_title: title(),
  };
  const liveArtifact = { name: 'plan-policy-1', expired: false, workflow_run: { id: 777 } };
  const { calls, run } = checkout({
    mergeRequest: readyMergeRequest(),
    recentRuns: [passingRun],
    artifactsByRun: { 777: [liveArtifact] },
  });
  assert.deepEqual(dispatchValidation(['--mr', '243', '--watch'], run), {
    runId: 123, watch: true, publishedFromRunId: 777,
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].args[3], 'repos/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/457103849/dispatches');
  assert.deepEqual(calls[0].body, {
    ref: 'main',
    return_run_details: true,
    inputs: { run_id: '777', merge_request_iid: '243' },
  });
});

test('falls back to full validation when an existing passing run lacks a live plan artifact or --force-rerun is passed', () => {
  const passingRun = {
    id: 777,
    status: 'completed',
    conclusion: 'success',
    event: 'workflow_dispatch',
    head_branch: 'main',
    run_attempt: 1,
    display_title: title(),
  };
  const expired = checkout({
    mergeRequest: readyMergeRequest(),
    recentRuns: [passingRun],
    artifactsByRun: { 777: [{ name: 'plan-policy-1', expired: true, workflow_run: { id: 777 } }] },
  });
  assert.deepEqual(dispatchValidation(['--mr', '243'], expired.run), { runId: 123, watch: false });
  assert.equal(expired.calls[0].args[3], 'repos/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/435677871/dispatches');

  const forced = checkout({
    mergeRequest: readyMergeRequest(),
    recentRuns: [passingRun],
    artifactsByRun: { 777: [{ name: 'plan-policy-1', expired: false, workflow_run: { id: 777 } }] },
  });
  assert.deepEqual(dispatchValidation(['--mr', '243', '--force-rerun'], forced.run), { runId: 123, watch: false });
  assert.equal(forced.calls[0].args[3], 'repos/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/435677871/dispatches');
});

test('supports explicit --publish-run with dry-run, active-publish deduplication, and fail-closed flag checks', () => {
  const dry = checkout({ mergeRequest: readyMergeRequest() });
  assert.deepEqual(dispatchValidation(['--mr', '243', '--publish-run', '777', '--dry-run'], dry.run), {
    inputs: { run_id: '777', merge_request_iid: '243' },
    mergeRequestIid: '243',
    workflow: 'publish-verified-status',
  });
  assert.deepEqual(dry.calls, []);
  assert.deepEqual(dry.reads, []);

  const active = checkout({
    mergeRequest: readyMergeRequest(),
    publishRuns: [{ id: 888, status: 'in_progress', display_title: 'Publish status · run 777 · MR !243' }],
  });
  assert.throws(() => dispatchValidation(['--mr', '243', '--publish-run', '777'], active.run), /already active.*runs\/888/);
  assert.deepEqual(active.calls, []);

  for (const [argv, pattern, branch] of [
    [['--publish-run', '0'], /positive GitHub Actions run ID/],
    [['--publish-run', 'abc'], /positive GitHub Actions run ID/],
    [['--publish-run', '777', '--no-report'], /cannot be combined/],
    [['--publish-run', '777', '--force-rerun'], /cannot be combined/],
    [['--publish-run', '777', '--with-browser'], /cannot be combined/],
    [['--publish-run', '777'], /feature merge request/, 'develop'],
    [['--no-report', '--shards=2'], /--shards requires --with-browser/],
  ]) {
    const { calls, run } = checkout({ branch });
    assert.throws(() => dispatchValidation(argv, run), pattern, argv.join(' '));
    assert.deepEqual(calls, []);
  }
});

test('--with-browser dispatches a fresh run instead of reusing a prior passing run', () => {
  const priorPassingRun = {
    id: 778,
    status: 'completed',
    conclusion: 'success',
    event: 'workflow_dispatch',
    head_branch: 'main',
    run_attempt: 1,
    display_title: title(),
  };
  const { calls, run } = checkout({
    mergeRequest: readyMergeRequest(),
    recentRuns: [priorPassingRun],
    artifactsByRun: { 778: [{ name: 'plan-policy-1', expired: false, workflow_run: { id: 778 } }] },
  });
  assert.deepEqual(dispatchValidation(['--mr', '243', '--with-browser'], run), { runId: 123, watch: false });
  assert.equal(calls[0].args[3], 'repos/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/435677871/dispatches');
  assert.equal(calls[0].body.inputs.run_browser, 'true');
});
