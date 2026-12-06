import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatchValidation, waitForRunReady } from './github-run.mjs';

const sha = 'a'.repeat(40);

function checkout({ branch = 'ci/example', remote = sha, dirty = '', mergeRequests = [] } = {}) {
  const calls = [];
  return {
    calls,
    run(tool, args, input) {
      if (tool === 'glab') return JSON.stringify(mergeRequests);
      if (tool === 'gh') {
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

test('refuses dirty and unpushed candidates before dispatch', () => {
  for (const options of [{ dirty: ' M package.json' }, { remote: 'b'.repeat(40) }]) {
    const { calls, run } = checkout(options);
    assert.throws(() => dispatchValidation(['--no-report'], run), /commit or stash|push the exact/i);
    assert.deepEqual(calls, []);
  }
});

test('dispatches standalone validation with an exact SHA and no status write', () => {
  const { calls, run } = checkout();
  assert.deepEqual(dispatchValidation(['--no-report', '--watch'], run), { runId: 123, watch: true });
  assert.equal(calls[0].args[3], 'repos/EGA-BUILDS/gymtrack-ci-cd/actions/workflows/435677871/dispatches');
  assert.deepEqual(calls[0].body, {
    ref: 'main', return_run_details: true,
    inputs: {
      source_ref: 'refs/heads/ci/example', source_sha: sha,
      validation_profile: 'full', browser_shards: '4', report_status: 'false',
    },
  });
});

test('dispatches protected branches with report_status=false and no merge request IID', () => {
  for (const branch of ['develop', 'main']) {
    const { calls, run } = checkout({ branch });
    assert.throws(() => dispatchValidation(['--mr', '243'], run), /feature merge request/);
    const { inputs } = dispatchValidation(['--dry-run'], run);
    assert.equal(inputs.source_ref, 'refs/heads/' + branch);
    assert.equal(inputs.report_status, 'false');
    assert.equal(inputs.merge_request_iid, undefined);
    assert.deepEqual(calls, []);
  }
});

test('dispatches publication with an explicit feature merge request IID', () => {
  const { calls, run } = checkout();
  dispatchValidation(['--mr', '243'], run);
  assert.equal(calls[0].body.inputs.report_status, 'true');
  assert.equal(calls[0].body.inputs.merge_request_iid, '243');
});

test('detects only an exact ready merge request in the target project', () => {
  const mr = {
    iid: 243, state: 'opened', draft: false, source_branch: 'ci/example',
    target_branch: 'develop', source_project_id: 86933795, target_project_id: 86933795, sha,
  };
  const { calls, run } = checkout({ mergeRequests: [mr] });
  dispatchValidation([], run);
  assert.equal(calls[0].body.inputs.merge_request_iid, '243');
  for (const invalid of [{ draft: true }, { sha: 'b'.repeat(40) }, { source_project_id: 1 }]) {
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
