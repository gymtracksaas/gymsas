import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SONAR_PROJECT_KEY,
  UNVERIFIED,
  buildChildEnv,
  buildJsonPayload,
  buildReport,
  decideOutcome,
  extractJson,
  formatTextReport,
  main,
  normalizeQualityGate,
  parseArgs,
  readNewCodeDuplication,
  redact,
  resolveSonarCredential,
  resolveComponentPath,
  selectAnalysisForHead,
  summarizeNewCodeIssues,
} from './sonar-pr-status.mjs';

// Fixture-only credential. It must never reach stdout or argv.
const TOKEN = 'sqp_fixture_0f1e2d3c4b5a_secret_value';
const GITLAB_TOKEN = 'glpat-fixture-1a2b3c4d5e6f';
const CLI_PREAMBLE = '     Using project key: trackgym101_gymsas\n';
const MR_HEAD_SHA = 'aa11bb22cc33dd44ee55ff6677889900aabbccdd';
const ANALYZED_HEAD_SHA = 'bb22cc33dd44ee55ff6677889900aabbccddeeff';

// Recorded from the live SonarQube Cloud project on 2026-10-06: the only
// branch with analyses is main, last analyzed 2026-09-28.
const MAIN_REVISION = '29babd297032896ab84c34c31721219a64e5f37e';
const STALE_REVISION = 'f98a1428654992a5b2cd7ef025328e3b18b01fcc';

const ANALYSES_WITH_MAIN_ONLY = {
  paging: { pageIndex: 1, pageSize: 100, total: 2 },
  analyses: [
    {
      key: '22ef603b-97a5-452c-ade8-7634314865d5',
      date: '2026-09-28T20:26:18+0000',
      events: [
        { key: 'AaDpsrhXbGnlSWp8Pcox', category: 'VERSION', name: 'not provided' },
        {
          key: 'AaDpsrhUbGnlSWp8Pcow',
          category: 'QUALITY_GATE',
          name: 'Red (was Green)',
          description: 'Security Rating on New Code > 1',
        },
        { key: 'AaDpsrhUbGnlSWp8Pcov', category: 'QUALITY_PROFILE', name: "Use 'Sonar way core' (shell)" },
      ],
      projectVersion: 'not provided',
      manualNewCodePeriodBaseline: false,
      revision: MAIN_REVISION,
    },
    {
      key: '11ee603b-97a5-452c-ade8-7634314865d5',
      date: '2026-09-26T17:19:39+0000',
      events: [],
      projectVersion: 'not provided',
      manualNewCodePeriodBaseline: false,
      revision: STALE_REVISION,
    },
  ],
};

const ANALYSES_WITH_MR_HEAD = {
  paging: { pageIndex: 1, pageSize: 100, total: 2 },
  analyses: [
    {
      key: '99ef603b-97a5-452c-ade8-7634314865d5',
      date: '2026-10-06T09:00:00+0000',
      events: [],
      projectVersion: 'not provided',
      manualNewCodePeriodBaseline: false,
      revision: ANALYZED_HEAD_SHA,
    },
    {
      key: '22ef603b-97a5-452c-ade8-7634314865d5',
      date: '2026-09-28T20:26:18+0000',
      events: [],
      projectVersion: 'not provided',
      manualNewCodePeriodBaseline: false,
      revision: MAIN_REVISION,
    },
  ],
};

const ANALYSES_EMPTY = { paging: { pageIndex: 1, pageSize: 100, total: 0 }, analyses: [] };

const GATE_OK = {
  qualityGate: { status: 'OK', project: SONAR_PROJECT_KEY, pullRequest: '61', conditions: [] },
};

const GATE_OK_WITH_CONDITIONS = {
  qualityGate: {
    status: 'OK',
    project: SONAR_PROJECT_KEY,
    pullRequest: '61',
    conditions: [
      {
        metric: 'new_security_rating',
        metricName: 'Security Rating on New Code',
        metricType: 'RATING',
        status: 'OK',
        comparator: 'GT',
        threshold: '1',
        formattedThreshold: 'A',
        actualValue: '1',
        formattedActualValue: 'A',
      },
    ],
  },
};

