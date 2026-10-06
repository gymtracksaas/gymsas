import test from 'node:test';
import assert from 'node:assert/strict';
import {
  main, parseCredentialFile, resolveSonarCredential, SONAR_PROJECT_KEY,
} from './sonar-pr-status.mjs';

const TOKEN = 'sqp_test_do_not_print_abc123';
const HEAD = 'a'.repeat(40);
const iid = 64;
const pullRequests = { pullRequests: [{ key: '64', analysisDate: '2026-10-06T12:00:00+0000', commit: { sha: HEAD }, status: { qualityGateStatus: 'ERROR' } }] };
const analyses = { paging: { pageIndex: 1, pageSize: 100, total: 1 }, analyses: [{ key: 'analysis-current', date: '2026-10-06T12:01:00+0000', revision: HEAD }] };
const gitlab = { sha: HEAD };
const issuePayload = (page, issues, total = 1) => ({ paging: { pageIndex: page, pageSize: 1, total }, issues, components: [{ key: `${SONAR_PROJECT_KEY}:src/a.ts`, path: 'src/a.ts' }] });

function fetchSequence(routes, { gitlabHead = gitlab, localRef = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const parsed = new URL(url);
    calls.push({ url: parsed, options });
    if (parsed.hostname === 'gitlab.com') return gitlabHead ? response(200, gitlabHead) : response(404, {});
    if (parsed.pathname.endsWith('/api/project_pull_requests/list')) return response(200, routes.pullRequests ?? pullRequests);
    if (parsed.pathname.endsWith('/api/project_analyses/search')) return response(200, routes.analyses ?? analyses);
    if (parsed.pathname.endsWith('/api/qualitygates/project_status')) return response(routes.gateStatus ?? 200, routes.gate ?? { projectStatus: { status: 'OK' } });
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
  return main([String(iid)], { env: { SONARQUBE_CLI_TOKEN: TOKEN, SONARQUBE_CLI_ORG: 'trackgym101', GITLAB_API_TOKEN: 'glpat_test_token' }, fileValues: {}, ...mocks });
}

test('current documented MR and analysis shapes attribute the analysis gate to verified current head', async () => {
  const mocks = fetchSequence({});
  const result = await main([String(iid)], { env: { SONARQUBE_CLI_TOKEN: TOKEN, SONARQUBE_CLI_ORG: 'trackgym101', GITLAB_API_TOKEN: 'glpat_test_token' }, fileValues: {}, ...mocks });
  assert.equal(result.report.verdict, 'PASS');
  assert.equal(result.report.analysis.status, 'VERIFIED');
  assert.equal(result.report.qualityGate.scope, 'MATCHED_ANALYSIS');
  assert.ok(result.output.includes(HEAD));
  assert.equal(result.report.qualityGate.status, 'OK');
});

test('credential file parses data only, environment takes precedence, and aliases remain supported', () => {
  const values = parseCredentialFile('SONARQUBE_CLI_TOKEN="file-token"\nSONARQUBE_CLI_ORG=trackgym101\nexport SONARQUBE_ORG=legacy-org\n$(touch /tmp/nope)\n');
  assert.equal(values.SONARQUBE_CLI_TOKEN, 'file-token');
  assert.equal(values.SONARQUBE_ORG, 'legacy-org');
  assert.equal(resolveSonarCredential({ SONARQUBE_TOKEN: 'env-token' }, values).token, 'env-token');
  assert.equal(resolveSonarCredential({ SONARQUBE_ORG: 'env-org' }, values).org, 'env-org');
  assert.equal(resolveSonarCredential({}, values).token, 'file-token');
  assert.equal(resolveSonarCredential({}, { SONARQUBE_TOKEN: 'legacy-token', SONARQUBE_ORG: 'trackgym101' }).token, 'legacy-token');
});

test('missing credentials fail clearly without making requests', async () => {
  const result = await main(['64'], { env: {}, fileValues: {}, fetchImpl: async () => assert.fail('must not fetch') });
  assert.equal(result.exitCode, 2);
  assert.match(result.output, /missing authentication/);
});

for (const status of [401, 403]) test(`Sonar HTTP ${status} is clear and redacts authorization material`, async () => {
  const mocks = fetchSequence({});
  const originalFetch = mocks.fetchImpl;
  mocks.fetchImpl = async (url, options) => new URL(url).hostname === 'sonarcloud.io'
    ? response(status, { errors: [{ msg: `denied ${TOKEN}` }] })
    : originalFetch(url, options);
  const result = await main(['64'], { env: { SONARQUBE_CLI_TOKEN: TOKEN, GITLAB_API_TOKEN: 'glpat_test_token' }, fileValues: {}, ...mocks });
  assert.match(result.output, new RegExp(`HTTP ${status}`));
  assert.ok(!result.output.includes(TOKEN));
  assert.ok(!result.output.includes('Bearer'));
});

test('stale MR revision is shown as stale and unrelated green project history is never used', async () => {
  const stale = 'b'.repeat(40);
  const mocks = fetchSequence({
    pullRequests: { pullRequests: [{ key: '64', analysisDate: '2026-10-01T00:00:00+0000', commit: { sha: stale }, status: { qualityGateStatus: 'ERROR' } }] },
    analyses: { analyses: [{ key: 'newer-unrelated-green', date: '2026-10-06T14:00:00+0000', revision: 'c'.repeat(40) }, { key: 'historical', date: '2026-10-01T00:00:00+0000', revision: stale }] },
  });
  const result = await main(['64'], { env: { SONARQUBE_CLI_TOKEN: TOKEN, GITLAB_API_TOKEN: 'glpat_test_token' }, fileValues: {}, ...mocks });
  assert.equal(result.report.analysis.status, 'STALE');
  assert.equal(result.report.verdict, 'UNVERIFIED');
  assert.equal(result.report.qualityGate.status, 'ERROR');
  assert.equal(result.report.qualityGate.scope, 'STALE_MR_RECORD');
  assert.ok(!mocks.calls.some(call => call.url.pathname.endsWith('/api/qualitygates/project_status')));
});

test('local MR ref is provisional and cannot authorize quality-gate attribution', async () => {
  const mocks = fetchSequence({}, { gitlabHead: null, localRef: HEAD });
  const result = await main(['64'], { env: { SONARQUBE_CLI_TOKEN: TOKEN, GITLAB_API_TOKEN: 'glpat_test_token' }, fileValues: {}, ...mocks });
  assert.equal(result.report.currentHead.verified, false);
  assert.equal(result.report.analysis.status, 'UNVERIFIED');
  assert.equal(result.report.verdict, 'UNVERIFIED');
  assert.match(result.report.analysis.limitation, /local refs are provisional/);
});

test('all pages of MR-filtered issues are retrieved and rendered with file, line, rule and message', async () => {
  const result = await invoke({ issuePages: {
    1: issuePayload(1, [{ severity: 'CRITICAL', rule: 'typescript:S123', component: `${SONAR_PROJECT_KEY}:src/a.ts`, line: 4, message: 'first issue' }], 2),
    2: issuePayload(2, [{ severity: 'MAJOR', rule: 'typescript:S456', component: `${SONAR_PROJECT_KEY}:src/a.ts`, textRange: { startLine: 9 }, message: 'second issue' }], 2),
  } });
  assert.equal(result.report.issues.total, 2);
  assert.equal(result.report.issues.scope, 'MR_FILTERED !64 (revision freshness: VERIFIED)');
  assert.match(result.output, /src\/a\.ts:4 \| first issue/);
  assert.match(result.output, /src\/a\.ts:9 \| second issue/);
  const issueCalls = result.report.issues.items.length;
  assert.equal(issueCalls, 2);
});

test('unsupported MR scope is explicit and never substitutes project-wide issues', async () => {
  const mocks = fetchSequence({ pullRequests: { pullRequests: [] } });
  const result = await main(['64'], { env: { SONARQUBE_CLI_TOKEN: TOKEN, GITLAB_API_TOKEN: 'glpat_test_token' }, fileValues: {}, ...mocks });
  assert.equal(result.report.analysis.status, 'MISSING');
  assert.equal(result.report.issues.total, null);
  assert.match(result.report.analysis.limitation, /no pull-request analysis record/);
  assert.ok(!mocks.calls.some(call => call.url.pathname.endsWith('/api/issues/search')));
});

test('documented issue 401/403 is an error and output contains no secrets or authorization headers', async () => {
  const mocks = fetchSequence({ issueStatus: 403 });
  const result = await main(['64'], { env: { SONARQUBE_TOKEN: TOKEN, SONARQUBE_ORG: 'trackgym101', GITLAB_API_TOKEN: 'glpat_test_token' }, fileValues: {}, ...mocks });
  assert.match(result.report.issues.error, /HTTP 403/);
  assert.ok(!result.output.includes(TOKEN));
  assert.ok(!result.output.includes('glpat_test_token'));
  assert.ok(!result.output.includes('Authorization'));
  assert.ok(mocks.calls.filter(call => call.url.hostname === 'sonarcloud.io').every(call => call.options.headers.authorization === `Bearer ${TOKEN}`));
});
