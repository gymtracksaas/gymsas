import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