const GATE_ERROR = {
  qualityGate: {
    status: 'ERROR',
    project: SONAR_PROJECT_KEY,
    pullRequest: '61',
    conditions: [
      {
        metric: 'new_security_rating',
        metricName: 'Security Rating on New Code',
        metricType: 'RATING',
        status: 'ERROR',
        comparator: 'GT',
        threshold: '1',
        formattedThreshold: 'A',
        actualValue: '2',
        formattedActualValue: 'B',
      },
    ],
  },
};

const MEASURES = {
  component: {
    id: 'AaDeuqmstD7Bd_4xa2T_',
    key: SONAR_PROJECT_KEY,
    name: 'gymsas',
    qualifier: 'TRK',
    measures: [
      { metric: 'new_security_rating', periods: [{ index: 1, value: '2.0', bestValue: false }] },
      { metric: 'new_duplicated_lines_density', periods: [{ index: 1, value: '1.5', bestValue: true }] },
    ],
  },
};

// Issue item and components entries use the field names returned by the live
// Web API; file paths live in components[], keyed by issue.component.
const ISSUES_WITH_FINDING = {
  total: 1,
  p: 1,
  ps: 500,
  paging: { pageIndex: 1, pageSize: 500, total: 1 },
  effortTotal: 15,
  debtTotal: 15,
  issues: [
    {
      key: 'AaDpsrdSbGnlSWp8Pcoo',
      rule: 'javascript:S4036',
      severity: 'MINOR',
      component: `${SONAR_PROJECT_KEY}:scripts/ci/install-node.sh`,
      project: SONAR_PROJECT_KEY,
      line: 48,
      hash: '2b5f7a87451b81edcaa3260fefd4245c',
      textRange: { startLine: 48, endLine: 48, startOffset: 39, endOffset: 44 },
      flows: [],
      status: 'OPEN',
      message: 'Make sure the "PATH" variable only contains absolute paths.',
      effort: '15min',
      debt: '15min',
      author: 'fixture@example.invalid',
      tags: [],
      creationDate: '2026-09-28T20:26:18+0000',
      updateDate: '2026-09-28T20:26:18+0000',
      type: 'CODE_SMELL',
      organization: 'trackgym101',
      cleanCodeAttribute: 'CLEAR',
      cleanCodeAttributeCategory: 'ADAPTABLE',
      impacts: [],
      issueStatus: 'OPEN',
      projectName: 'gymsas',
    },
  ],
  components: [
    {
      organization: 'trackgym101',
      key: `${SONAR_PROJECT_KEY}:scripts/ci/install-node.sh`,
      uuid: 'AaDpsq7QbGnlSWp8Pcog',
      enabled: true,
      qualifier: 'FIL',
      name: 'install-node.sh',
      longName: 'scripts/ci/install-node.sh',
      path: 'scripts/ci/install-node.sh',
    },
  ],
  organizations: [],
  facets: [],
};

const ISSUES_EMPTY = { total: 0, p: 1, ps: 500, paging: { pageIndex: 1, pageSize: 500, total: 0 }, issues: [], components: [] };

function json(value) {
  return { status: 0, stdout: JSON.stringify(value), stderr: '' };
}

// Replays recorded responses. No network, no real SonarQube, no real git.
function makeRunner({ analyses, gate, measures, issues, gitSha = null, failWith = null }) {
  const calls = [];

  const runner = (command, args, options = {}) => {
    calls.push({ command, args: [...args], env: options.env ?? {} });

    if (command === 'git') {
      if (!gitSha) return { status: 1, stdout: '', stderr: '' };
      return { status: 0, stdout: `${gitSha}\n`, stderr: '' };
    }

    if (failWith) return { status: 1, stdout: '', stderr: failWith };

    const endpoint = args[2] ?? '';
    if (args[0] === 'qg') return json(gate);
    if (args[0] === 'list') return { status: 0, stdout: CLI_PREAMBLE + JSON.stringify(issues), stderr: '' };
    if (endpoint.startsWith('/api/project_analyses/search')) return json(analyses);
    if (endpoint.startsWith('/api/measures/component')) return json(measures);
    return { status: 1, stdout: '', stderr: `unexpected fixture request: ${args.join(' ')}` };
  };

  runner.calls = calls;
  return runner;
}

