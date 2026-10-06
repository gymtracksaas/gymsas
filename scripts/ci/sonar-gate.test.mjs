import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EXIT,
  POLL_DEFAULTS_FOR_TEST,
  VERDICT,
  analysesPath,
  collectWarnings,
  decideOutcome,
  emit,
  normalizeProjectStatus,
  projectStatusPath,
  runGate,
  waitForMatchingAnalysis,
} from './sonar-gate.mjs';

// Fixtures below are shaped exactly like the confirmed live responses. Nothing
// here reaches the network and no fixture carries a real credential.

const HEAD = 'eaf8fd5d50dccb71392829351ef068cef2090569';
const OLD_REVISION = '29babd297032896ab84c34c31721219a64e5f37e';
const ANALYSIS_KEY = '0f6a2b1c-4d5e-4f70-8a91-2b3c4d5e6f70';
const TOKEN = 'squ_readonly_fixture_token_value_0123456789';

function analysis(revision, date = '2026-09-28T20:26:18+0000') {
  return {
    key: ANALYSIS_KEY,
    date,
    events: [{ name: 'start', category: 'QUALITY_PROFILE' }],
    projectVersion: 'not provided',
    manualNewCodePeriodBaseline: false,
    revision,
  };
}

function analysesPayload(entries) {
  return { paging: { pageIndex: 1, pageSize: 100, total: entries.length }, analyses: entries };
}

function projectStatus(status, conditions = [], overrides = {}) {
  return {
    projectStatus: {
      status,
      analysisId: ANALYSIS_KEY,
      pullRequest: '63',
      conditions,
      periods: [{ index: 1, mode: 'post_version' }],
      ignoredConditions: false,
      ...overrides,
    },
  };
}

const GATE_CONDITIONS = [
  {
    status: 'OK',
    metricKey: 'new_security_rating',
    comparator: 'GT',
    periodIndex: 1,
    errorThreshold: '1',
    actualValue: '1',
  },
  {
    status: 'ERROR',
    metricKey: 'new_reliability_rating',
    comparator: 'GT',
    periodIndex: 1,
    errorThreshold: '1',
    actualValue: '3',
  },
];

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

function httpError(status) {
  return { ok: false, status, json: async () => ({}) };
}

// A scripted fetch replays recorded responses. The last entry repeats, so an
// "only the old revision is on record" run stays on that answer forever.
function scriptedFetch(entries, urls = []) {
  const queue = [...entries];
  const fetchImpl = async (url, init) => {
    urls.push({ url, authorization: init?.headers?.authorization ?? null });
    const next = queue.length > 1 ? queue.shift() : queue[0];
    return next(url);
  };
  return { fetchImpl, urls };
}

function fakeClock() {
  let value = 0;
  return {
    now: () => value,
    wait: async (ms) => {
      value += ms;
    },
  };
}

function env(overrides = {}) {
  return {
    CI_COMMIT_SHA: HEAD,
    CI_MERGE_REQUEST_IID: '63',
    SONARQUBE_CLI_TOKEN: TOKEN,
    SONARQUBE_CLI_ORG: 'trackgym101',
    ...overrides,
  };
}

// Every run gets an injected clock unless a test wants the real one, so the
// whole suite finishes instantly instead of sleeping through the 10-minute gate.
function options(fetchImpl, overrides = {}) {
  const clock = overrides.now ? null : fakeClock();
  return {
    env: env(),
    fetchImpl,
    deadlineMs: 100_000,
    intervalMs: 25_000,
    requestBudget: 8,
    requestTimeoutMs: 1000,
    now: clock?.now,
    wait: clock?.wait,
    ...overrides,
  };
}

function capture() {
  const written = { out: '', err: '' };
  return {
    written,
    stdout: { write: (text) => { written.out += text; } },
    stderr: { write: (text) => { written.err += text; } },
  };
}

// ── decision table ──────────────────────────────────────────────────────────

