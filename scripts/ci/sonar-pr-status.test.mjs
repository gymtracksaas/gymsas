import test from 'node:test';
import assert from 'node:assert/strict';
import {
  main, parseCredentialFile, resolveSonarCredential, SONAR_PROJECT_KEY,
} from './sonar-pr-status.mjs';

const TOKEN = 'sqp_test_do_not_print_abc123';
const HEAD = 'a'.repeat(40);
const iid = 64;
const record = (overrides = {}) => ({ pullRequests: [{ key: '64', base: 'develop', target: 'develop', analysisDate: '2026-10-06T12:00:00+0000', commit: { sha: HEAD }, status: { qualityGateStatus: 'ERROR' }, ...overrides }] });
const pullRequests = record();
const passing = { status: { qualityGateStatus: 'OK' } };
const github = { number: iid, state: 'open', user: { login: 'dev' }, base: { ref: 'develop', repo: { full_name: 'gymtracksaas/gymsas' } }, head: { sha: HEAD, repo: { full_name: 'gymtracksaas/gymsas' } } };
const issuePayload = (page, issues, total = 1) => ({ paging: { pageIndex: page, pageSize: 1, total }, issues, components: [{ key: `${SONAR_PROJECT_KEY}:src/a.ts`, path: 'src/a.ts' }] });

function fetchSequence(routes, { githubHead = github, localRef = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    calls.push({ url: parsed, options });
    if (parsed.hostname === 'api.github.com') return githubHead ? response(200, githubHead) : response(404, {});
    if (parsed.pathname.endsWith('/api/project_pull_requests/list')) return response(200, routes.pullRequests ?? pullRequests);
    if (parsed.pathname.endsWith('/api/qualitygates/project_status')) return response(200, { projectStatus: routes.projectStatus ?? { status: 'OK' } });
    if (parsed.pathname.endsWith('/api/hotspots/search')) return response(200, routes.hotspots ?? { paging: { pageIndex: 1, pageSize: 500, total: 0 }, hotspots: [], components: [] });
    if (parsed.pathname.endsWith('/api/issues/search')) {
      const status = routes.issueStatus ?? 200;
      if (status !== 200) return response(status, { errors: [{ msg: 'denied' }] });
      return response(200, routes.issuePages?.[Number(parsed.searchParams.get('p'))] ?? issuePayload(1, []));
    }
    throw new Error(`unexpected URL ${parsed}`);
  };
  return { fetchImpl, calls, runner: () => ({ status: localRef ? 0 : 1, stdout: localRef ?? '' }) };
}