function baseEnv(overrides = {}) {
  return {
    SONARQUBE_CLI_TOKEN: TOKEN,
    SONARQUBE_CLI_ORG: 'trackgym101',
    GITLAB_API_TOKEN: GITLAB_TOKEN,
    ...overrides,
  };
}

// No GitLab token and no local mirror ref: nothing can supply the MR head.
function envWithoutGitLab(overrides = {}) {
  return { SONARQUBE_CLI_TOKEN: TOKEN, SONARQUBE_CLI_ORG: 'trackgym101', ...overrides };
}

function gitLabFetch(sha = ANALYZED_HEAD_SHA) {
  return async () => ({ ok: true, status: 200, json: async () => ({ iid: 61, sha }) });
}

// Everything goes through main() so the argument gate, the error path and the
// exit-code mapping are all covered by the same call the CLI uses.
async function runWith(runner, { env = baseEnv(), fetchImpl = undefined, argv = ['61', '--json'] } = {}) {
  return main(argv, {
    env: { SONAR_BIN: 'sonar', GIT_BIN: 'git', ...env },
    runner,
    fetchImpl,
  });
}

// ── argument handling ───────────────────────────────────────────────────────

test('accepts only a single positive integer IID, with optional --json', () => {
  assert.deepEqual(parseArgs(['61']), { iid: 61, json: false });
  assert.deepEqual(parseArgs(['61', '--json']), { iid: 61, json: true });
  assert.equal(parseArgs(['1']).iid, 1);
});

test('rejects every invalid IID and any extra argument', () => {
  for (const argv of [['0'], ['-1'], ['-61'], ['61.0'], ['abc'], ['6 1'], ['']]) {
    assert.throws(() => parseArgs(argv), /positive integer|unknown option|extra argument|required/i, `expected rejection for ${JSON.stringify(argv)}`);
  }
  assert.throws(() => parseArgs([]), /required/);
  assert.throws(() => parseArgs(['61', '62']), /extra argument/);
  assert.throws(() => parseArgs(['61', '--json', '--json']), /twice/);
  assert.throws(() => parseArgs(['61', '--verbose']), /unknown option/);
});

test('invalid input exits 2 through main without touching SonarQube', async () => {
  for (const argv of [['0'], ['abc'], ['61', '62'], []]) {
    const result = await main(argv, { env: baseEnv() });
    assert.equal(result.exitCode, 2, `expected exit 2 for ${JSON.stringify(argv)}`);
    assert.equal(result.report, undefined);
  }
});

// ── decision logic ──────────────────────────────────────────────────────────

test('revision-matched gate pass exits 0', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_WITH_MR_HEAD,
    gate: GATE_OK_WITH_CONDITIONS,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
  });

  const result = await runWith(runner, { fetchImpl: gitLabFetch() });

  assert.equal(result.exitCode, 0);
  assert.equal(result.report.verdict, 'PASS');
  assert.equal(result.report.revisionVerified, true);
  assert.equal(result.report.analyzedRevision.sha, ANALYZED_HEAD_SHA);
  assert.equal(result.report.analyzedRevision.status, 'MATCHED');
  assert.equal(result.report.qualityGate.status, 'OK');
  assert.equal(result.report.qualityGate.attributedToMergeRequestHead, true);
  assert.equal(result.report.expectedHead.source, 'gitlab-api');
  assert.equal(result.report.expectedHead.authoritative, true);
  assert.equal(result.report.newCodeDuplication.percent, '1.5');
  assert.equal(result.report.newCodeDuplication.status, 'REPORTED');
});