test('revision-matched analysis with a passing quality gate passes', async () => {
  const { fetchImpl, urls } = scriptedFetch([
    () => jsonResponse(analysesPayload([analysis(HEAD)])),
    () => jsonResponse(projectStatus('OK', GATE_CONDITIONS)),
  ]);

  const report = await runGate(options(fetchImpl));

  assert.equal(report.exitCode, EXIT.PASS);
  assert.equal(report.verdict, VERDICT.PASS);
  assert.match(report.output, new RegExp(`MATCHED ${HEAD}`));
  assert.match(report.output, /verdict\s+PASS \(exit 0\)/);
  assert.match(report.output, /quality gate\s+OK \(2 conditions\)/);
  assert.match(report.output, /https:\/\/sonarcloud\.io\/summary\/new_code\?id=trackgym101_gymsas/);
  assert.match(report.output, new RegExp(`analysis key\\s+${ANALYSIS_KEY}`));

  // Only the two confirmed read endpoints, and the token never in a URL.
  assert.equal(urls.length, 2);
  for (const entry of urls) {
    assert.ok(entry.url.startsWith('https://sonarcloud.io/api/'));
    assert.doesNotMatch(entry.url, /pullRequest=/);
    assert.ok(!entry.url.includes(TOKEN));
    assert.equal(entry.authorization, `Bearer ${TOKEN}`);
  }
  assert.ok(urls[0].url.endsWith(analysesPath()));
  assert.ok(urls[1].url.endsWith(projectStatusPath(ANALYSIS_KEY)));
});

test('revision-matched analysis with a failing quality gate fails', async () => {  const { fetchImpl } = scriptedFetch([
    () => jsonResponse(analysesPayload([analysis(HEAD)])),
    () => jsonResponse(projectStatus('ERROR', GATE_CONDITIONS)),
  ]);

  const report = await runGate(options(fetchImpl));

  assert.equal(report.exitCode, EXIT.GATE_FAILED);
  assert.equal(report.verdict, VERDICT.FAIL);
  assert.match(report.output, /quality gate\s+ERROR/);
  assert.match(report.output, /FAIL new_reliability_rating: 3 violates GT 1/);
  assert.match(report.output, /quality gate failed: ERROR/);
});

test('a newer project gate cannot replace the candidate analysis gate', async () => {
  const { fetchImpl, urls } = scriptedFetch([
    () => jsonResponse(analysesPayload([analysis(HEAD)])),
    () => jsonResponse(projectStatus('OK', GATE_CONDITIONS, { analysisId: 'newer-analysis-id' })),
  ]);
  const report = await runGate(options(fetchImpl));
  assert.equal(report.exitCode, EXIT.UNVERIFIED);
  assert.match(report.output, /analysis ID and merge request scope/);
  assert.ok(urls[1].url.endsWith(projectStatusPath(ANALYSIS_KEY)));
});

test('a quality gate without its analysis ID is unverified', async () => {
  const { fetchImpl } = scriptedFetch([
    () => jsonResponse(analysesPayload([analysis(HEAD)])),
    () => jsonResponse(projectStatus('OK', GATE_CONDITIONS, { analysisId: null })),
  ]);
  const report = await runGate(options(fetchImpl));
  assert.equal(report.exitCode, EXIT.UNVERIFIED);
  assert.match(report.output, /analysis ID and merge request scope/);
});

test('a project-level SHA match without explicit merge request scope is unverified', async () => {
  const { fetchImpl } = scriptedFetch([
    () => jsonResponse(analysesPayload([analysis(HEAD)])),
    () => jsonResponse(projectStatus('OK', GATE_CONDITIONS, { pullRequest: null })),
  ]);
  const report = await runGate(options(fetchImpl));
  assert.equal(report.exitCode, EXIT.UNVERIFIED);
  assert.match(report.output, /merge request scope could not both be verified/);
});

test('an analysis of another revision is stale and never passes, even with a green gate', async () => {
  // Only the old revision is ever on record, and the quality gate read would
  // answer OK with zero conditions. Neither fact may produce a pass.
  const { fetchImpl } = scriptedFetch([() => jsonResponse(analysesPayload([analysis(OLD_REVISION)]))]);

  const report = await runGate(options(fetchImpl));

  assert.notEqual(report.exitCode, EXIT.PASS);
  assert.equal(report.exitCode, EXIT.DEADLINE_EXCEEDED);
  assert.equal(report.verdict, VERDICT.UNVERIFIED);
  assert.match(report.output, new RegExp(`no analysis matching this merge request head is recorded.+expected ${HEAD}`));
  assert.match(report.output, new RegExp(`newest of the 1 analysis record on the project is ${OLD_REVISION} from 2026-09-28T20:26:18\\+0000`));
  assert.doesNotMatch(report.output, /MATCHED/);
  // The status OK with empty conditions is only reported as unreachable.
  assert.doesNotMatch(report.output, /verdict\s+PASS/);
});

