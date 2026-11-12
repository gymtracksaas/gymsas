import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectCiEvidence, CIRCLECI_COLLECTOR_REASON_CODES } from './circleci-collector.mjs';
import { requiredJobsForWorkflow } from '../ci/circleci-evidence.mjs';

// Synthetic fixture material only. No network, no credentials, no live
// service responses anywhere in this file.
const SHA = 'a'.repeat(40);
const NOW = '2026-11-09T11:00:00Z';
const START = '2026-11-09T09:00:00Z';
const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SLUG = `circleci/${U(11)}/synthetic-proj`;

function snapshotFixture(name) {
  const dir = join(fileURLToPath(new URL('./fixtures/evidence-collection/circleci/', import.meta.url)));
  return { dir, raw: readFileSync(join(dir, name), 'utf8') };
}

function requestKey(path, query = {}) {
  const params = Object.keys(query)
    .sort()
    .map((key) => `${key}=${query[key]}`)
    .join('&');
  return `GET ${path}${params ? `?${params}` : ''}`;
}

// Injected transport mock built from fixture `api` maps. Each call pops the
// next canned response for the exact request key and records the request, so
// tests also audit which read operations would have been issued.
function mockClientFromApi(api) {
  const queues = new Map(Object.entries(api).map(([key, pages]) => [key, [...pages]]));
  const requests = [];
  return {
    requests,
    async get(path, query = {}) {
      const key = requestKey(path, query);
      requests.push(key);
      const queue = queues.get(key);
      if (!queue || queue.length === 0) {
        throw Object.assign(new Error('unexpected request'), { status: 599 });
      }
      const canned = queue.shift();
      if (canned.error) {
        throw Object.assign(new Error('synthetic transport failure'), { status: canned.error.status });
      }
      if (canned.throw === true) {
        throw new Error('synthetic timeout');
      }
      const status = canned.status ?? 200;
      if (status >= 400) {
        throw Object.assign(new Error('synthetic api error'), { status });
      }
      return { body: canned.body, headers: {}, url: `https://circleci.example.invalid${path}` };
    },
  };
}

function loadFixture(name) {
  const { raw } = snapshotFixture(name);
  const fixture = JSON.parse(raw);
  assert.equal(fixture.synthetic, true);
  return fixture;
}

// Inline builders reuse fixture shapes; every identity below is synthetic.
function makeCompiled(tag) {
  return `version: 2.1\n# synthetic ${tag}\n`;
}
function configDigestFor(compiled) {
  return createHash('sha256').update(compiled, 'utf8').digest('hex');
}
function jobItem(name, i, overrides = {}) {
  return {
    dependencies: [],
    id: U(8000 + i),
    job_number: i + 1,
    name,
    project_slug: SLUG,
    started_at: START,
    status: 'success',
    type: 'build',
    ...overrides,
  };
}
function jobsFor(workflow) {
  return requiredJobsForWorkflow(workflow).map((name, i) => jobItem(name, i));
}

function buildApi({ wid, pid, workflow, branch, jobs = jobsFor(workflow), compiled = makeCompiled(workflow), extra = {}, projectStatus = 200, configBody = null }) {
  const api = {
    [`GET /project/${SLUG}`]: [
      { status: projectStatus, body: { id: U(1), name: 'gymsas', slug: SLUG, organization_name: 'org' } },
    ],
    [`GET /workflow/${wid}`]: [
      {
        status: 200,
        body: { id: wid, name: workflow, pipeline_id: pid, pipeline_number: 7, project_slug: SLUG, created_at: START, started_by: U(42), status: 'success' },
      },
    ],
    [`GET /pipeline/${pid}`]: [
      {
        status: 200,
        body: {
          created_at: START, errors: [], id: pid, number: 7, project_slug: SLUG, state: 'created',
          trigger: { actor: { login: 'synthetic', avatar_url: '' }, received_at: START, type: 'webhook' },
          updated_at: START,
          vcs: { branch, revision: SHA, provider_name: 'GitLab', origin_repository_url: 'x', target_repository_url: 'x' },
          warnings: [],
        },
      },
    ],
    [`GET /pipeline/${pid}/config`]: [{ status: 200, body: configBody ?? { compiled, source: '# synthetic source', 'compiled-setup-config': '', 'setup-config': '' } }],
    [`GET /workflow/${wid}/job`]: [{ status: 200, body: { items: jobs, next_page_token: null } }],
    [`GET /project/${SLUG}/pipeline?branch=${branch}`]: [
      {
        status: 200,
        body: {
          items: [
            {
              created_at: START, errors: [], id: pid, number: 7, project_slug: SLUG, state: 'created',
              trigger: { actor: { login: 'synthetic', avatar_url: '' }, received_at: START, type: 'webhook' },
              updated_at: START,
              vcs: { branch, revision: SHA, provider_name: 'GitLab', origin_repository_url: 'x', target_repository_url: 'x' },
              warnings: [],
            },
          ],
          next_page_token: null,
        },
      },
    ],
    [`GET /pipeline/${pid}/workflow`]: [
      {
        status: 200,
        body: {
          items: [{ id: wid, name: workflow, pipeline_id: pid, pipeline_number: 7, project_slug: SLUG, created_at: START, started_by: U(42), status: 'success' }],
          next_page_token: null,
        },
      },
    ],
    ...extra,
  };
  return api;
}