test('project-level gate, issues and duplication stay project context without scope attribution', async () => {
  const projectGate = { qualityGate: { status: 'OK', project: SONAR_PROJECT_KEY, conditions: [] } };
  const runner = makeRunner({
    analyses: ANALYSES_WITH_MR_HEAD,
    gate: projectGate,
    measures: MEASURES,
    issues: ISSUES_WITH_FINDING,
  });
  const result = await runWith(runner, { fetchImpl: gitLabFetch() });
  assert.equal(result.exitCode, 2);
  assert.equal(result.report.verdict, UNVERIFIED);
  assert.equal(result.report.qualityGate.attributedToMergeRequestHead, false);
  assert.equal(result.report.newCodeFindings.status, 'PROJECT_CONTEXT');
  assert.equal(result.report.newCodeFindings.total, 1);
  assert.equal(result.report.newCodeDuplication.status, 'PROJECT_CONTEXT');
  assert.equal(result.report.newCodeDuplication.percent, '1.5');
});

test('an explicitly scoped quality gate error remains a failure', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_WITH_MR_HEAD,
    gate: GATE_ERROR,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
  });
  const result = await runWith(runner, { fetchImpl: gitLabFetch() });
  assert.equal(result.exitCode, 1);
  assert.equal(result.report.verdict, 'FAIL');
});

test('revision-matched gate fail exits 1', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_WITH_MR_HEAD,
    gate: GATE_ERROR,
    measures: MEASURES,
    issues: ISSUES_WITH_FINDING,
  });

  const result = await runWith(runner, { fetchImpl: gitLabFetch() });

  assert.equal(result.exitCode, 1);
  assert.equal(result.report.verdict, 'FAIL');
  assert.equal(result.report.revisionVerified, true);
  assert.equal(result.report.qualityGate.status, 'ERROR');
  assert.deepEqual(result.report.qualityGate.failingConditions, [
    { metric: 'new_security_rating', actualValue: '2', threshold: '1' },
  ]);
});

test('new-code findings report rule, severity, file, line and message', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_WITH_MR_HEAD,
    gate: GATE_OK_WITH_CONDITIONS,
    measures: MEASURES,
    issues: ISSUES_WITH_FINDING,
  });

  const result = await runWith(runner, { fetchImpl: gitLabFetch() });

  assert.equal(result.report.newCodeFindings.total, 1);
  assert.equal(result.report.newCodeFindings.status, 'REPORTED');
  assert.deepEqual(result.report.newCodeFindings.items, [
    {
      rule: 'javascript:S4036',
      severity: 'MINOR',
      file: 'scripts/ci/install-node.sh',
      line: 48,
      message: 'Make sure the "PATH" variable only contains absolute paths.',
    },
  ]);
  assert.match(result.output, /MINOR javascript:S4036 scripts\/ci\/install-node\.sh:48/);
});

// The gate answers OK for a pull request that was never analyzed. That must
// not become a pass.
test('stale revision only is UNVERIFIED and exits 2, never a pass', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_WITH_MAIN_ONLY,
    gate: GATE_OK,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
  });

  const result = await runWith(runner, { fetchImpl: gitLabFetch() });

  assert.equal(result.exitCode, 2);
  assert.equal(result.report.verdict, UNVERIFIED);
  assert.equal(result.report.revisionVerified, false);
  assert.equal(result.report.analyzedRevision.sha, null);
  assert.equal(result.report.analyzedRevision.status, UNVERIFIED);
  assert.equal(result.report.qualityGate.status, 'OK');
  assert.equal(result.report.qualityGate.attributedToMergeRequestHead, false);
  // No timestamp heuristic: the recent analysis is named only as unrelated context.
  assert.equal(result.report.newCodeFindings.status, UNVERIFIED);
  assert.equal(result.report.newCodeDuplication.status, UNVERIFIED);
  assert.equal(result.report.newCodeDuplication.percent, '1.5');
  assert.ok(result.report.warnings.some((warning) => warning.includes('placeholder, not a pass')));
  assert.ok(result.report.warnings.some((warning) => warning.includes('not the merge request head')));
});

