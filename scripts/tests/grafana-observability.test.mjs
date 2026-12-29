import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const manifests = mkdtempSync(join(tmpdir(), 'gymtrack-synthetic-'));
after(() => rmSync(manifests, { recursive: true, force: true }));
execFileSync(process.execPath, [
  fileURLToPath(new URL('../observability/grafana-probes.mjs', import.meta.url)),
  'manifests', manifests, 'Probe A,Probe B', 'Browser A',
]);

function iteration(job, mocks, secrets = { get: async () => 'private-test-value' }) {
  const { spec } = JSON.parse(readFileSync(join(manifests, `gymtrack-${job}.json`), 'utf8'));
  const { script } = spec.settings.scripted ?? spec.settings.browser;
  const source = Buffer.from(script, 'base64').toString('utf8');
  const run = source
    .replace(/^import .*;$/gm, '')
    .replace('export const options', 'const options')
    .replace('export default async function', 'return async function');
  const check = (value, assertions) => Object.values(assertions).every((assertion) => assertion(value));
  const fail = (message) => { throw new Error(message); };
  return new Function('check', 'fail', 'secrets', 'http', 'browser', run)(
    check, fail, secrets, mocks.http, mocks.browser,
  );
}

test('the deployed DEV HTTP script stops the iteration for a bad status or body', async () => {
  const response = { status: 200, body: '{"status":"ok"}' };
  const run = iteration('development-api', { http: { get: () => response } });
  await run();
  response.status = 503;
  await assert.rejects(run, /did not return the expected response/);
  response.status = 200;
  response.body = '{"status":"down"}';
  await assert.rejects(run, /did not return the expected response/);
});

test('the generated auth probe checks send the environment probe secret header', async () => {
  for (const env of ['development', 'production']) {
    const requests = [];
    const requestedSecrets = [];
    const secrets = {
      get: async (name) => {
        requestedSecrets.push(name);
        return `value-for-${name}`;
      },
    };
    const run = iteration(`${env}-auth-api`, {
      http: {
        get: (url, options) => {
          requests.push({ url, options });
          return { status: 401, body: '' };
        },
      },
    }, secrets);
    await run();
    assert.equal(requests.length, 1);
    assert.equal(
      requests[0].options.headers['x-gymtrack-auth-probe'],
      `value-for-gymtrack-${env}-auth-probe`,
    );
    assert.ok(requestedSecrets.includes(`gymtrack-${env}-auth-probe`));
    if (env === 'development') {
      assert.equal(
        requests[0].options.headers['x-vercel-protection-bypass'],
        'value-for-gymtrack-development-api-bypass',
      );
    } else {
      assert.equal(requests[0].options.headers['x-vercel-protection-bypass'], undefined);
      assert.equal(requestedSecrets.some((name) => name === 'gymtrack-development-api-bypass'), false);
    }
  }
  const productionHealth = JSON.parse(readFileSync(join(manifests, 'gymtrack-production-api.json'), 'utf8'));
  assert.ok(productionHealth.spec.settings.http);
  const productionAuth = JSON.parse(readFileSync(join(manifests, 'gymtrack-production-auth-api.json'), 'utf8'));
  assert.ok(productionAuth.spec.settings.scripted);
});

test('the deployed Members script stops the iteration with a sanitized error and closes the browser', async () => {
  let loginFails = false;
  let closes = 0;
  const page = {
    goto: async () => {},
    url: () => 'https://www.gymtrack.space/login',
    getByLabel: () => ({ fill: async () => {}, waitFor: async () => {} }),
    getByRole: () => ({ click: async () => {} }),
    waitForURL: async () => {
      if (loginFails) throw new Error('private-test-value');
    },
  };
  const run = iteration('production-members', {
    browser: { newContext: async () => ({ newPage: async () => page, close: async () => { closes += 1; } }) },
  });
  await run();
  loginFails = true;
  await assert.rejects(run, { message: 'Gymtrack browser check failed while signing in as the synthetic account.' });
  assert.equal(closes, 2);
});