test('an analysis that arrives after polling is picked up and passes', async () => {
  const clock = fakeClock();
  const { fetchImpl, urls } = scriptedFetch([
    () => jsonResponse(analysesPayload([analysis(OLD_REVISION)])),
    () => jsonResponse(analysesPayload([analysis(OLD_REVISION)])),
    () => jsonResponse(analysesPayload([analysis(HEAD, '2026-10-06T09:00:00+0000')])),
    () => jsonResponse(projectStatus('OK', GATE_CONDITIONS)),
  ]);

  const report = await runGate(options(fetchImpl, { now: clock.now, wait: clock.wait }));

  assert.equal(report.exitCode, EXIT.PASS);
  assert.equal(report.requests, 4);
  assert.equal(urls.length, 4);
  // Two polling rounds happened before the match, on the injected schedule.
  assert.equal(report.waitedMs, 50_000);
  assert.equal(report.analysis.revision, HEAD);
  assert.equal(report.analysis.date, '2026-10-06T09:00:00+0000');
  assert.match(report.output, /verdict\s+PASS \(exit 0\)/);
});

test('no analyses at all fails closed and names the empty record', async () => {
  const { fetchImpl } = scriptedFetch([() => jsonResponse(analysesPayload([]))]);

  const report = await runGate(options(fetchImpl, { deadlineMs: 0 }));

  assert.equal(report.exitCode, EXIT.DEADLINE_EXCEEDED);
  assert.match(report.output, /no 0 analysis records on the project/);
  assert.match(report.output, /never analysed on a SonarQube project analysis/);
});

test('analyses without a revision field are unverifiable, not a pass', async () => {
  const { fetchImpl } = scriptedFetch([
    // `revision` is the confirmed field; an entry without it cannot be attributed.
    () => jsonResponse(analysesPayload([{ key: ANALYSIS_KEY, date: '2026-10-06T09:00:00+0000' }])),
  ]);

  const report = await runGate(options(fetchImpl, { deadlineMs: 0 }));

  assert.equal(report.exitCode, EXIT.DEADLINE_EXCEEDED);
  assert.match(report.output, /a revision SonarQube did not report/);
  assert.doesNotMatch(report.output, /MATCHED/);
});

test('a response that is not an analysis list fails closed immediately instead of polling', async () => {
  const { fetchImpl, urls } = scriptedFetch([() => jsonResponse({ unexpected: true })]);

  const report = await runGate(options(fetchImpl));

  assert.equal(report.exitCode, EXIT.UNVERIFIED);
  assert.match(report.output, /returned no analyses list for \/project_analyses\/search\?project=trackgym101_gymsas&ps=100/);
  assert.match(report.output, /not the shape this gate was written against/);
  // One request: a broken response shape will not repair itself while polling.
  assert.equal(urls.length, 1);
});

test('a non-JSON body is reported as an unreadable answer', async () => {
  const { fetchImpl, urls } = scriptedFetch([() => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('bad json'); } })]);

  const report = await runGate(options(fetchImpl));

  assert.equal(report.exitCode, EXIT.UNVERIFIED);
  assert.match(report.output, /body for \/project_analyses\/search\?project=trackgym101_gymsas&ps=100 that is not JSON/);
  assert.equal(urls.length, 1);
});

test('a 500 is retried inside the budget, not treated as a verdict', async () => {
  const clock = fakeClock();
  const { fetchImpl, urls } = scriptedFetch([() => httpError(503)]);

  const report = await runGate(
    options(fetchImpl, { deadlineMs: 100_000, intervalMs: 25_000, requestBudget: 40, now: clock.now, wait: clock.wait }),
  );

  assert.equal(report.exitCode, EXIT.DEADLINE_EXCEEDED);
  assert.match(report.output, /last unreadable attempt: SonarQube answered HTTP 503/);
  assert.equal(urls.length, 4);
});