test('no analysis for the PR at all is UNVERIFIED and exits 2', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_EMPTY,
    gate: GATE_OK,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
  });

  const result = await runWith(runner, { fetchImpl: gitLabFetch() });

  assert.equal(result.exitCode, 2);
  assert.equal(result.report.verdict, UNVERIFIED);
  assert.equal(result.report.analyzedRevision.sha, null);
  assert.ok(result.report.reasons.some((reason) => reason.includes('no recorded analysis for this project')));
});

test('stale revision against a matched gate failure is still UNVERIFIED, not FAIL', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_WITH_MAIN_ONLY,
    gate: GATE_ERROR,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
  });

  const result = await runWith(runner, { fetchImpl: gitLabFetch() });

  assert.equal(result.exitCode, 2);
  assert.equal(result.report.verdict, UNVERIFIED);
  assert.equal(result.report.qualityGate.status, 'ERROR');
});

test('unknown expected head is UNVERIFIED even when an analysis exists', () => {
  const decision = decideOutcome({
    expectedHead: { sha: null, source: 'unverified', note: 'nothing available' },
    selection: selectAnalysisForHead(ANALYSES_WITH_MR_HEAD, null),
    gate: normalizeQualityGate(GATE_OK_WITH_CONDITIONS, 61),
  });

  assert.equal(decision.exitCode, 2);
  assert.equal(decision.verdict, UNVERIFIED);
  assert.equal(decision.revisionVerified, false);
});

test('analysis matching is exact and case-insensitive, never positional', () => {
  const uppercase = selectAnalysisForHead(
    { analyses: [{ revision: ANALYZED_HEAD_SHA.toUpperCase(), date: '2026-10-06T09:00:00+0000' }] },
    ANALYZED_HEAD_SHA.toLowerCase(),
  );
  assert.equal(uppercase.matched.revision, ANALYZED_HEAD_SHA);

  const prefixOnly = selectAnalysisForHead(
    { analyses: [{ revision: ANALYZED_HEAD_SHA.slice(0, 12), date: '2026-10-06T09:00:00+0000' }] },
    ANALYZED_HEAD_SHA,
  );
  assert.equal(prefixOnly.matched, null);
  assert.match(prefixOnly.reason, /no recorded analysis has a revision equal/);
});

// ── expected head resolution ────────────────────────────────────────────────

test('a local mirror of the merge request ref is used but labelled non-authoritative', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_WITH_MR_HEAD,
    gate: GATE_OK_WITH_CONDITIONS,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
    gitSha: ANALYZED_HEAD_SHA.toUpperCase(),
  });

  const result = await runWith(runner, { env: envWithoutGitLab() });

  assert.equal(result.exitCode, 2);
  assert.equal(result.report.verdict, UNVERIFIED);
  assert.equal(result.report.expectedHead.source, 'local-mr-ref-mirror');
  assert.equal(result.report.expectedHead.authoritative, false);
  assert.match(result.report.expectedHead.note, /not the live merge request head/);
  assert.ok(runner.calls.some((call) => call.command === 'git'
    && call.args.includes('refs/remotes/origin/merge-requests/61/head')));
});

test('a GitLab API failure cannot turn a stale local MR head into pass evidence', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_WITH_MR_HEAD,
    gate: GATE_OK_WITH_CONDITIONS,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
    gitSha: ANALYZED_HEAD_SHA,
  });
  const result = await runWith(runner, {
    env: baseEnv(),
    fetchImpl: async () => { throw new Error('GitLab unavailable'); },
  });
  assert.equal(result.exitCode, 2);
  assert.equal(result.report.expectedHead.source, 'local-mr-ref-mirror');
  assert.equal(result.report.expectedHead.authoritative, false);
  assert.equal(result.report.verdict, UNVERIFIED);
});

test('the GitLab API head wins over the local mirror when both are available', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_WITH_MR_HEAD,
    gate: GATE_OK_WITH_CONDITIONS,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
    gitSha: MAIN_REVISION,
  });

  const result = await runWith(runner, {
    env: baseEnv(),
    fetchImpl: gitLabFetch(),
  });

  assert.equal(result.report.expectedHead.source, 'gitlab-api');
  assert.equal(result.exitCode, 0);
});

