import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectGitHubRunnerTimings, fetchAvreaBillingUsage, runnerMinutes } from './github-runner-timings.mjs';

const started_at = '2026-12-04T12:00:00Z';
const completed_at = '2026-12-04T12:02:00Z';
const zero = {
  githubMinutes: 0,
  githubEstimatedUsd: 0,
  blacksmith2VcpuMinutes: 0,
  avrea2VcpuMinutes: 0,
  avreaEstimatedUsd: 0,
};
const job = (id, label, conclusion = 'success') => ({
  id, labels: [label], status: 'completed', conclusion, started_at, completed_at,
});
const timed = (id, label, seconds, conclusion = 'success') => ({
  id,
  labels: [label],
  status: 'completed',
  conclusion,
  started_at,
  completed_at: new Date(Date.parse(started_at) + seconds * 1_000).toISOString(),
});

test('runner time accounts independently for GitHub native, Blacksmith, and Avrea compute', () => {
  const jobs = [
    job(1, 'ubuntu-slim'),
    job(2, 'ubuntu-24.04-arm'),
    job(3, 'blacksmith-2vcpu-ubuntu-2604'),
    job(4, 'blacksmith-4vcpu-ubuntu-2604'),
    job(5, 'avrea-ubuntu-24.04-2-vcpu'),
    job(6, 'ubuntu-latest', 'skipped'),
  ];
  const fetched = path => path.includes('jobs')
    ? { jobs, total_count: jobs.length }
    : { id: Number(path.split('/').at(-1)), workflow_id: 435677871, run_attempt: 1, head_branch: 'main', status: 'completed' };
  const report = collectGitHubRunnerTimings(['242:123', '242:456'], fetched);
  assert.deepEqual(report.monthlyBudget, {
    githubUsd: 12, blacksmith2VcpuMinutes: 3_000, avrea2VcpuMinutes: 3_000, avreaUsd: 12,
  });
  assert.deepEqual(report.runs[0], {
    mr: '242', run: '123', githubMinutes: 4, githubEstimatedUsd: 0.014,
    blacksmith2VcpuMinutes: 6, avrea2VcpuMinutes: 2, avreaEstimatedUsd: 0.008,
  });
  assert.deepEqual(report.mergeRequests, [{
    mr: '242', runs: 2, githubMinutes: 8, githubEstimatedUsd: 0.028,
    blacksmith2VcpuMinutes: 12, avrea2VcpuMinutes: 4, avreaEstimatedUsd: 0.016,
  }]);
  assert.throws(() => collectGitHubRunnerTimings(['242:123', '243:123'], fetched), /only appear once/);
});

test('classifies every supported runner label with its billed compute factor', () => {
  const cases = [
    ['ubuntu-latest', { githubMinutes: 2, githubEstimatedUsd: 0.012 }],
    ['ubuntu-slim', { githubMinutes: 2, githubEstimatedUsd: 0.004 }],
    ['ubuntu-24.04-arm', { githubMinutes: 2, githubEstimatedUsd: 0.01 }],
    ['blacksmith-2vcpu-ubuntu-2604', { blacksmith2VcpuMinutes: 2 }],
    ['blacksmith-4vcpu-ubuntu-2604', { blacksmith2VcpuMinutes: 4 }],
    ['blacksmith-2vcpu-ubuntu-2604-arm', { blacksmith2VcpuMinutes: 1.25 }],
    ['blacksmith-4vcpu-ubuntu-2604-arm', { blacksmith2VcpuMinutes: 2.5 }],
    ['avrea-ubuntu-24.04', { avrea2VcpuMinutes: 2, avreaEstimatedUsd: 0.008 }],
    ['avrea-ubuntu-latest', { avrea2VcpuMinutes: 2, avreaEstimatedUsd: 0.008 }],
    ['avrea-ubuntu-24.04-1-vcpu', { avrea2VcpuMinutes: 1, avreaEstimatedUsd: 0.004 }],
    ['avrea-ubuntu-latest-1-vcpu', { avrea2VcpuMinutes: 1, avreaEstimatedUsd: 0.004 }],
    ['avrea-ubuntu-24.04-2-vcpu', { avrea2VcpuMinutes: 2, avreaEstimatedUsd: 0.008 }],
    ['avrea-ubuntu-24.04-4-vcpu', { avrea2VcpuMinutes: 4, avreaEstimatedUsd: 0.016 }],
    ['avrea-ubuntu-latest-2-vcpu', { avrea2VcpuMinutes: 2, avreaEstimatedUsd: 0.008 }],
    ['avrea-ubuntu-latest-4-vcpu', { avrea2VcpuMinutes: 4, avreaEstimatedUsd: 0.016 }],
    ['avrea-ubuntu-24.04-4-vcpu-8gb', { avrea2VcpuMinutes: 3, avreaEstimatedUsd: 0.012 }],
    ['avrea-ubuntu-latest-4-vcpu-8gb', { avrea2VcpuMinutes: 3, avreaEstimatedUsd: 0.012 }],
  ];
  for (const [label, expected] of cases) {
    assert.deepEqual(
      runnerMinutes({ total_count: 1, jobs: [job(1, label)] }),
      { ...zero, ...expected },
      label,
    );
  }
});