function collect({ workflow = 'pilot-validation', branch = 'main', wid = U(300), pid = U(3001), api, expected, selection, now = NOW }) {
  const compiled = makeCompiled(workflow);
  return collectCiEvidence({
    client: mockClientFromApi(api ?? buildApi({ wid, pid, workflow, branch })),
    expected: expected ?? {
      appSha: SHA,
      ref: `refs/heads/${branch}`,
      pipelineId: pid,
      projectId: U(1),
      workflow,
      jobSetVersion: 'owner-fixture-jobset-1',
      configDigest: configDigestFor(compiled),
    },
    selection: selection ?? { projectSlug: SLUG, workflowInstanceId: wid },
    now,
  });
}

// ---------------------------------------------------------------- fixtures

test('fixture: accepted pilot through the canonical validator', async () => {
  const fixture = loadFixture('accepted-pilot.json');
  const client = mockClientFromApi(fixture.api);
  const decision = await collectCiEvidence({
    client,
    expected: fixture.expected,
    selection: fixture.selection,
    now: fixture.now,
  });
  assert.equal(decision.accepted, true, decision.reason.message);
  assert.equal(decision.reason.code, fixture.decision.code);
  assert.equal(decision.evidence.jobs.length, requiredJobsForWorkflow('pilot-validation').length);
  assert.deepEqual(new Set(decision.evidence.jobs.map((j) => j.name)), new Set(requiredJobsForWorkflow('pilot-validation')));
  assert.equal(decision.evidence.configDigest, fixture.expected.configDigest);
  assert.equal(decision.evidence.supersededRuns, null);
  // Single execution only: exactly one workflow job list was requested.
  assert.equal(client.requests.filter((r) => r.includes('/job')).length, 1);
});

test('fixture: accepted protected with superseded older runs', async () => {
  const fixture = loadFixture('accepted-protected-superseded.json');
  const decision = await collectCiEvidence({
    client: mockClientFromApi(fixture.api),
    expected: fixture.expected,
    selection: fixture.selection,
    now: fixture.now,
  });
  assert.equal(decision.accepted, true, decision.reason.message);
  assert.equal(decision.evidence.jobs.length,
    requiredJobsForWorkflow('protected-branch-validation').length);
  assert.equal(decision.evidence.supersededRuns.length, 2);
  const failed = decision.evidence.supersededRuns.find((run) => run.status === 'failed');
  assert.equal(failed.supersededBy, decision.evidence.workflowInstanceId);
});

for (const [file, code] of [
  ['deny-wrong-sha.json', 'identity-mismatch'],
  ['deny-setup-continuation.json', 'executed-config-unsupported'],
  ['deny-config-digest-mismatch.json', 'executed-config-digest-mismatch'],
  ['deny-job-failed.json', 'job-set-incomplete'],
  ['deny-pagination-cycle.json', 'pagination-incomplete'],
  ['deny-newer-failed-run.json', 'supersession-violation'],
  ['deny-api-401.json', 'api-auth-failed'],
]) {
  test(`fixture: ${file} denies as ${code}`, async () => {
    const fixture = loadFixture(file);
    const decision = await collectCiEvidence({
      client: mockClientFromApi(fixture.api),
      expected: fixture.expected,
      selection: fixture.selection,
      now: fixture.now,
    });
    assert.equal(decision.accepted, false);
    assert.equal(decision.evidence, null);
    assert.equal(decision.reason.code, code);
    assert.equal(typeof decision.reason.message, 'string');
    // Denials never echo raw response detail.
    assert.ok(!decision.reason.message.includes('synthetic unauthorized'));
  });
}

// ------------------------------------------------------- adversarial coverage

test('rejects gate-only (partial rerun union) execution', async () => {
  const wid = U(310), pid = U(3101);
  const api = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main', jobs: [jobItem('validation-gate', 0)] });
  const decision = await collect({ wid, pid, api });
  assert.equal(decision.accepted, false);
  assert.equal(decision.reason.code, 'job-set-incomplete');
});