function operationsDashboard() {
  const empty = () => ({ fieldConfig: { defaults: {}, overrides: [] }, options: {}, targets: [] });
  return {
    metadata: { namespace: 'default', name: 'gymtrack-operations', uid: 'gymtrack-operations' },
    spec: {
      description: '',
      templating: { list: [{ name: 'environment' }] },
      panels: [1, 4, 5, 6, 7, 8, 9, 10, 13].map((id, index) => ({ id, gridPos: { x: index * 2, y: 200, h: 2, w: 2 }, ...empty() })),
    },
  };
}

test('the operations generator keeps admission and acquisition separate and unique', () => {
  const directory = mkdtempSync(join(tmpdir(), 'gymtrack-operations-'));
  try {
    const dashboardFile = join(directory, 'current.json');
    writeFileSync(dashboardFile, JSON.stringify(operationsDashboard()));
    execFileSync(process.execPath, [
      fileURLToPath(new URL('../observability/grafana-operations.mjs', import.meta.url)),
      dashboardFile, join(directory, 'out'),
    ]);
    const dashboard = JSON.parse(readFileSync(join(directory, 'out', 'dashboard.json'), 'utf8'));
    const databaseRefs = { dev: 'hlycqcypnlycidpgkkyb', prod: 'jxjdgoleefgdqlfpjsji' };
    for (const env of ['dev', 'prod']) {
      const rule = JSON.parse(readFileSync(join(directory, 'out', 'rules', `gymtrack-${env}-db-swap-pressure.json`), 'utf8'));
      const expression = rule.spec.expressions.A.model.expr;
      assert.match(expression, /node_vmstat_pswpin\{[^}]*\}\[5m\]\) \/ 200, "signal", "swap"/);
      assert.match(expression, /node_vmstat_pgmajfault\{[^}]*\}\[5m\]\) \/ 500, "signal", "fault"/);
      assert.equal(rule.spec.expressions.C.model.conditions[0].evaluator.params[0], 1);
      assert.deepEqual(expression.match(/node_vmstat_\w+\{[^}]*\}/g), [
        `node_vmstat_pswpin{supabase_project_ref="${databaseRefs[env]}"}`,
        `node_vmstat_pgmajfault{supabase_project_ref="${databaseRefs[env]}"}`,
      ]);

      const errorRule = JSON.parse(readFileSync(join(directory, 'out', 'rules', `gymtrack-${env}-api-5xx.json`), 'utf8'));
      const errorExpr = errorRule.spec.expressions.A.model.expr;
      assert.match(errorExpr, /"route":"unmatched"/);
      assert.doesNotMatch(errorExpr, /"route":"\/unmatched"/);
      assert.match(errorExpr, /"route":"\/health"/);
      assert.match(errorExpr, /"route":"\/v1\/health\/database"/);
      assert.match(errorExpr, /!=\s*`"probe":"auth-api"`/);
      assert.match(errorExpr, />= 20/);
      assert.equal(errorRule.spec.expressions.C.model.conditions[0].evaluator.params[0], 5);
      assert.match(errorRule.spec.annotations.summary, /health probes, unmatched routes and the synthetic auth probe/);

      const lowVolumeErrorRule = JSON.parse(readFileSync(join(directory, 'out', 'rules', `gymtrack-${env}-api-5xx-low-volume.json`), 'utf8'));
      const lowVolumeErrorExpr = lowVolumeErrorRule.spec.expressions.A.model.expr;
      assert.match(lowVolumeErrorExpr, /!=\s*`"probe":"auth-api"`/);
      assert.match(lowVolumeErrorExpr, /< 20/);
      assert.doesNotMatch(lowVolumeErrorExpr, />= 20/);
      assert.equal(lowVolumeErrorRule.spec.expressions.C.model.conditions[0].evaluator.params[0], 0);
      assert.equal(lowVolumeErrorRule.spec.annotations.__panelId__, '11');
      assert.equal(lowVolumeErrorRule.spec.for, '5m');
      assert.match(lowVolumeErrorRule.spec.annotations.summary, /fewer than 20 completed application requests/);

      const latencyRule = JSON.parse(readFileSync(join(directory, 'out', 'rules', `gymtrack-${env}-api-latency.json`), 'utf8'));
      const latencyExpr = latencyRule.spec.expressions.A.model.expr;
      assert.match(latencyExpr, /"route":"unmatched"/);
      assert.doesNotMatch(latencyExpr, /"route":"\/unmatched"/);
      assert.match(latencyExpr, /"route":"\/health"/);
      assert.match(latencyExpr, /"route":"\/v1\/health\/database"/);
      assert.match(latencyExpr, /!=\s*`"probe":"auth-api"`/);
      assert.match(latencyExpr, />= 20/);
      assert.equal(latencyRule.spec.expressions.C.model.conditions[0].evaluator.params[0], 1);
      assert.match(latencyRule.spec.annotations.summary, /health probes, unmatched routes and the synthetic auth probe/);

      const lowVolumeLatencyRule = JSON.parse(readFileSync(join(directory, 'out', 'rules', `gymtrack-${env}-api-latency-low-volume.json`), 'utf8'));
      const lowVolumeLatencyExpr = lowVolumeLatencyRule.spec.expressions.A.model.expr;
      assert.match(lowVolumeLatencyExpr, /quantile_over_time\(0\.95,/);
      assert.match(lowVolumeLatencyExpr, /!=\s*`"probe":"auth-api"`/);
      assert.match(lowVolumeLatencyExpr, /< 20/);
      assert.doesNotMatch(lowVolumeLatencyExpr, />= 20/);
      assert.equal(lowVolumeLatencyRule.spec.expressions.C.model.conditions[0].evaluator.params[0], 1);
      assert.equal(lowVolumeLatencyRule.spec.annotations.__panelId__, '7');
      assert.equal(lowVolumeLatencyRule.spec.for, '5m');
      assert.match(lowVolumeLatencyRule.spec.annotations.summary, /fewer than 20 completed application requests/);

      const outageRule = JSON.parse(readFileSync(join(directory, 'out', 'rules', `gymtrack-${env}-auth-dependency-outage.json`), 'utf8'));
      const outageExpr = outageRule.spec.expressions.A.model.expr;
      assert.match(outageExpr, /jwks_unavailable\|verification_unavailable\|credential_gate_unavailable\|read_deadline_exceeded\|read_timeout/);
      assert.doesNotMatch(outageExpr, /invalid_token|permission_denied|missing_bearer/);
      assert.match(outageExpr, /"route":"unmatched"/);
      assert.doesNotMatch(outageExpr, /"route":"\/unmatched"/);
      assert.match(outageExpr, /"route":"\/health"/);
      assert.match(outageExpr, /!=\s*`"probe":"auth-api"`/);
      assert.equal(outageRule.spec.expressions.C.model.conditions[0].evaluator.params[0], 2);
      assert.equal(outageRule.spec.for, '5m');
      assert.equal(outageRule.spec.noDataState, 'Ok');
      assert.match(outageRule.spec.annotations.summary, /docs\/observability\/runtime-monitoring\.md#diagnose-api-authentication-failures/);

      const rejectionRule = JSON.parse(readFileSync(join(directory, 'out', 'rules', `gymtrack-${env}-auth-rejection-spike.json`), 'utf8'));
      const rejectionExpr = rejectionRule.spec.expressions.A.model.expr;
      assert.match(rejectionExpr, /missing_bearer\|malformed_bearer\|invalid_token\|expired_token\|credential_gate_denied\|organization_denied\|permission_denied\|site_denied\|platform_admin_denied/);
      assert.match(rejectionExpr, /"route":"unmatched"/);
      assert.doesNotMatch(rejectionExpr, /"route":"\/unmatched"/);
      assert.match(rejectionExpr, /"route":"\/health"/);
      assert.match(rejectionExpr, /!=\s*`"probe":"auth-api"`/);
      assert.match(rejectionExpr, />= 20/);
      assert.equal(rejectionRule.spec.expressions.C.model.conditions[0].evaluator.params[0], 25);
      assert.equal(rejectionRule.spec.for, '5m');
      assert.equal(rejectionRule.spec.noDataState, 'Ok');
      assert.match(rejectionRule.spec.annotations.summary, /docs\/observability\/runtime-monitoring\.md#diagnose-api-authentication-failures/);
    }
    for (const env of ['dev', 'prod']) {
      const prefix = `gymtrack-${env}-`;
      for (const name of readdirSync(join(directory, 'out', 'rules')).filter((file) => file.startsWith(prefix))) {
        const rule = JSON.parse(readFileSync(join(directory, 'out', 'rules', name), 'utf8'));
        const expression = rule.spec.expressions.A.model.expr;
        if (expression.includes('http.server.request.completed')) {
          assert.ok(expression.includes('!= `"probe":"auth-api"`'), name);
        }
        if (env === 'dev') assert.equal(rule.spec.notificationSettings?.receiver, 'gymtrack-dev-email', name);
        else {
          assert.equal(rule.spec.notificationSettings, undefined, `${name} must not route notifications`);
          assert.doesNotMatch(JSON.stringify(rule), /gymtrack-prod-email/);
        }
      }
    }
    const panels = dashboard.spec.panels;
    const ids = panels.map(({ id }) => id);
    assert.equal(new Set(ids).size, ids.length, 'panel ids stay unique');
    const occupied = new Set();
    for (const { id, gridPos } of panels) {
      for (let x = gridPos.x; x < gridPos.x + gridPos.w; x += 1) {
        for (let y = gridPos.y; y < gridPos.y + gridPos.h; y += 1) {
          assert.ok(!occupied.has(`${x}:${y}`), `panel ${id} overlaps another panel`);
          occupied.add(`${x}:${y}`);
        }
      }
    }
    const panel = (id) => panels.find((candidate) => candidate.id === id);
    const admission = panel(20);
    const acquisition = panel(21);
    const rejections = panel(22);
    assert.ok(admission && acquisition && rejections, 'admission, acquisition and rejection panels exist');
    assert.match(admission.targets[0].expr, /db_admission_ms/);
    assert.doesNotMatch(admission.targets[0].expr, /db_acquire_ms/);
    assert.match(acquisition.targets[0].expr, /db_acquire_ms/);
    assert.match(rejections.targets[0].expr, /db_admission_rejections/);
    assert.match(acquisition.description, /contains the admission panel/);
    assert.match(admission.description, /rejection/);
    const authByCategory = panel(25);
    const authOutageVsDenial = panel(26);
    const authRoutesByRelease = panel(27);
    const authLogs = panel(28);
    assert.ok(authByCategory && authOutageVsDenial && authRoutesByRelease && authLogs, 'auth panels exist');
    const applicationCallers = panel(31);
    const traceCoverage = panel(32);
    const applicationRoutes = panel(33);
    const applicationReleaseLatency = panel(34);
    const applicationThroughput = panel(35);
    assert.ok(
      applicationCallers && traceCoverage && applicationRoutes && applicationReleaseLatency && applicationThroughput,
      'application panels exist',
    );
    assert.match(applicationCallers.targets[0].expr, /sum by \(caller\)/);
    assert.match(applicationCallers.targets[0].expr, /caller!=""/);
    assert.match(applicationCallers.description, /web\.members\.register/);
    assert.match(applicationCallers.description, /web\.deadlines\.renew/);
    assert.match(applicationCallers.description, /web\.payments\.collect/);
    assert.match(applicationCallers.description, /web\.staff\.create/);
    assert.equal(traceCoverage.type, 'stat');
    assert.match(traceCoverage.targets[0].expr, /sampled_trace="trace_id"/);
    assert.match(traceCoverage.targets[0].expr, /!=\s*`"route":"\/health"`/);
    assert.match(traceCoverage.targets[0].expr, /!=\s*`"route":"unmatched"`/);
    assert.doesNotMatch(traceCoverage.targets[0].expr, /"route":"\/unmatched"/);
    assert.match(traceCoverage.targets[0].expr, /sum\(count_over_time\([^)]*sampled_trace[^)]*\)\) or vector\(0\)/);
    assert.match(traceCoverage.targets[0].expr, /or vector\(0\)\)\) \/ sum\(count_over_time\(/);
    assert.doesNotMatch(traceCoverage.targets[0].expr.split('/ sum(count_over_time(')[1] ?? '', /vector\(0\)/);
    assert.match(traceCoverage.description, /Zero percent/);
    assert.match(applicationRoutes.targets[0].expr, /sum by \(route\)/);
    assert.match(applicationRoutes.targets[0].expr, /!=\s*`"route":"unmatched"`/);
    assert.doesNotMatch(applicationRoutes.targets[0].expr, /"route":"\/unmatched"/);
    assert.match(applicationReleaseLatency.targets[0].expr, /quantile_over_time\(0\.95/);
    assert.match(applicationReleaseLatency.targets[0].expr, /by \(release\)/);
    assert.equal(applicationThroughput.type, 'timeseries');
    assert.match(applicationThroughput.targets[0].expr, /sum by \(status_class\)/);
    for (const panel of [applicationCallers, traceCoverage, applicationRoutes, applicationReleaseLatency, applicationThroughput]) {
      assert.match(panel.description, /health|application/i);
      assert.match(panel.targets[0].expr, /deployment_environment_name="\$environment"/);
      for (const route of ['/health', '/health/', '/health/database', '/health/database/', '/v1/health', '/v1/health/', '/v1/health/database', '/v1/health/database/', 'unmatched']) {
        assert.ok(panel.targets[0].expr.includes(`"route":"${route}"`), `${panel.id} excludes ${route}`);
      }
      assert.ok(panel.targets[0].expr.includes('!= `"probe":"auth-api"`'), `${panel.id} excludes the auth probe`);
      assert.doesNotMatch(panel.targets[0].expr, /"route":"\/unmatched"/);
    }
    for (const { targets } of panels) {
      for (const { expr = '' } of targets) assert.doesNotMatch(expr, /"route":"\/unmatched"/);
    }
    for (const panel of panels.filter(({ id }) => id !== 30)) {
      for (const { expr = '' } of panel.targets) {
        if (!expr.includes('http.server.request.completed')) continue;
        for (const route of ['/health', '/health/', '/health/database', '/health/database/', '/v1/health', '/v1/health/', '/v1/health/database', '/v1/health/database/', 'unmatched']) {
          assert.ok(expr.includes(`"route":"${route}"`), `panel ${panel.id} excludes ${route}`);
        }
        assert.ok(expr.includes('!= `"probe":"auth-api"`'), `panel ${panel.id} excludes the auth probe`);
        assert.doesNotMatch(expr, /"route":"\/unmatched"/, `panel ${panel.id} uses the exact unmatched value`);
      }
    }
    assert.match(panel(30).targets[0].expr, /instance_first_request/);
    assert.doesNotMatch(panel(30).targets[0].expr, /"probe":"auth-api"/);
    assert.match(authByCategory.targets[0].expr, /sum by \(auth_failure\)/);
    assert.equal(authOutageVsDenial.targets.length, 3);
    assert.match(authOutageVsDenial.targets[0].expr, /jwks_unavailable\|verification_unavailable\|credential_gate_unavailable/);
    assert.match(authOutageVsDenial.targets[1].expr, /missing_bearer\|malformed_bearer\|invalid_token\|expired_token/);
    assert.match(authOutageVsDenial.targets[2].expr, /credential_gate_denied\|organization_denied\|permission_denied\|site_denied\|platform_admin_denied/);
    assert.match(authRoutesByRelease.targets[0].expr, /sum by \(auth_failure, route, release\)/);
    assert.match(authLogs.targets[0].expr, /auth_failure!=""/);
    const grouped = authOutageVsDenial.targets.flatMap(({ expr }) => /auth_failure=~"([^"]+)"/.exec(expr)[1].split('|'));
    assert.equal(new Set(grouped).size, grouped.length);
    const telemetry = readFileSync(new URL('../../apps/api/src/telemetry/telemetry.request.ts', import.meta.url), 'utf8');
    const emitted = [...telemetry.matchAll(/export type (?:AuthorizationDenial|AuthenticationFailure) =([^;]+);/g)]
      .flatMap(([, union]) => [...union.matchAll(/'([a-z_]+)'/g)].map(([, category]) => category));
    assert.ok(emitted.length >= 12, 'API auth failure categories were found');
    assert.deepEqual(emitted.filter((category) => category !== 'read_cancelled' && !grouped.includes(category)), []);
    for (const { targets } of panels) {
      for (const { expr = '' } of targets) {
        assert.doesNotMatch(expr, /auth_user_id|membership_id|organization_id|site_id|user_id|sql_text|customer_email/);
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