test('sums sub-minute jobs without per-job rounding drift and bills GitHub time in whole minutes', () => {
  const jobs = [timed(1, 'ubuntu-latest', 20), timed(2, 'ubuntu-latest', 20), timed(3, 'ubuntu-latest', 20)];
  assert.deepEqual(runnerMinutes({ total_count: 3, jobs }), {
    ...zero, githubMinutes: 1, githubEstimatedUsd: 0.018,
  });
  assert.deepEqual(runnerMinutes({ total_count: 1, jobs: [timed(1, 'ubuntu-latest', 1)] }), {
    ...zero, githubMinutes: 0.0167, githubEstimatedUsd: 0.006,
  });
});

test('runner time rejects incomplete or unclassified job records', () => {
  assert.throws(() => runnerMinutes({ total_count: 2, jobs: [job(1, 'ubuntu-latest')] }), /incomplete/);
  assert.throws(() => runnerMinutes({ total_count: 1, jobs: [job(1, 'unknown')] }), /runner labels/);
  for (const label of [
    'avrea-ubuntu-22.04', 'avrea-ubuntu-24.04-8-vcpu', 'avrea-ubuntu-24.04-2-vcpu ',
    'avrea-ubuntu-24.04-4-vcpu-16gb', 'blacksmith-8vcpu-ubuntu-2604', 'ubuntu-24.04',
    'macos-latest', '',
  ]) {
    assert.throws(() => runnerMinutes({ total_count: 1, jobs: [job(1, label)] }), /runner labels/, label);
  }
  assert.throws(() => runnerMinutes({ total_count: 1, jobs: [timed(1, 'ubuntu-latest', -60)] }), /start\/end times/);
  assert.deepEqual(runnerMinutes({ total_count: 1, jobs: [timed(1, 'ubuntu-latest', 60, 'skipped')] }), zero);
  for (const unstarted of [
    { ...job(1, 'ubuntu-latest', 'cancelled'), labels: [], started_at: null, completed_at: null },
    { ...job(1, 'ubuntu-latest', 'cancelled'), labels: ['ubuntu-latest'], started_at: null, completed_at: null },
    { ...job(1, 'ubuntu-latest', 'cancelled'), started_at: completed_at, completed_at: started_at },
    { ...job(1, 'ubuntu-latest', 'cancelled'), started_at: 'invalid', completed_at: 'invalid' },
    { id: 1, status: 'completed', conclusion: 'cancelled', labels: [], started_at: null, completed_at: null },
  ]) {
    assert.deepEqual(runnerMinutes({ total_count: 1, jobs: [unstarted] }), zero);
  }
  assert.deepEqual(
    runnerMinutes({ total_count: 1, jobs: [timed(1, 'ubuntu-latest', 60, 'cancelled')] }),
    { ...zero, githubMinutes: 1, githubEstimatedUsd: 0.006 },
  );
  const pending = { ...job(1, 'ubuntu-latest'), status: 'in_progress' };
  assert.throws(() => runnerMinutes({ total_count: 1, jobs: [pending] }), /completed jobs/);
  const multiLabel = { ...job(1, 'ubuntu-latest'), labels: ['ubuntu-latest', 'self-hosted'] };
  assert.throws(() => runnerMinutes({ total_count: 1, jobs: [multiLabel] }), /runner labels/);
  assert.throws(() => runnerMinutes({ total_count: 1, jobs: [{ ...job(1, 'ubuntu-latest'), started_at: null }] }), /start\/end times/);
});

const avreaUrl = 'https://api.avrea.com';
const usage = {
  period_start: '2026-12-01T00:00:00Z',
  period_end: '2027-01-01T00:00:00Z',
  free_minutes_total: 2_400,
  free_minutes_remaining: 480,
  free_cents_total: 1_200,
  free_cents_remaining: 900,
};

function respond(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function avreaFetch({ identity = { organization_id: 'org_123' }, usageBody = usage, usageStatus = 200, identityStatus = 200, fail } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (fail) throw fail;
    if (url === avreaUrl + '/service-tokens/self') return respond(identity, identityStatus);
    const organizationId = identity?.organization_id ?? identity?.organizationId;
    if (url === avreaUrl + '/orgs/' + String(organizationId) + '/billing/current-usage') {
      return respond(usageBody, usageStatus);
    }
    throw new Error('Unexpected Avrea request: ' + url);
  };
  return { calls, fetchImpl };
}