test('no head source at all leaves the expected head UNVERIFIED and exits 2', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_WITH_MR_HEAD,
    gate: GATE_OK_WITH_CONDITIONS,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
  });

  const result = await runWith(runner, { env: envWithoutGitLab() });

  assert.equal(result.exitCode, 2);
  assert.equal(result.report.expectedHead.sha, null);
  assert.equal(result.report.expectedHead.source, 'unverified');
  assert.equal(result.report.analyzedRevision.sha, null);
});

// ── authentication ──────────────────────────────────────────────────────────

test('missing authentication exits 2 with a clear message and no SonarQube call', async () => {
  const runner = makeRunner({ analyses: ANALYSES_EMPTY, gate: GATE_OK, measures: MEASURES, issues: ISSUES_EMPTY });

  const result = await runWith(runner, { env: {} });

  assert.equal(result.exitCode, 2);
  assert.match(result.output, /no SonarQube credential is available/);
  assert.match(result.output, /SONARQUBE_CLI_TOKEN/);
  assert.equal(runner.calls.length, 0);
});

test('denied authentication exits 2 and reports the credential source', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_EMPTY,
    gate: GATE_OK,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
    failWith: '❌ Access denied (HTTP 403). Check that the supplied token and organization are valid.',
  });

  const result = await runWith(runner, { fetchImpl: gitLabFetch() });

  assert.equal(result.exitCode, 2);
  assert.match(result.output, /Access denied \(HTTP 403\)/);
  assert.match(result.output, /credential source     SONARQUBE_CLI_TOKEN/);
  assert.match(result.output, /verdict               UNVERIFIED \(exit 2\)/);
});

test('both documented variable pairs are accepted and the source is named', () => {
  const canonical = resolveSonarCredential({ SONARQUBE_CLI_TOKEN: TOKEN, SONARQUBE_CLI_ORG: 'trackgym101' });
  assert.equal(canonical.tokenSource, 'SONARQUBE_CLI_TOKEN');
  assert.equal(canonical.orgSource, 'SONARQUBE_CLI_ORG');

  const legacy = resolveSonarCredential({ SONARQUBE_TOKEN: TOKEN, SONARQUBE_ORG: 'trackgym101' });
  assert.equal(legacy.tokenSource, 'SONARQUBE_TOKEN (legacy alias)');
  assert.equal(legacy.orgSource, 'SONARQUBE_ORG (legacy alias)');

  const canonicalWins = resolveSonarCredential({
    SONARQUBE_CLI_TOKEN: TOKEN, SONARQUBE_CLI_ORG: 'trackgym101', SONARQUBE_TOKEN: 'other', SONARQUBE_ORG: 'other',
  });
  assert.equal(canonicalWins.tokenSource, 'SONARQUBE_CLI_TOKEN');

  assert.equal(resolveSonarCredential({}).token, null);
});

test('the CLI sees only the canonical variable pair in its environment', () => {
  const childEnv = buildChildEnv(
    { SONARQUBE_TOKEN: TOKEN, SONARQUBE_ORG: 'trackgym101', PATH: '/usr/bin' },
    { token: TOKEN, org: 'trackgym101' },
  );

  assert.equal(childEnv.SONARQUBE_CLI_TOKEN, TOKEN);
  assert.equal(childEnv.SONARQUBE_CLI_ORG, 'trackgym101');
  assert.equal(childEnv.SONARQUBE_TOKEN, undefined);
  assert.equal(childEnv.SONARQUBE_ORG, undefined);
});

// ── redaction ───────────────────────────────────────────────────────────────

test('a token echoed back in an error is redacted from the output', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_EMPTY,
    gate: GATE_OK,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
    failWith: `authentication failed for token ${TOKEN} on org trackgym101`,
  });

  const result = await runWith(runner, { fetchImpl: gitLabFetch() });

  assert.equal(result.exitCode, 2);
  assert.ok(!result.output.includes(TOKEN));
  assert.match(result.output, /\[REDACTED\]/);
});

