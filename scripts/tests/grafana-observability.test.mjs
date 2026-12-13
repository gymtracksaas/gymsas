import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

function iteration(job, mocks) {
  const { spec } = JSON.parse(readFileSync(join(manifests, `gymtrack-${job}.json`), 'utf8'));
  const { script } = spec.settings.scripted ?? spec.settings.browser;
  const source = Buffer.from(script, 'base64').toString('utf8');
  const run = source
    .replace(/^import .*;$/gm, '')
    .replace('export const options', 'const options')
    .replace('export default async function', 'return async function');
  const check = (value, assertions) => Object.values(assertions).every((assertion) => assertion(value));
  const fail = (message) => { throw new Error(message); };
  const secrets = { get: async () => 'private-test-value' };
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
    for (const env of ['dev', 'prod']) {
      const rule = JSON.parse(readFileSync(join(directory, 'out', 'rules', `gymtrack-${env}-db-swap-pressure.json`), 'utf8'));
      const expression = rule.spec.expressions.A.model.expr;
      assert.match(expression, /node_vmstat_pswpin.*"signal", "swap"/);
      assert.match(expression, /node_vmstat_pgmajfault.*"signal", "fault"/);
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
    for (const { targets } of panels) {
      for (const { expr = '' } of targets) {
        assert.doesNotMatch(expr, /auth_user_id|membership_id|sql_text|customer_email/);
      }
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