test('denied authentication stops immediately with a clear message', async () => {
  const { fetchImpl, urls } = scriptedFetch([() => httpError(401)]);

  const report = await runGate(options(fetchImpl));

  assert.equal(report.exitCode, EXIT.UNVERIFIED);
  assert.match(report.output, /rejected the credential with HTTP 401/);
  assert.match(report.output, /must be a user token/);
  assert.match(report.output, /the gate could not read SonarQube/);
  // No polling after an authorization answer.
  assert.equal(urls.length, 1);
});

test('a forbidden quality gate read is unverified even though the revision matched', async () => {
  const { fetchImpl } = scriptedFetch([
    () => jsonResponse(analysesPayload([analysis(HEAD)])),
    () => httpError(403),
  ]);

  const report = await runGate(options(fetchImpl));

  assert.equal(report.exitCode, EXIT.UNVERIFIED);
  assert.match(report.output, /rejected the credential with HTTP 403/);
  assert.match(report.output, /a pass cannot be claimed from a revision match alone/);
});

test('the deadline is reported without inventing a match', async () => {
  const clock = fakeClock();
  const { fetchImpl, urls } = scriptedFetch([() => jsonResponse(analysesPayload([analysis(OLD_REVISION)]))]);

  const report = await runGate(
    options(fetchImpl, { deadlineMs: 100_000, intervalMs: 25_000, requestBudget: 40, now: clock.now, wait: clock.wait }),
  );

  assert.equal(report.exitCode, EXIT.DEADLINE_EXCEEDED);
  assert.match(report.output, /the 100s deadline passed/);
  assert.match(report.output, /polling\s+4 read requests over 100s/);
  assert.equal(urls.length, 4);
});

test('the read request budget bounds a gate that never matches', async () => {
  const clock = fakeClock();
  const { fetchImpl, urls } = scriptedFetch([() => jsonResponse(analysesPayload([analysis(OLD_REVISION)]))]);

  const report = await runGate(
    options(fetchImpl, { deadlineMs: 10_000_000, intervalMs: 25_000, requestBudget: 5, now: clock.now, wait: clock.wait }),
  );

  assert.equal(report.exitCode, EXIT.DEADLINE_EXCEEDED);
  assert.match(report.output, /the read request budget of 5 was spent/);
  assert.equal(urls.length, 5);
});

test('the shipped defaults stay inside the job timeout', () => {
  const { deadlineMs, intervalMs, requestBudget } = POLL_DEFAULTS_FOR_TEST;
  assert.equal(deadlineMs, 10 * 60 * 1000);
  assert.equal(intervalMs, 25 * 1000);
  assert.equal(requestBudget, 40);
  assert.ok(deadlineMs + 60_000 < 12 * 60 * 1000, 'polling must finish inside timeout: 12m');
  assert.ok(Math.ceil(deadlineMs / intervalMs) + 2 <= requestBudget, 'the request budget must cover the schedule');
});

// ── fail closed on missing inputs ───────────────────────────────────────────

test('a missing CI_COMMIT_SHA fails closed without contacting SonarQube', async () => {
  const { fetchImpl, urls } = scriptedFetch([() => jsonResponse(analysesPayload([analysis(HEAD)]))]);

  const report = await runGate(options(fetchImpl, { env: env({ CI_COMMIT_SHA: undefined }) }));

  assert.equal(report.exitCode, EXIT.UNVERIFIED);
  assert.match(report.output, /CI_COMMIT_SHA is not set/);
  assert.equal(urls.length, 0);
});

test('a missing CI_MERGE_REQUEST_IID fails closed without contacting SonarQube', async () => {
  const { fetchImpl, urls } = scriptedFetch([() => jsonResponse(analysesPayload([analysis(HEAD)]))]);

  const report = await runGate(options(fetchImpl, { env: env({ CI_MERGE_REQUEST_IID: '' }) }));

  assert.equal(report.exitCode, EXIT.UNVERIFIED);
  assert.match(report.output, /CI_MERGE_REQUEST_IID is not set/);
  assert.equal(urls.length, 0);
});