test('credentialed URLs and secret-looking query values are redacted', () => {
  const text = `requesting https://user:${TOKEN}@gitlab.com/api/v4 and https://sonarcloud.io/x?private_token=${TOKEN}`;
  const output = redact(text, [TOKEN]);

  assert.ok(!output.includes(TOKEN));
  assert.match(output, /https:\/\/\[REDACTED\]:\[REDACTED\]@gitlab\.com/);
  assert.match(output, /private_token=\[REDACTED\]/);
});

test('no output of any scenario contains the token, and no argv ever does', async () => {
  const scenarios = [
    makeRunner({ analyses: ANALYSES_WITH_MR_HEAD, gate: GATE_OK_WITH_CONDITIONS, measures: MEASURES, issues: ISSUES_EMPTY }),
    makeRunner({ analyses: ANALYSES_WITH_MAIN_ONLY, gate: GATE_OK, measures: MEASURES, issues: ISSUES_EMPTY }),
    makeRunner({ analyses: ANALYSES_EMPTY, gate: GATE_ERROR, measures: MEASURES, issues: ISSUES_WITH_FINDING }),
    makeRunner({
      analyses: ANALYSES_EMPTY,
      gate: GATE_OK,
      measures: MEASURES,
      issues: ISSUES_EMPTY,
      failWith: `denied: ${TOKEN}`,
    }),
  ];

  for (const runner of scenarios) {
    const result = await runWith(runner, { fetchImpl: gitLabFetch() });
    const rendered = `${result.output}\n${JSON.stringify(result.report ?? {})}`;

    assert.ok(!rendered.includes(TOKEN), 'token leaked into rendered output');
    assert.ok(!JSON.stringify(result.report ?? {}).includes(TOKEN), 'token leaked into the JSON report');

    for (const call of runner.calls) {
      assert.ok(!call.args.includes(TOKEN), 'token passed through argv');
      assert.ok(!call.args.join(' ').includes(TOKEN), 'token present in joined argv');
    }
  }
});

test('argv stays credential free even when the environment carries the token', async () => {
  const runner = makeRunner({ analyses: ANALYSES_EMPTY, gate: GATE_OK, measures: MEASURES, issues: ISSUES_EMPTY });

  await runWith(runner, { fetchImpl: gitLabFetch() });

  for (const call of runner.calls) {
    assert.deepEqual(
      call.args.filter((arg) => /snp_|sqp_/.test(arg)),
      [],
      `credential-shaped argument in ${call.command} ${call.args.join(' ')}`,
    );
    if (call.env.SONARQUBE_CLI_TOKEN) assert.equal(call.env.SONARQUBE_CLI_TOKEN, TOKEN);
  }
});

// ── output shaping ──────────────────────────────────────────────────────────

test('CLI preamble before the JSON body is tolerated', () => {
  const payload = extractJson(`${CLI_PREAMBLE}{"total":0,"issues":[{"line":1},{"line":2}],"trailing":"ignored"}`);
  assert.equal(payload.total, 0);
  assert.equal(payload.issues.length, 2);
  assert.equal(payload.trailing, 'ignored');
});

test('new-code duplication reads periods by index, not position', () => {
  assert.equal(readNewCodeDuplication(MEASURES), '1.5');
  assert.equal(
    readNewCodeDuplication({ component: { measures: [{ metric: 'new_duplicated_lines_density', periods: [{ index: 2, value: '9.9' }, { index: 1, value: '0.0' }] }] } }),
    '0.0',
  );
  assert.equal(readNewCodeDuplication({ component: { measures: [] } }), null);
  assert.equal(readNewCodeDuplication({}), null);
});