test('reads Avrea billing usage without ever returning the service token', async () => {
  const token = 'avrea-service-token-value';
  const { calls, fetchImpl } = avreaFetch();
  const result = await fetchAvreaBillingUsage({ token, fetchImpl });
  assert.deepEqual(result, {
    periodStart: '2026-12-01T00:00:00Z',
    periodEnd: '2027-01-01T00:00:00Z',
    freeMinutesTotal: 2_400,
    freeMinutesRemaining: 480,
    freeCentsTotal: 1_200,
    freeCentsRemaining: 900,
    usedPercent: 80,
    overPlanningCap80: true,
  });
  assert.deepEqual(calls.map(call => call.url), [
    avreaUrl + '/service-tokens/self',
    avreaUrl + '/orgs/org_123/billing/current-usage',
  ]);
  for (const call of calls) {
    assert.equal(call.init.redirect, 'error');
    assert.ok(call.init.signal instanceof AbortSignal);
    assert.equal(call.init.headers.Authorization, 'Bearer ' + token);
    assert.equal(call.init.method, undefined);
  }
  assert.equal(JSON.stringify(result).includes(token), false);
});

test('accepts camelCase billing fields and keeps the planning cap inclusive', async () => {
  const { fetchImpl } = avreaFetch({
    identity: { organizationId: 'org_456' },
    usageBody: {
      periodStart: '2026-12-01T00:00:00Z',
      periodEnd: '2027-01-01T00:00:00Z',
      freeMinutesTotal: 2_400,
      freeMinutesRemaining: 480.24,
      freeCentsTotal: 1_200,
      freeCentsRemaining: 1_200,
    },
  });
  const result = await fetchAvreaBillingUsage({ token: 'token-value', fetchImpl });
  assert.equal(result.usedPercent, 79.99);
  assert.equal(result.overPlanningCap80, false);
});

test('unwraps the live Avrea data envelope and free_tier_* fields', async () => {
  const { fetchImpl } = avreaFetch({
    identity: { organization_id: 'org-01a26f0d455576ab9b59e68824a11f21' },
    usageBody: {
      data: {
        period_start: '2026-12-01T00:00:00Z',
        period_end: '2027-01-01T00:00:00Z',
        free_tier_minutes_total: 3_000,
        free_tier_minutes_remaining: 3_000,
        free_tier_cents_total: 1_200,
        free_tier_cents_remaining: 1_200,
      },
    },
  });
  const result = await fetchAvreaBillingUsage({ token: 'token-value', fetchImpl });
  assert.deepEqual(result, {
    periodStart: '2026-12-01T00:00:00Z',
    periodEnd: '2027-01-01T00:00:00Z',
    freeMinutesTotal: 3_000,
    freeMinutesRemaining: 3_000,
    freeCentsTotal: 1_200,
    freeCentsRemaining: 1_200,
    usedPercent: 0,
    overPlanningCap80: false,
  });
});

test('fails closed with token-free billing errors', async () => {
  const token = 'avrea-service-token-value';
  const cases = [
    [{ identity: { organization_id: '../evil' } }, /usable organization/],
    [{ identity: { organization_id: 0 } }, /usable organization/],
    [{ identity: {} }, /usable organization/],
    [{ identityStatus: 401 }, /HTTP 401/],
    [{ usageStatus: 302 }, /HTTP 302/],
    [{ usageBody: { ...usage, free_minutes_remaining: undefined } }, /free_tier_minutes_remaining/],
    [{ usageBody: { ...usage, free_cents_remaining: 9_999 } }, /inconsistent free allowance/],
    [{ usageBody: { ...usage, free_minutes_total: 0, free_minutes_remaining: 0 } }, /no free-minute allowance/],
    [{ usageBody: { ...usage, period_start: '' } }, /period_start/],
    [{ usageBody: 'nope' }, /period_start/],
  ];
  for (const [options, pattern] of cases) {
    const { fetchImpl } = avreaFetch(options);
    await assert.rejects(fetchAvreaBillingUsage({ token, fetchImpl }), (error) => {
      assert.match(error.message, pattern);
      assert.equal(error.message.includes(token), false);
      return true;
    });
  }
  const { fetchImpl } = avreaFetch({ fail: new Error('socket closed for ' + token) });
  await assert.rejects(fetchAvreaBillingUsage({ token, fetchImpl }), (error) => {
    assert.match(error.message, /billing request failed.*\[redacted\]/);
    assert.equal(error.message.includes(token), false);
    return true;
  });
  await assert.rejects(fetchAvreaBillingUsage({ fetchImpl }), /service token is required/);
  await assert.rejects(fetchAvreaBillingUsage({ token: '   ', fetchImpl }), /service token is required/);
});
