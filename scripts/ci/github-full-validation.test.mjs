import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { directFullValidationStatus, publishFullValidationStatus } from './github-full-validation.mjs';
import { waitForFullJobs } from './github-shared-validation.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const binding = {
  sha: 'a'.repeat(40),
  sourceRef: 'refs/heads/perf/example',
  approvedWorkflowSha: 'b'.repeat(40),
  runId: 123,
  pipelineId: 456,
  mergeRequestIid: 242,
};

function receipt(ids) {
  return {
    sourceSha: binding.sha,
    result: 'passed',
    cleanup: 'passed',
    ids,
    counts: { selected: ids.length, passed: ids.length, failed: 0, skipped: 0 },
  };
}

function scenario() {
  const jobs = [
    'plan', 'web-validation', 'api-unit-validation', 'api-e2e-validation', 'delivery-validation',
    'database-validation', 'candidate-catalog', 'validation-gate',
    ...[1, 2, 3, 4].map(shard => 'member-browser-validation (' + shard + '/4)'),
    'report-start', 'report-finish',
  ].map(name => ({
    name, status: 'completed', conclusion: name.startsWith('report-') ? 'skipped' : 'success',
    run_id: binding.runId, run_attempt: 1, head_sha: binding.approvedWorkflowSha,
  }));
  const shards = [1, 2, 3, 4].map(shard => ({ ...receipt(['a-' + shard]), shard }));
  const projects = [
    ['api', 'authorization.spec.ts', 31],
    ['chromium-desktop', 'authentication.spec.ts', 16],
    ['chromium-mobile', 'authentication.spec.ts', 16],
  ].map(([project, file, count], group) => ({
    project, file, ids: Array.from({ length: count }, (_, index) => 'b' + group + '-' + index.toString(16)),
  }));
  const provenance = {
    sourceSha: binding.sha,
    sourceRef: binding.sourceRef,
    workflowSha: binding.approvedWorkflowSha,
    repository: 'EGA-BUILDS/gymtrack-ci-cd',
    runId: binding.runId,
    attempt: 1,
    gitlabProjectId: 86933795,
    pipelineId: binding.pipelineId,
    mergeRequestIid: binding.mergeRequestIid,
    targetBranch: 'develop',
  };
  const inventory = {
    browser: shards.flatMap(shard => shard.ids),
    smoke: Object.fromEntries(projects.map(project => [project.project, [...project.ids]])),
  };
  return {
    input: {
      binding: { ...binding },
      run: {
        id: binding.runId, workflow_id: 435677871, event: 'workflow_dispatch',
        head_branch: 'main', head_sha: binding.approvedWorkflowSha,
        display_title: 'Gymtrack · ' + binding.sourceRef + ' · ' + binding.sha + ' · full · browser ×4',
        status: 'completed', conclusion: 'success', run_attempt: 1,
      },
      jobs: { total_count: jobs.length, jobs },
      observerKey: publicKey,
      inventory,
    },
    record: { provenance, shards, smoke: { ...receipt(projects.flatMap(project => project.ids)), projects } },
    mergeRequest: {
      iid: 242, state: 'opened', draft: false, target_branch: 'develop', source_branch: 'perf/example',
      source_project_id: 86933795, target_project_id: 86933795,
      sha: binding.sha, head_pipeline: { id: 456 },
    },
    pipeline: {
      id: 456, project_id: 86933795, sha: binding.sha,
      source: 'merge_request_event', ref: 'refs/merge-requests/242/head',
    },
  };
}

function publish({ input, record, mergeRequest, pipeline }, writes, signingKey = privateKey) {
  const evidence = Buffer.isBuffer(record) ? record : Buffer.from(JSON.stringify(record));
  return publishFullValidationStatus({
    ...input, evidence, signature: sign(null, evidence, signingKey),
    async gitlab(path, status) {
      if (status) return writes.push({ path, status });
      if (path.endsWith('/pipelines/456')) return pipeline;
      if (path.endsWith('/merge_requests/242')) return mergeRequest;
      throw new Error('Unexpected GitLab API request.');
    },
  });
}