function response(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function invoke(routes = {}, opts = {}) {
  const mocks = fetchSequence(routes, opts);
  return main([String(iid)], { env: { SONARQUBE_CLI_TOKEN: TOKEN, SONARQUBE_CLI_ORG: 'gymtracksaas', GITHUB_TOKEN: 'ghp_test_token' }, fileValues: {}, ...mocks });
}

test('same-SHA project gate OK cannot override the MR record ERROR', async () => {
  const mocks = fetchSequence({});
  const result = await main([String(iid)], { env: { SONARQUBE_CLI_TOKEN: TOKEN, SONARQUBE_CLI_ORG: 'gymtracksaas', GITHUB_TOKEN: 'ghp_test_token' }, fileValues: {}, ...mocks });
  assert.equal(result.report.verdict, 'FAIL');
  assert.equal(result.report.analysis.status, 'VERIFIED');
  assert.equal(result.report.qualityGate.scope, 'MR_RECORD');
  assert.ok(result.output.includes(HEAD));
  assert.equal(result.report.qualityGate.status, 'ERROR');
  const gateCalls = mocks.calls.filter(call => call.url.pathname.endsWith('/api/qualitygates/project_status'));
  assert.deepEqual(gateCalls.map(call => [call.url.searchParams.get('projectKey'), call.url.searchParams.get('pullRequest')]), [[SONAR_PROJECT_KEY, '64']]);
  assert.deepEqual(result.report.qualityGate.failedConditions, []);
});

test('credential file parses data only, environment takes precedence, and aliases remain supported', () => {
  const values = parseCredentialFile('SONARQUBE_CLI_TOKEN="file-token"\nSONARQUBE_CLI_ORG=gymtracksaas\nexport SONARQUBE_ORG=legacy-org\n$(touch /tmp/nope)\n');
  assert.equal(values.SONARQUBE_CLI_TOKEN, 'file-token');
  assert.equal(values.SONARQUBE_ORG, 'legacy-org');
  assert.equal(resolveSonarCredential({ SONARQUBE_TOKEN: 'env-token' }, values).token, 'env-token');
  assert.equal(resolveSonarCredential({ SONARQUBE_ORG: 'env-org' }, values).org, 'env-org');
  assert.equal(resolveSonarCredential({}, values).token, 'file-token');
  assert.equal(resolveSonarCredential({}, { SONARQUBE_TOKEN: 'legacy-token', SONARQUBE_ORG: 'gymtracksaas' }).token, 'legacy-token');
});

const anonymousRun = (routes, opts) => {
  const mocks = fetchSequence(routes, opts);
  return main(['64'], { env: {}, fileValues: {}, ...mocks }).then((result) => ({ ...result, calls: mocks.calls }));
};

test('public results pass without any credential and no request carries one', async () => {
  const result = await anonymousRun({ pullRequests: record(passing) });
  assert.equal(result.exitCode, 0);
  assert.equal(result.report.verdict, 'PASS');
  assert.equal(result.report.access, 'anonymous public API');
  assert.ok(result.calls.length > 0);
  assert.ok(result.calls.every((call) => !call.options.headers.authorization));
});

test('a green record for the same commit never passes for another target or an unscanned pull request', async () => {
  const cases = [
    ['retargeted to main', { target: 'develop' }, { ...github, base: { ...github.base, ref: 'main' } }, 'INELIGIBLE'],
    ['Sonar compared with main', { target: 'main' }, github, 'WRONG_TARGET'],
    ['Sonar baseline is another branch', { base: 'main' }, github, 'WRONG_TARGET'],
    ['Sonar target is missing', { target: undefined }, github, 'WRONG_TARGET'],
    ['fork', {}, { ...github, head: { ...github.head, repo: { full_name: 'someone/gymsas' } } }, 'INELIGIBLE'],
    ['deleted fork', {}, { ...github, head: { ...github.head, repo: null } }, 'INELIGIBLE'],
    ['Dependabot', {}, { ...github, user: { login: 'dependabot[bot]' } }, 'INELIGIBLE'],
    ['closed', {}, { ...github, state: 'closed' }, 'UNVERIFIED'],
  ];
  for (const [name, overrides, githubHead, status] of cases) {
    const result = await anonymousRun({ pullRequests: record({ ...passing, ...overrides }) }, { githubHead });
    assert.equal(result.report.analysis.status, status, name);
    assert.equal(result.report.qualityGate.scope, 'UNATTRIBUTED_MR_RECORD', name);
    assert.equal(result.report.verdict, 'UNVERIFIED', name);
    assert.equal(result.exitCode, 2, name);
  }
});

test('an outage or a malformed answer is unavailable, not a missing scan', async () => {
  const mocks = fetchSequence({});
  const answers = [response(503, {}), response(200, {})];
  for (const answer of answers) {
    const fetchImpl = async (url, options) => new URL(url).hostname === 'sonarcloud.io' ? answer : mocks.fetchImpl(url, options);
    const result = await main(['64'], { env: {}, fileValues: {}, fetchImpl, runner: mocks.runner });
    assert.equal(result.report.analysis.status, 'UNAVAILABLE');
    assert.equal(result.exitCode, 2);
  }
});

test('a failed gate lists its failed conditions and the hotspots to review', async () => {
  const result = await anonymousRun({
    projectStatus: { status: 'ERROR', conditions: [
      { status: 'ERROR', metricKey: 'new_security_rating', comparator: 'GT', errorThreshold: '1', actualValue: '3' },
      { status: 'OK', metricKey: 'new_reliability_rating' },
    ] },
    hotspots: {
      paging: { pageIndex: 1, pageSize: 500, total: 1 },
      hotspots: [{ component: `${SONAR_PROJECT_KEY}:src/a.ts`, vulnerabilityProbability: 'HIGH', ruleKey: 'typescript:S2068', line: 7, message: 'check this' }],
      components: [{ key: `${SONAR_PROJECT_KEY}:src/a.ts`, path: 'src/a.ts' }],
    },
  });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.report.qualityGate.failedConditions.map((condition) => condition.metric), ['new_security_rating']);
  assert.match(result.output, /hotspot HIGH \| typescript:S2068 \| src\/a\.ts:7 \| check this/);
});