test('an unparsable CI_COMMIT_SHA is rejected instead of matched loosely', async () => {
  const { fetchImpl, urls } = scriptedFetch([() => jsonResponse(analysesPayload([analysis(HEAD)]))]);

  const report = await runGate(options(fetchImpl, { env: env({ CI_COMMIT_SHA: 'main' }) }));

  assert.equal(report.exitCode, EXIT.UNVERIFIED);
  assert.match(report.output, /CI_COMMIT_SHA is not a 40-character commit sha/);
  assert.equal(urls.length, 0);
});

test('a missing credential fails closed and names the variables, never a value', async () => {
  const { fetchImpl, urls } = scriptedFetch([() => jsonResponse(analysesPayload([analysis(HEAD)]))]);

  const report = await runGate(options(fetchImpl, { env: env({ SONARQUBE_CLI_TOKEN: undefined }) }));

  assert.equal(report.exitCode, EXIT.UNVERIFIED);
  assert.match(report.output, /no SonarQube credential is available/);
  assert.match(report.output, /SONARQUBE_CLI_TOKEN/);
  assert.equal(urls.length, 0);
});

test('the legacy token and org alias pair is accepted', async () => {
  const { fetchImpl } = scriptedFetch([
    () => jsonResponse(analysesPayload([analysis(HEAD)])),
    () => jsonResponse(projectStatus('OK', GATE_CONDITIONS)),
  ]);

  const report = await runGate(
    options(fetchImpl, {
      env: env({ SONARQUBE_CLI_TOKEN: undefined, SONARQUBE_CLI_ORG: undefined, SONARQUBE_TOKEN: TOKEN, SONARQUBE_ORG: 'trackgym101' }),
    }),
  );

  assert.equal(report.exitCode, EXIT.PASS);
  assert.match(report.output, /credential source\s+SONARQUBE_TOKEN \(legacy alias\)/);
});

// ── redaction ───────────────────────────────────────────────────────────────

test('no stream ever receives the token and no URL carries it', async () => {
  const { fetchImpl, urls } = scriptedFetch([
    // A hostile response that echoes the credential back at the gate.
    () => jsonResponse({ analyses: [analysis(HEAD)], note: `credential was ${TOKEN}` }),
    () => jsonResponse({ ...projectStatus('ERROR', GATE_CONDITIONS), note: `Bearer ${TOKEN}` }),
  ]);

  const report = await runGate(options(fetchImpl));
  const { written, stdout, stderr } = capture();
  const code = emit(report, { stdout, stderr });

  assert.equal(code, EXIT.GATE_FAILED);
  assert.ok(!report.output.includes(TOKEN));
  assert.ok(!written.out.includes(TOKEN));
  assert.ok(!written.err.includes(TOKEN));
  assert.equal(written.err, `${report.output}\n`);
  assert.equal(written.out, '', 'a failing gate writes nothing to stdout');

  for (const entry of urls) {
    assert.ok(!entry.url.includes(TOKEN));
    assert.doesNotMatch(entry.url, /token/i);
  }
});

test('a passing gate writes its report to stdout and nothing to stderr', async () => {
  const { fetchImpl } = scriptedFetch([
    () => jsonResponse(analysesPayload([analysis(HEAD)])),
    () => jsonResponse(projectStatus('OK', GATE_CONDITIONS)),
  ]);

  const report = await runGate(options(fetchImpl));
  const { written, stdout, stderr } = capture();

  assert.equal(emit(report, { stdout, stderr }), EXIT.PASS);
  assert.equal(written.out, `${report.output}\n`);
  assert.equal(written.err, '');
  assert.ok(!written.out.includes(TOKEN));
});

test('an authorization message never leaks the header it rejected', async () => {
  const { fetchImpl } = scriptedFetch([() => httpError(403)]);

  const report = await runGate(options(fetchImpl));

  assert.ok(!report.output.includes(TOKEN));
  assert.ok(!report.output.includes('Bearer'));
  assert.doesNotMatch(report.output, new RegExp(TOKEN.slice(0, 12)));
});