test('publishes to the current exact canonical pipeline after trusted full validation', async () => {
  const writes = [];
  await publish(scenario(), writes);
  assert.deepEqual(writes, [{
    path: 'projects/86933795/statuses/' + binding.sha,
    status: {
      state: 'success', name: 'Blacksmith / Gymtrack validation', pipeline_id: 456,
      ref: 'refs/merge-requests/242/head',
      target_url: 'https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/runs/123',
    },
  }]);
});

test('missing jobs, failed jobs and stale dispatches never publish', async () => {
  for (const invalidate of [
    ({ input }) => input.jobs.jobs.splice(0, 1),
    ({ input }) => { input.jobs.jobs[2].conclusion = 'failure'; },
    ({ input }) => { input.jobs.jobs[8].conclusion = 'skipped'; },
    ({ input }) => { input.run.run_attempt = 2; },
    ({ input }) => { input.jobs.jobs[0].run_id++; },
    ({ input }) => { input.run.id++; },
    ({ input }) => { input.run.head_sha = 'c'.repeat(40); },
    ({ input }) => { input.run.display_title = input.run.display_title.replace(binding.sha, 'd'.repeat(40)); },
    ({ mergeRequest }) => { mergeRequest.draft = true; },
    ({ mergeRequest }) => { mergeRequest.sha = 'e'.repeat(40); },
    ({ mergeRequest }) => { mergeRequest.head_pipeline.id = 999; },
    ({ mergeRequest }) => { mergeRequest.target_branch = 'main'; },
    ({ pipeline }) => { pipeline.source = 'external'; },
  ]) {
    const state = scenario();
    invalidate(state);
    const writes = [];
    await assert.rejects(publish(state, writes), /exact full validation job set|dispatched|canonical MR pipeline/);
    assert.deepEqual(writes, []);
  }
});

test('signed stale, incomplete and failed receipts never publish', async () => {
  for (const invalidate of [
    ({ provenance }) => { provenance.pipelineId = 999; },
    ({ provenance }) => { provenance.attempt = 2; },
    ({ shards }) => shards.pop(),
    ({ shards }) => { shards[1].shard = 1; },
    ({ shards }) => { shards[0].counts.failed = 1; },
    ({ shards }) => { shards[0].cleanup = 'failed'; },
    ({ shards }) => { shards[0].ids[0] = 'a-9'; },
    ({ smoke }) => smoke.projects.pop(),
    ({ smoke }) => { smoke.projects[0].ids[0] = 'b0-ff'; },
  ]) {
    const state = scenario();
    invalidate(state.record);
    const writes = [];
    await assert.rejects(publish(state, writes), /signed evidence|browser shard|receipt|inventory|smoke project/i);
    assert.deepEqual(writes, []);
  }
});

test('self-generated candidate evidence cannot publish with an untrusted signature', async () => {
  const writes = [];
  const candidateKey = generateKeyPairSync('ed25519').privateKey;
  await assert.rejects(publish(scenario(), writes, candidateKey), /not signed by the trusted observer/);
  assert.deepEqual(writes, []);
});

test('malformed signed evidence never publishes', async () => {
  for (const record of [Buffer.from('{'), null, 1, {}, { provenance: {} }, { smoke: {} }]) {
    const writes = [];
    await assert.rejects(publish({ ...scenario(), record }, writes), /signed evidence did not contain/i);
    assert.deepEqual(writes, []);
  }
});

test('full job verification allows settling receipts up to five retries', async () => {
  const { jobs: complete } = scenario().input;
  const settling = { total_count: complete.total_count - 1, jobs: complete.jobs.slice(0, -1) };
  let calls = 0;
  await waitForFullJobs(async () => ++calls === 3 ? complete : settling, 0);
  assert.equal(calls, 3);

  calls = 0;
  await assert.rejects(waitForFullJobs(async () => {
    calls++;
    return settling;
  }, 0), /exact full validation job set/);
  assert.equal(calls, 6);
});

