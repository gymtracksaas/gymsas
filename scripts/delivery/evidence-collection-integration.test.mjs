import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createReadOnlyClient } from './evidence-http.mjs';
import { collectEvidence } from './evidence-collector.mjs';

// Synthetic API responses pass through the real transport and both collectors.
// The injected fetch functions cannot contact a service.
const fixture = (path) => JSON.parse(readFileSync(new URL(`./fixtures/evidence-collection/${path}`, import.meta.url), 'utf8'));
const policy = { schemaVersion: 1, policyVersion: 'integration-fixture-1', reviewerIds: [101, 102], releaserIds: [201, 202, 203], reconcilerIds: [301], botIds: [555] };
function scenario({ ciFailure = false, wrongProject = false, revoke = false, duplicateJson = false } = {}) {
  const ci = fixture('circleci/accepted-pilot.json');
  const gl = fixture('gitlab/review-valid.json');
  const calls = [];
  if (wrongProject) ci.expected.projectId = 'unobserved-project-alias';
  if (revoke) gl.responses.notesPages[0].body.push({ ...gl.responses.notesPages[0].body[0], id: 7001, body: `review-revoke ${gl.inputs.expected.subjectSha}` });
  const ciFetch = async (url, options) => {
    const u = new URL(url);
    assert.equal(u.origin, 'https://ci.example.invalid');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    calls.push(u.href);
    if (ciFailure) return new Response('{}', { status: 503 });
    const key = `GET ${u.pathname.slice('/api/v2'.length)}${u.search}`;
    const entries = ci.api[key];
    assert.ok(entries?.length, `Unexpected synthetic request: ${key}`);
    const entry = entries.length > 1 ? entries.shift() : entries[0];
    return new Response(JSON.stringify(entry.body), { status: entry.status, headers: { 'content-type': 'application/json', ...entry.headers } });
  };
  let mrReads = 0;
  const glFetch = async (url, options) => {
    const u = new URL(url);
    assert.equal(u.origin, 'https://gitlab.example.invalid');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    calls.push(u.href);
    const path = u.pathname.slice('/api/v4'.length);
    const prefix = `/projects/${gl.inputs.projectId}`;
    const mr = `${prefix}/merge_requests/${gl.inputs.mrIid}`;
    let body;
    let headers = {};
    if (path === `${prefix}/approvals`) body = gl.responses.projectApprovals;
    else if (path === `${mr}/approvals`) body = gl.responses.approvals;
    else if (path === mr) body = mrReads++ === 0 ? gl.responses.mrBefore : gl.responses.mrAfter;
    else {
      const pages = path === `${mr}/notes` ? gl.responses.notesPages : path === `${mr}/discussions` ? gl.responses.discussionsPages : null;
      assert.ok(pages, `Unexpected synthetic request: ${path}`);
      const page = pages[Number(u.searchParams.get('page') ?? 1) - 1];
      assert.ok(page);
      ({ body, headers } = page);
    }
    const raw = duplicateJson && path === mr ? '{"id":12,"id":13}' : JSON.stringify(body);
    return new Response(raw, { headers: { 'content-type': 'application/json', ...headers } });
  };
  return {
    calls,
    input: {
      ciClient: createReadOnlyClient({ baseUrl: 'https://ci.example.invalid/api/v2', token: 'synthetic-ci-token', tokenHeader: 'Circle-Token', fetchImpl: ciFetch }),
      ciExpected: ci.expected, ciSelection: ci.selection,
      gitlabClient: createReadOnlyClient({ baseUrl: 'https://gitlab.example.invalid/api/v4', token: 'synthetic-gitlab-token', tokenHeader: 'PRIVATE-TOKEN', fetchImpl: glFetch }),
      gitlabProjectId: gl.inputs.projectId, gitlabMrIid: gl.inputs.mrIid,
      gitlabKind: 'review', gitlabExpected: gl.inputs.expected, gitlabPolicy: policy,
      gitlabPriorObserved: { complete: true, approvals: [], revocations: [] },
      now: ci.now, limits: { ci: { maxPagesPerList: 5 }, gitlab: { maxPages: 5 } },
    },
  };
}

test('real HTTP clients, collectors and contracts accept complete synthetic evidence', async () => {
  const { input, calls } = scenario();
  const result = await collectEvidence(input);
  assert.equal(result.accepted, true, JSON.stringify(result.reason));
  assert.equal(result.evidence.ci.appSha, result.evidence.gitlab.subjectSha);
  assert.equal(result.observationUpdate.complete, true);
  assert.deepEqual(result.history, { handoffRequired: true, committed: false, observationUpdateAvailable: true });
  assert.ok(calls.length > 10);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-(?:ci|gitlab)-token/);
});

test('an unobserved project alias cannot become service identity', async () => {
  const result = await collectEvidence(scenario({ wrongProject: true }).input);
  assert.equal(result.accepted, false);
  assert.equal(result.decisions.ci.accepted, false);
  assert.equal(result.decisions.gitlab.accepted, true);
});

test('CI outage does not discard a GitLab revocation observation', async () => {
  const result = await collectEvidence(scenario({ ciFailure: true, revoke: true }).input);
  assert.equal(result.accepted, false);
  assert.equal(result.evidence, null);
  assert.equal(result.observationUpdate.revocations[0].noteId, 7001);
  assert.equal(result.history.committed, false);
});

test('duplicate service JSON keys deny before evidence normalization', async () => {
  const result = await collectEvidence(scenario({ duplicateJson: true }).input);
  assert.equal(result.accepted, false);
  assert.equal(result.decisions.gitlab.accepted, false);
  assert.equal(result.observationUpdate, null);
});

test('invalid clocks, null input, mixed candidates and unscoped limits deny before requests', async () => {
  const { input, calls } = scenario();
  for (const value of [null, { ...input, now: () => { throw new Error('synthetic-secret'); } }, { ...input, now: 'invalid' }, { ...input, gitlabExpected: { ...input.gitlabExpected, subjectSha: 'b'.repeat(40) } }, { ...input, limits: { maxPages: 2 } }]) {
    const result = await collectEvidence(value);
    assert.equal(result.accepted, false);
    assert.equal(result.reason.code, 'INVALID_ARGUMENT');
    assert.doesNotMatch(JSON.stringify(result), /synthetic-secret/);
  }
  assert.equal(calls.length, 0);
});