test('a refused anonymous read falls back to the matching credential only', async () => {
  const refuseAnonymous = (mocks) => async (url, options) => new URL(url).hostname === 'sonarcloud.io' && !options.headers.authorization
    ? (mocks.calls.push({ url: new URL(url), options }), response(403, {})) : mocks.fetchImpl(url, options);
  const run = async (org) => {
    const mocks = fetchSequence({ pullRequests: record(passing) });
    const result = await main(['64'], { env: { SONARQUBE_CLI_TOKEN: TOKEN, SONARQUBE_CLI_ORG: org }, fileValues: {}, fetchImpl: refuseAnonymous(mocks), runner: mocks.runner });
    return { result, calls: mocks.calls };
  };
  const matching = await run('gymtracksaas');
  assert.equal(matching.result.report.verdict, 'PASS');
  assert.equal(matching.result.report.access, 'credential from SONARQUBE_CLI_TOKEN');
  assert.ok(!matching.result.output.includes(TOKEN));
  assert.ok(matching.calls.filter((call) => call.options.headers.authorization).every((call) => call.url.hostname === 'sonarcloud.io'));
  const foreign = await run('another-org');
  assert.equal(foreign.result.report.analysis.status, 'UNAVAILABLE');
  assert.match(foreign.result.report.access, /ignored a credential for another organization/);
  assert.ok(foreign.calls.every((call) => !call.options.headers.authorization));
});

for (const status of [401, 403]) test(`Sonar HTTP ${status} is clear and redacts authorization material`, async () => {
  const mocks = fetchSequence({});
  const originalFetch = mocks.fetchImpl;
  mocks.fetchImpl = async (url, options) => new URL(url).hostname === 'sonarcloud.io'
    ? response(status, { errors: [{ msg: `denied ${TOKEN}` }] })
    : originalFetch(url, options);
  const result = await main(['64'], { env: { SONARQUBE_CLI_TOKEN: TOKEN, GITHUB_TOKEN: 'ghp_test_token' }, fileValues: {}, ...mocks });
  assert.match(result.output, new RegExp(`HTTP ${status}`));
  assert.ok(!result.output.includes(TOKEN));
  assert.ok(!result.output.includes('Bearer'));
});

test('stale MR revision remains stale when unrelated project analysis is newer and green', async () => {
  const stale = 'b'.repeat(40);
  const mocks = fetchSequence({
    pullRequests: { pullRequests: [{ key: '64', base: 'develop', target: 'develop', analysisDate: '2026-10-01T00:00:00+0000', commit: { sha: stale }, status: { qualityGateStatus: 'ERROR' } }] },
  });
  const result = await main(['64'], { env: { SONARQUBE_CLI_TOKEN: TOKEN, GITHUB_TOKEN: 'ghp_test_token' }, fileValues: {}, ...mocks });
  assert.equal(result.report.analysis.status, 'STALE');
  assert.equal(result.report.verdict, 'UNVERIFIED');
  assert.equal(result.report.qualityGate.status, 'ERROR');
  assert.equal(result.report.qualityGate.scope, 'STALE_MR_RECORD');
  assert.ok(!mocks.calls.some(call => call.url.pathname.endsWith('/api/qualitygates/project_status')));
});

test('local MR ref is provisional and cannot authorize quality-gate attribution', async () => {
  const mocks = fetchSequence({}, { githubHead: null, localRef: HEAD });
  const result = await main(['64'], { env: { SONARQUBE_CLI_TOKEN: TOKEN, GITHUB_TOKEN: 'ghp_test_token' }, fileValues: {}, ...mocks });
  assert.equal(result.report.currentHead.verified, false);
  assert.equal(result.report.analysis.status, 'UNVERIFIED');
  assert.equal(result.report.verdict, 'UNVERIFIED');
  assert.match(result.report.analysis.limitation, /local refs are provisional/);
});