test('direct validation requires exact jobs, an authorized skip and the live non-draft MR', () => {
  const { input, mergeRequest } = scenario();
  const plan = { runWeb: true, runApi: true, runDb: true, runCatalog: false, runBrowser: true, browserShards: 4 };
  const jobs = input.jobs.jobs.filter(job => !job.name.startsWith('report-'));
  jobs.find(job => job.name === 'candidate-catalog').conclusion = 'skipped';
  jobs.push({ ...jobs[0], name: 'publish-gitlab-status', status: 'in_progress', conclusion: null });
  const direct = {
    ...input,
    run: { ...input.run, status: 'in_progress', conclusion: null },
    plan,
    jobs: { total_count: jobs.length, jobs },
    mergeRequest,
  };
  assert.deepEqual(directFullValidationStatus(direct), {
    state: 'success', name: 'Blacksmith / Gymtrack validation', ref: 'perf/example',
    target_url: 'https://github.com/EGA-BUILDS/gymtrack-ci-cd/actions/runs/123',
  });
  assert.throws(() => directFullValidationStatus({
    ...direct, mergeRequest: { ...mergeRequest, sha: 'f'.repeat(40) },
  }), /merge request does not match/);
  assert.throws(() => directFullValidationStatus({
    ...direct, mergeRequest: { ...mergeRequest, draft: true },
  }), /merge request does not match/);
  assert.throws(() => directFullValidationStatus({
    ...direct, plan: { ...plan, runCatalog: true },
  }), /exact full validation job set/);
  jobs.find(job => job.name === 'validation-gate').conclusion = 'skipped';
  assert.throws(() => directFullValidationStatus(direct), /exact full validation job set/);
});

test('direct validation recognizes the skipped GitHub browser matrix placeholder', () => {
  const { input, mergeRequest } = scenario();
  const plan = { runWeb: false, runApi: false, runDb: false, runCatalog: false, runBrowser: false, browserShards: 2 };
  const required = new Set(['plan', 'delivery-validation', 'validation-gate']);
  const jobs = input.jobs.jobs.filter(job => !job.name.startsWith('report-') &&
    !job.name.startsWith('member-browser-validation')).map(job => ({
    ...job, conclusion: required.has(job.name) ? 'success' : 'skipped',
  }));
  jobs.push({
    ...jobs[0], name: 'member-browser-validation (${{ matrix.shard }}/${{ inputs.browser_shards }})',
    conclusion: 'skipped',
  });
  jobs.push({ ...jobs[0], name: 'publish-gitlab-status', status: 'in_progress', conclusion: null });
  const direct = {
    ...input,
    run: { ...input.run, status: 'in_progress', conclusion: null,
      display_title: 'Gymtrack · ' + input.binding.sourceRef + ' · ' + input.binding.sha + ' · full · browser ×2' },
    plan, jobs: { total_count: jobs.length, jobs }, mergeRequest,
  };
  assert.equal(directFullValidationStatus(direct).state, 'success');
  jobs.at(-2).conclusion = 'success';
  assert.throws(() => directFullValidationStatus(direct), /exact full validation job set/);
});

test('direct validation accepts skipped api-e2e-validation on web-only plans when runApiE2e is false', () => {
  const { input, mergeRequest } = scenario();
  const plan = {
    runWeb: true, runApi: true, runApiE2e: false, runDb: false, runCatalog: false, runBrowser: true, browserShards: 4,
  };
  const jobs = input.jobs.jobs.filter(job => !job.name.startsWith('report-'));
  for (const name of ['api-e2e-validation', 'database-validation', 'candidate-catalog']) {
    jobs.find(job => job.name === name).conclusion = 'skipped';
  }
  jobs.push({ ...jobs[0], name: 'publish-gitlab-status', status: 'in_progress', conclusion: null });
  const direct = {
    ...input,
    run: { ...input.run, status: 'in_progress', conclusion: null },
    plan,
    jobs: { total_count: jobs.length, jobs },
    mergeRequest,
  };
  assert.equal(directFullValidationStatus(direct).state, 'success');
  assert.throws(() => directFullValidationStatus({
    ...direct, plan: { ...plan, runApiE2e: true },
  }), /exact full validation job set/);
});