test('component paths resolve from components[] and fall back to the key prefix', () => {
  const byKey = new Map(ISSUES_WITH_FINDING.components.map((entry) => [entry.key, entry]));
  assert.equal(resolveComponentPath(`${SONAR_PROJECT_KEY}:scripts/ci/install-node.sh`, byKey, SONAR_PROJECT_KEY), 'scripts/ci/install-node.sh');
  assert.equal(resolveComponentPath(`${SONAR_PROJECT_KEY}:scripts/unknown.sh`, byKey, SONAR_PROJECT_KEY), 'scripts/unknown.sh');
  assert.equal(resolveComponentPath(null, byKey, SONAR_PROJECT_KEY), null);
});

test('summarising issues tolerates an absent line and a null payload', () => {
  const summaries = summarizeNewCodeIssues(
    { issues: [{ rule: 'shell:S1234', severity: 'INFO', component: null, textRange: { startLine: 7 } }] },
    SONAR_PROJECT_KEY,
  );
  assert.deepEqual(summaries, [{ rule: 'shell:S1234', severity: 'INFO', file: null, line: 7, message: null }]);
  assert.deepEqual(summarizeNewCodeIssues(undefined, SONAR_PROJECT_KEY), []);
});

test('the text report states every required field and the analysis link', async () => {
  const runner = makeRunner({
    analyses: ANALYSES_WITH_MR_HEAD,
    gate: GATE_ERROR,
    measures: MEASURES,
    issues: ISSUES_WITH_FINDING,
  });

  const result = await runWith(runner, { fetchImpl: gitLabFetch() });

  assert.match(result.output, /merge request iid|organization\/project/);
  assert.match(result.output, /expected head SHA/);
  assert.match(result.output, /analyzed revision/);
  assert.match(result.output, /quality gate          ERROR/);
  assert.match(result.output, /new-code duplication  1\.5 \(REPORTED\)/);
  assert.match(result.output, /analysis link         https:\/\/sonarcloud\.io\/summary\/new_code\?id=trackgym101_gymsas/);
  assert.match(result.output, /verdict               FAIL \(exit 1\)/);
});

test('--json always yields one JSON object, including on failure', async () => {
  const success = await runWith(makeRunner({
    analyses: ANALYSES_WITH_MR_HEAD,
    gate: GATE_OK_WITH_CONDITIONS,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
  }), { fetchImpl: gitLabFetch() });

  const good = buildJsonPayload(success);
  assert.equal(good.exitCode, 0);
  assert.equal(good.verdict, 'PASS');
  assert.ok(!JSON.stringify(good).includes(TOKEN));

  const invalid = await main(['0', '--json'], { env: baseEnv() });
  const bad = buildJsonPayload(invalid);
  assert.equal(bad.verdict, UNVERIFIED);
  assert.equal(bad.revisionVerified, false);
  assert.equal(bad.exitCode, 2);
  assert.match(bad.error, /positive integer/);

  const denied = await runWith(makeRunner({
    analyses: ANALYSES_EMPTY,
    gate: GATE_OK,
    measures: MEASURES,
    issues: ISSUES_EMPTY,
    failWith: `denied: ${TOKEN}`,
  }), { fetchImpl: gitLabFetch() });
  const deniedPayload = buildJsonPayload(denied);
  assert.ok(!JSON.stringify(deniedPayload).includes(TOKEN), 'token leaked into the JSON payload');
  assert.deepEqual(JSON.parse(JSON.stringify(deniedPayload)), deniedPayload);
});

test('buildReport is pure and JSON-serialisable', () => {
  const report = buildReport({
    iid: 61,
    credential: { tokenSource: 'SONARQUBE_CLI_TOKEN' },
    expectedHead: { sha: ANALYZED_HEAD_SHA, source: 'gitlab-api', authoritative: true, note: 'n/a' },
    selection: selectAnalysisForHead(ANALYSES_WITH_MR_HEAD, ANALYZED_HEAD_SHA),
    gate: normalizeQualityGate(GATE_OK_WITH_CONDITIONS, 61),
    findings: [],
    duplicationPercent: '0.0',
  });

  assert.equal(report.exitCode, 0);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
  assert.equal(formatTextReport(report).includes(TOKEN), false);
});