test('all pages use complete project/MR scope and component metadata for readable paths', async () => {
  const mocks = fetchSequence({ issuePages: {
    1: issuePayload(1, [{ severity: 'CRITICAL', rule: 'typescript:S123', component: `${SONAR_PROJECT_KEY}:src/a.ts`, line: 4, message: 'first issue' }], 2),
    2: { ...issuePayload(2, [{ severity: 'MAJOR', rule: 'typescript:S456', component: `${SONAR_PROJECT_KEY}:src/b.ts`, textRange: { startLine: 9 }, message: 'second issue' }], 2), components: [{ key: `${SONAR_PROJECT_KEY}:src/b.ts`, longName: 'src/b.ts' }] },
  } });
  const result = await main([String(iid)], { env: { SONARQUBE_CLI_TOKEN: TOKEN, GITHUB_TOKEN: 'ghp_test_token' }, fileValues: {}, ...mocks });
  assert.equal(result.report.issues.total, 2);
  assert.equal(result.report.issues.scope, 'MR_FILTERED !64 (revision freshness: VERIFIED)');
  assert.match(result.output, /src\/a\.ts:4 \| first issue/);
  assert.match(result.output, /src\/b\.ts:9 \| second issue/);
  assert.match(result.output, /src\/b\.ts:9 \| second issue/);
  const issueRequests = mocks.calls.filter(call => call.url.pathname.endsWith('/api/issues/search'));
  assert.equal(issueRequests.length, 2);
  for (const call of issueRequests) {
    assert.equal(call.url.searchParams.get('organization'), 'gymtracksaas');
    assert.equal(call.url.searchParams.get('componentKeys'), SONAR_PROJECT_KEY);
    assert.equal(call.url.searchParams.get('pullRequest'), '64');
    assert.equal(call.url.searchParams.get('ps'), '500');
  }
  assert.deepEqual(issueRequests.map(call => call.url.searchParams.get('p')), ['1', '2']);
  const scopedProject = mocks.calls.find(call => call.url.pathname.endsWith('/api/project_pull_requests/list'));
  assert.equal(scopedProject.url.searchParams.get('project'), SONAR_PROJECT_KEY);
  assert.ok(!mocks.calls.some(call => call.url.pathname.endsWith('/api/project_analyses/search')));
});

test('unsupported MR scope is explicit and never substitutes project-wide issues', async () => {
  const mocks = fetchSequence({ pullRequests: { pullRequests: [] } });
  const result = await main(['64'], { env: { SONARQUBE_CLI_TOKEN: TOKEN, GITHUB_TOKEN: 'ghp_test_token' }, fileValues: {}, ...mocks });
  assert.equal(result.report.analysis.status, 'MISSING');
  assert.equal(result.report.issues.total, null);
  assert.match(result.report.analysis.limitation, /no pull-request analysis record/);
  assert.ok(!mocks.calls.some(call => call.url.pathname.endsWith('/api/issues/search')));
});

test('GitHub API response for another target repository cannot establish authoritative PR scope', async () => {
  const mocks = fetchSequence({}, { githubHead: { ...github, base: { ...github.base, repo: { full_name: 'gymtracksaas/other' } } } });
  const result = await main(['64'], { env: { SONARQUBE_CLI_TOKEN: TOKEN, GITHUB_TOKEN: 'ghp_test_token' }, fileValues: {}, ...mocks });
  assert.equal(result.report.currentHead.verified, false);
  assert.equal(result.report.analysis.status, 'UNVERIFIED');
  assert.equal(result.report.verdict, 'UNVERIFIED');
  assert.match(result.report.analysis.limitation, /GitHub current pull request head could not be verified/);
});

test('documented issue 401/403 is an error and output contains no secrets or authorization headers', async () => {
  const mocks = fetchSequence({ issueStatus: 403 });
  const result = await main(['64'], { env: { SONARQUBE_TOKEN: TOKEN, SONARQUBE_ORG: 'gymtracksaas', GITHUB_TOKEN: 'ghp_test_token' }, fileValues: {}, ...mocks });
  assert.match(result.report.issues.error, /HTTP 403/);
  assert.ok(!result.output.includes(TOKEN));
  assert.ok(!result.output.includes('ghp_test_token'));
  assert.ok(!result.output.includes('Authorization'));
  const issueCalls = mocks.calls.filter(call => call.url.pathname.endsWith('/api/issues/search'));
  assert.deepEqual(issueCalls.map(call => call.options.headers.authorization), [undefined, `Bearer ${TOKEN}`]);
  assert.ok(mocks.calls.filter(call => call.url.hostname === 'sonarcloud.io' && !issueCalls.includes(call)).every(call => !call.options.headers.authorization));
});