// ── pure units ──────────────────────────────────────────────────────────────

test('decideOutcome refuses every path that is not a revision match with OK', () => {
  const gate = normalizeProjectStatus(projectStatus('OK', GATE_CONDITIONS), 63);
  const matched = { revision: HEAD, date: '2026-10-06T09:00:00+0000', key: ANALYSIS_KEY };

  assert.equal(decideOutcome({ expectedRevision: HEAD, expectedIid: 63, matched, gate }).exitCode, EXIT.PASS);
  assert.equal(decideOutcome({ expectedRevision: HEAD, matched: null, gate }).exitCode, EXIT.UNVERIFIED);
  assert.equal(decideOutcome({ expectedRevision: HEAD, expectedIid: 63, matched, gate: normalizeProjectStatus(projectStatus('ERROR'), 63) }).exitCode, EXIT.GATE_FAILED);
  assert.equal(decideOutcome({ expectedRevision: HEAD, matched, gate: normalizeProjectStatus({}) }).exitCode, EXIT.UNVERIFIED);
  assert.equal(decideOutcome({ expectedRevision: null, matched, gate }).exitCode, EXIT.UNVERIFIED);
  assert.equal(decideOutcome({ expectedRevision: 'nope', matched, gate }).exitCode, EXIT.UNVERIFIED);
});

test('an OK with zero conditions is flagged as vacuous when a revision matched', () => {
  const gate = normalizeProjectStatus(projectStatus('OK', []), 63);
  assert.equal(gate.status, 'OK');
  assert.equal(gate.conditionCount, 0);

  const warnings = collectWarnings({ gate, revisionVerified: true });
  assert.ok(warnings.some((line) => /vacuously/.test(line)));
  assert.ok(warnings.some((line) => /analysis ID and intended merge request/.test(line)));
  assert.deepEqual(collectWarnings({ gate, revisionVerified: false }), []);
});

test('normalizeProjectStatus reads the confirmed field names', () => {
  const gate = normalizeProjectStatus(projectStatus('ERROR', GATE_CONDITIONS));
  assert.equal(gate.status, 'ERROR');
  assert.equal(gate.conditionCount, 2);
  assert.deepEqual(gate.failing, [
    {
      metric: 'new_reliability_rating',
      actual: '3',
      threshold: '1',
      comparator: 'GT',
      periodIndex: 1,
    },
  ]);
  assert.equal(normalizeProjectStatus(null).status, null);
});

test('waitForMatchingAnalysis reports what it recorded while polling', async () => {
  const clock = fakeClock();
  const { fetchImpl } = scriptedFetch([
    () => jsonResponse(analysesPayload([analysis(OLD_REVISION, '2026-09-28T20:26:18+0000')])),
  ]);

  const result = await waitForMatchingAnalysis({
    expectedRevision: HEAD,
    fetchImpl,
    token: TOKEN,
    deadlineMs: 50_000,
    intervalMs: 25_000,
    requestBudget: 5,
    requestTimeoutMs: 500,
    now: clock.now,
    wait: clock.wait,
  });

  assert.equal(result.matched, null);
  assert.equal(result.stopped, 'deadline');
  assert.equal(result.recordedCount, 1);
  assert.deepEqual(result.latestRecorded, { revision: OLD_REVISION, date: '2026-09-28T20:26:18+0000' });
  assert.equal(result.requests, 2);
});

test('a transport error is retried inside the budget and reported as a warning', async () => {
  const clock = fakeClock();
  const { fetchImpl } = scriptedFetch([
    () => {
      throw Object.assign(new Error('socket hang up'), { name: 'TypeError' });
    },
  ]);

  const result = await waitForMatchingAnalysis({
    expectedRevision: HEAD,
    fetchImpl,
    token: TOKEN,
    deadlineMs: 25_000,
    intervalMs: 25_000,
    requestBudget: 4,
    requestTimeoutMs: 500,
    now: clock.now,
    wait: clock.wait,
  });

  assert.equal(result.matched, null);
  assert.equal(result.stopped, 'deadline');
  assert.equal(result.requests, 1);
  assert.match(result.transientDetail, /did not complete/);
});