test('rejects mixed executions (job belongs to another project) and extra jobs', async () => {
  const wid = U(311), pid = U(3111);
  const cross = jobsFor('pilot-validation');
  cross[0] = jobItem('web-validation', 0, { project_slug: `circleci/${U(99)}/other` });
  const mixed = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main', jobs: cross });
  assert.equal((await collect({ wid, pid, api: mixed })).reason.code, 'identity-mismatch');

  const extra = [...jobsFor('pilot-validation'), jobItem('rogue-job', 99)];
  const extraApi = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main', jobs: extra });
  assert.equal((await collect({ wid, pid, api: extraApi })).reason.code, 'job-set-incomplete');
});

test('rejects duplicate job names and duplicate service ids', async () => {
  const wid = U(312), pid = U(3121);
  const dup = [jobItem('web-validation', 0), jobItem('web-validation', 1)];
  assert.equal((await collect({ wid, pid, api: buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main', jobs: dup }) })).reason.code, 'job-set-incomplete');
  const sameService = jobsFor('pilot-validation');
  sameService[1] = jobItem('api-unit-validation', 1, { id: sameService[0].id });
  assert.equal((await collect({ wid, pid, api: buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main', jobs: sameService }) })).reason.code, 'malformed-response');
});

test('rejects unknown job and workflow statuses instead of guessing', async () => {
  const wid = U(313), pid = U(3131);
  const weird = jobsFor('pilot-validation');
  weird[0] = jobItem('web-validation', 0, { status: 'exploded' });
  assert.equal((await collect({ wid, pid, api: buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main', jobs: weird }) })).reason.code, 'unknown-status');

  const base = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main' });
  const api = {
    ...base,
    [`GET /project/${SLUG}/pipeline?branch=main`]: [
      {
        status: 200,
        body: {
          items: [
            ...base[`GET /project/${SLUG}/pipeline?branch=main`][0].body.items,
            { id: U(3132), project_slug: SLUG, vcs: { branch: 'main', revision: SHA } },
          ],
          next_page_token: null,
        },
      },
    ],
    [`GET /pipeline/${U(3132)}/workflow`]: [
      {
        status: 200,
        body: {
          items: [{ id: U(3133), name: 'pilot-validation', pipeline_id: U(3132), project_slug: SLUG, created_at: '2026-11-09T10:00:00Z', started_by: U(42), status: 'mysterious' }],
          next_page_token: null,
        },
      },
    ],
  };
  // Related pipeline entry avoids the selected pipeline, so its workflow list is required.
  const relatedOnly = { ...api };
  // Keep the selected pipeline present so the unknown related status is reached.
  const decision = await collect({ wid, pid, api: relatedOnly });
  assert.equal(decision.accepted, false);
  assert.equal(decision.reason.code, 'unknown-status');
});

test('rejects malformed pages without partial results', async () => {
  const wid = U(314), pid = U(3141);
  const badItems = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main' });
  badItems[`GET /workflow/${wid}/job`] = [{ status: 200, body: { items: 'not-an-array', next_page_token: null } }];
  assert.equal((await collect({ wid, pid, api: badItems })).reason.code, 'malformed-response');

  const badToken = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main' });
  badToken[`GET /workflow/${wid}/job`] = [{ status: 200, body: { items: [], next_page_token: 42 } }];
  assert.equal((await collect({ wid, pid, api: badToken })).reason.code, 'malformed-response');

  const missingId = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main' });
  const jobs = jobsFor('pilot-validation');
  delete jobs[0].id;
  missingId[`GET /workflow/${wid}/job`] = [{ status: 200, body: { items: jobs, next_page_token: null } }];
  assert.equal((await collect({ wid, pid, api: missingId })).reason.code, 'malformed-response');
});

test('accepts complete multi-page job pagination', async () => {
  const wid = U(315), pid = U(3151);
  const jobs = jobsFor('pilot-validation');
  const api = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main' });
  api[`GET /workflow/${wid}/job`] = [{ status: 200, body: { items: jobs.slice(0, 3), next_page_token: 'page-2' } }];
  api[`GET /workflow/${wid}/job?page-token=page-2`] = [{ status: 200, body: { items: jobs.slice(3), next_page_token: null } }];
  const decision = await collect({ wid, pid, api });
  assert.equal(decision.accepted, true, decision.reason.message);
  assert.equal(decision.evidence.jobs.length, requiredJobsForWorkflow('pilot-validation').length);
});

test('denies on rate limit, server errors, and timeouts without retry loops', async () => {
  for (const [status, code] of [[429, 'api-rate-limited'], [500, 'api-unavailable'], [403, 'api-auth-failed']]) {
    const wid = U(316), pid = U(3161);
    const api = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main', projectStatus: status });
    const decision = await collect({ wid, pid, api });
    assert.equal(decision.accepted, false);
    assert.equal(decision.reason.code, code);
  }
  const wid = U(317), pid = U(3171);
  const timedOut = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main' });
  // Mock throws a status-less error (a transport timeout); classification
  // must still fail closed without leaking the raw message.
  timedOut[`GET /pipeline/${pid}`] = [{ throw: true, status: 0, body: {} }];
  assert.equal((await collect({ wid, pid, api: timedOut })).reason.code, 'api-unavailable');
});

test('rejects tag refs, tag pipelines, and errored pipelines', async () => {
  const wid = U(318), pid = U(3181);
  const tagExpected = {
    appSha: SHA, ref: 'refs/tags/v1', pipelineId: pid, projectId: U(1),
    workflow: 'pilot-validation', jobSetVersion: 'owner-fixture-jobset-1', configDigest: configDigestFor(makeCompiled('pilot-validation')),
  };
  assert.equal((await collect({ wid, pid, expected: tagExpected })).reason.code, 'invalid-arguments');

  const api = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main' });
  api[`GET /pipeline/${pid}`] = [
    {
      status: 200,
      body: {
        created_at: START, errors: [{ message: 'synthetic', type: 'config' }], id: pid, number: 7,
        project_slug: SLUG, state: 'created',
        trigger: { actor: { login: 'synthetic', avatar_url: '' }, received_at: START, type: 'webhook' },
        updated_at: START,
        vcs: { branch: 'main', revision: SHA, provider_name: 'GitLab', origin_repository_url: 'x', target_repository_url: 'x' },
        warnings: [],
      },
    },
  ];
  assert.equal((await collect({ wid, pid, api })).reason.code, 'pipeline-errored');
});

test('rejects non-terminal selected workflow and approval-type jobs', async () => {
  const wid = U(319), pid = U(3191);
  const base = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main' });
  const running = {
    ...base,
    [`GET /workflow/${wid}`]: [
      { status: 200, body: { id: wid, name: 'pilot-validation', pipeline_id: pid, project_slug: SLUG, created_at: START, started_by: U(42), status: 'running' } },
    ],
  };
  assert.equal((await collect({ wid, pid, api: running })).reason.code, 'workflow-not-terminal-success');

  const jobs = jobsFor('pilot-validation');
  jobs[0] = jobItem('web-validation', 0, { type: 'approval' });
  assert.equal((await collect({ wid, pid, api: buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main', jobs }) })).reason.code, 'identity-mismatch');
});

test('binds project id when policy uses a UUID project identity', async () => {
  const wid = U(320), pid = U(3201);
  const expected = {
    appSha: SHA, ref: 'refs/heads/main', pipelineId: pid, projectId: U(1),
    workflow: 'pilot-validation', jobSetVersion: 'owner-fixture-jobset-1', configDigest: configDigestFor(makeCompiled('pilot-validation')),
  };
  const decision = await collect({ wid, pid, expected });
  assert.equal(decision.accepted, true, decision.reason.message);
});

test('rejects invalid arguments before any request', async () => {
  const missingClient = await collectCiEvidence({
    expected: { appSha: SHA, ref: 'refs/heads/main', pipelineId: U(1), projectId: 'p', workflow: 'pilot-validation', jobSetVersion: 'v', configDigest: 'b'.repeat(64) },
    selection: { projectSlug: SLUG, workflowInstanceId: U(2) },
    now: NOW,
  });
  assert.equal(missingClient.reason.code, 'invalid-arguments');

  const badSlug = await collect({ wid: U(323), pid: U(3231), selection: { projectSlug: 'not/a/valid/slug/here', workflowInstanceId: U(323) } });
  assert.equal(badSlug.reason.code, 'invalid-arguments');

  const extraKey = await collect({ wid: U(324), pid: U(3241), selection: { projectSlug: SLUG, workflowInstanceId: U(324), surprise: true } });
  assert.equal(extraKey.reason.code, 'invalid-arguments');

  const badNow = await collect({ wid: U(325), pid: U(3251), now: 'not-a-time' });
  assert.equal(badNow.accepted, false);
  assert.equal(badNow.reason.code, 'malformed-response');
  assert.equal(badNow.evidence, null);
});

test('limits deny oversized enumerations', async () => {
  const wid = U(330), pid = U(3301);
  const jobs = jobsFor('pilot-validation');
  const api = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main', jobs });
  const decision = await collectCiEvidence({
    client: mockClientFromApi(api),
    expected: {
      appSha: SHA, ref: 'refs/heads/main', pipelineId: pid, projectId: U(1),
      workflow: 'pilot-validation', jobSetVersion: 'owner-fixture-jobset-1', configDigest: configDigestFor(makeCompiled('pilot-validation')),
    },
    selection: { projectSlug: SLUG, workflowInstanceId: wid },
    now: NOW,
    limits: { maxJobs: 3 },
  });
  assert.equal(decision.accepted, false);
  assert.equal(decision.reason.code, 'related-runs-incomplete');
});

test('hides no credentials or bodies in denial messages', async () => {
  const wid = U(331), pid = U(3311);
  const api = buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main', projectStatus: 401 });
  const decision = await collect({ wid, pid, api });
  assert.equal(decision.accepted, false);
  assert.equal(decision.evidence, null);
  assert.equal(typeof decision.reason.code, 'string');
  assert.ok(CIRCLECI_COLLECTOR_REASON_CODES.includes(decision.reason.code));
  assert.ok(!/Circle-Token|Bearer|secret|\btoken\b/i.test(decision.reason.message));
  assert.ok(!decision.reason.message.includes('unauthorized'));
  assert.ok(!decision.reason.message.includes('synthetic'));
});

test('computes the executed-config digest over UTF-8 compiled bytes', async () => {
  const wid = U(340), pid = U(3401);
  const compiled = 'version: 2.1\n#déjà-vu-✓\n';
  const api = buildApi({
    wid, pid, workflow: 'pilot-validation', branch: 'main', compiled,
    configBody: { compiled, source: 'x', 'compiled-setup-config': '', 'setup-config': '' },
  });
  const wrongDigest = await collect({
    wid, pid, api,
    expected: {
      appSha: SHA, ref: 'refs/heads/main', pipelineId: pid, projectId: U(1),
      workflow: 'pilot-validation', jobSetVersion: 'owner-fixture-jobset-1', configDigest: '0'.repeat(64),
    },
  });
  assert.equal(wrongDigest.reason.code, 'executed-config-digest-mismatch');

  const rightDigest = await collect({
    wid, pid, api: buildApi({ wid, pid, workflow: 'pilot-validation', branch: 'main', compiled, configBody: { compiled, source: 'x', 'compiled-setup-config': '', 'setup-config': '' } }),
    expected: {
      appSha: SHA, ref: 'refs/heads/main', pipelineId: pid, projectId: U(1),
      workflow: 'pilot-validation', jobSetVersion: 'owner-fixture-jobset-1', configDigest: configDigestFor(compiled),
    },
  });
  assert.equal(rightDigest.accepted, true, rightDigest.reason.message);
});

test('fixture inventory matches the documented set', () => {
  const { dir } = snapshotFixture('accepted-pilot.json');
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(files, [
    'accepted-pilot.json',
    'accepted-protected-superseded.json',
    'deny-api-401.json',
    'deny-config-digest-mismatch.json',
    'deny-job-failed.json',
    'deny-newer-failed-run.json',
    'deny-pagination-cycle.json',
    'deny-setup-continuation.json',
    'deny-wrong-sha.json',
  ]);
});

test('related enumeration requires selected pipeline and one selected workflow with explicit terminal pagination', async () => {
  const wid = U(300), pid = U(3001), workflow = 'pilot-validation', branch = 'main';
  for (const mutate of [
    (api) => { api[`GET /project/${SLUG}/pipeline?branch=main`][0].body.items = []; },
    (api) => { api[`GET /pipeline/${pid}/workflow`][0].body.items = []; },
    (api) => { const body = api[`GET /pipeline/${pid}/workflow`][0].body; body.items.push({ ...body.items[0] }); },
    (api) => { delete api[`GET /workflow/${wid}/job`][0].body.next_page_token; },
  ]) {
    const api = buildApi({ wid, pid, workflow, branch });
    mutate(api);
    assert.equal((await collect({ api })).accepted, false);
  }
});

test('project identity accepts an observed service slug and denies a local alias', async () => {
  const expected = { appSha: SHA, ref: 'refs/heads/main', pipelineId: U(3001), projectId: SLUG,
    workflow: 'pilot-validation', jobSetVersion: 'owner-fixture-jobset-1', configDigest: configDigestFor(makeCompiled('pilot-validation')) };
  assert.equal((await collect({ expected })).accepted, true);
  assert.equal((await collect({ expected: { ...expected, projectId: 'local-alias' } })).accepted, false);
});
