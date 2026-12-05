import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const script = resolve('tests/e2e/preflight.ts');
const manifest = readFileSync(resolve('package.json'));
const pinnedPnpm = JSON.parse(manifest).packageManager.split('@')[1];
const toolRoot = mkdtempSync(join(tmpdir(), 'qa-preflight-tools-'));
const browsers = join(toolRoot, 'browsers');
const bin = join(toolRoot, 'bin');
after(() => rmSync(toolRoot, { recursive: true, force: true }));

if (process.platform !== 'win32') fakePnpm(bin, pinnedPnpm);

function prepareBrowser() {
  const moduleUrl = pathToFileURL(resolve('node_modules/@playwright/test/index.mjs')).href;
  const executable = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { chromium } from ${JSON.stringify(moduleUrl)}; process.stdout.write(chromium.executablePath());`],
  { env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsers }, encoding: 'utf8', timeout: 10000 });
  assert.equal(executable.status, 0, executable.stderr);
  mkdirSync(dirname(executable.stdout), { recursive: true });
  writeFileSync(executable.stdout, 'synthetic presence only; never launched');
}

let browserPrepared = false;

function run(values = {}, args = [], file, prepared = false, before = () => {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'qa-preflight-'));
  try {
    if (prepared) {
      writeFileSync(join(cwd, 'package.json'), manifest);
      for (const path of ['node_modules/@playwright/test/package.json', 'apps/api/node_modules/oxlint/bin/oxlint', 'apps/web/node_modules/next/dist/bin/next', 'apps/api/dist/main.js', 'apps/web/.next/BUILD_ID']) {
        const target = join(cwd, path);
        mkdirSync(join(target, '..'), { recursive: true });
        writeFileSync(target, 'synthetic presence only');
      }
    }
    if (file) writeFileSync(join(cwd, '.env.qa'), file);
    before(cwd);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('E2E_') && !name.startsWith('NEXT_PUBLIC_')));
    const childEnv = {
      ...env,
      ...(process.platform !== 'win32' ? { PATH: bin } : {}),
      PLAYWRIGHT_BROWSERS_PATH: prepared ? browsers : join(cwd, 'browsers'),
      ...values,
    };
    if (prepared && !browserPrepared) {
      prepareBrowser();
      browserPrepared = true;
    }
    const result = spawnSync(process.execPath, ['--experimental-strip-types', script, ...args], {
      cwd, env: childEnv, encoding: 'utf8', timeout: 20000,
    });
    assert.equal(result.error, undefined);
    return { status: result.status, output: result.stdout + result.stderr };
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

test('missing preparation reports safe names and separates account acceptance', () => {
  const result = run();
  assert.equal(result.status, 1);
  for (const name of ['apps/api/dist/main.js', 'apps/web/.next/BUILD_ID', 'NEXT_PUBLIC_API_URL', 'E2E_START_SERVERS', 'NOT CHECKED: dedicated-account', 'PREPARATION ONLY']) assert.ok(result.output.includes(name), name);
});

test('invalid origins never expose supplied URL credentials or values', () => {
  for (const name of ['E2E_WEB_BASE_URL', 'E2E_API_BASE_URL', 'NEXT_PUBLIC_API_URL']) {
    for (const secret of ['secret-invalid-url-value', 'https://private-user:private-password@example.invalid/']) {
      const result = run({ [name]: secret });
      assert.equal(result.status, 1);
      assert.ok(result.output.includes(name));
      for (const value of [secret, 'private-password', 'private-user']) assert.ok(!result.output.includes(value));
    }
  }
});

test('reports one status per build variable and never a value', () => {
  const result = run({ NEXT_PUBLIC_API_URL: 'http://private-user:private-password@127.0.0.1:3101/x?y=1' });
  const lines = result.output.split('\n').filter((line) => line.includes('NEXT_PUBLIC_API_URL'));
  assert.deepEqual(lines, ['INVALID: NEXT_PUBLIC_API_URL']);
  assert.ok(!result.output.includes('private-password'));
  assert.ok(!result.output.includes('private-user'));
});

test('account preparation fails closed with missing fixture names and no passwords', () => {
  const result = run({ E2E_OWNER_PASSWORD: 'sentinel-private-password' }, ['--accounts']);
  assert.equal(result.status, 1);
  assert.ok(result.output.includes('E2E_MANAGER_PASSWORD'));
  assert.ok(result.output.includes('E2E_ALLOW_FIXTURE_AUTH=1'));
  assert.ok(!result.output.includes('sentinel-private-password'));
});

test('loads .env.qa as data and rejects invalid timeout without echoing values', () => {
  const result = run({}, [], 'E2E_TIMEOUT_MS=private-invalid-timeout\n');
  assert.equal(result.status, 1);
  assert.ok(result.output.includes('E2E_TIMEOUT_MS'));
  assert.ok(!result.output.includes('private-invalid-timeout'));
});

test('unknown arguments are rejected without echoing input', () => {
  const result = run({}, ['private-argument']);
  assert.equal(result.status, 2);
  assert.ok(!result.output.includes('private-argument'));
});

function fakePnpm(directory, version) {
  mkdirSync(directory, { recursive: true });
  const file = join(directory, 'pnpm');
  writeFileSync(file, `#!/bin/sh\necho ${version}\n`);
  chmodSync(file, 0o755);
}

test('ignores relative PATH entries when probing pnpm', () => {
  const result = run({ PATH: '.' }, [], undefined, false, (cwd) => fakePnpm(cwd, pinnedPnpm));
  assert.ok(result.output.includes('MISSING: pnpm (package.json packageManager)'), result.output);
});

test('probes pnpm from absolute PATH entries and compares the pinned version', { skip: process.platform === 'win32' }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'qa-preflight-bin-'));
  try {
    fakePnpm(directory, pinnedPnpm);
    const matching = run({ PATH: directory });
    assert.ok(matching.output.includes('READY: pnpm (package.json packageManager)'), matching.output);
    fakePnpm(directory, '0.0.1');
    const mismatched = run({ PATH: directory });
    assert.ok(mismatched.output.includes('MISSING: pnpm (package.json packageManager)'), mismatched.output);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('complete account configuration reuses provider safety without leaking malformed input', () => {
  const fixtures = {
    E2E_ENVIRONMENT: 'qa', E2E_ALLOW_FIXTURE_AUTH: '1', E2E_START_SERVERS: '1',
    E2E_SUPABASE_URL: 'private-invalid-provider',
    E2E_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic',
    E2E_FOREIGN_ORGANIZATION_ID: '22222222-2222-4222-8222-222222222222',
  };
  for (const role of ['OWNER', 'MANAGER', 'ADMIN', 'PROVISIONING_OWNER', 'SUSPENDED_OWNER']) {
    fixtures[`E2E_${role}_EMAIL`] = `${role}@example.invalid`;
    fixtures[`E2E_${role}_PASSWORD`] = 'private-fixture-password';
    if (role !== 'ADMIN') fixtures[`E2E_${role}_ORGANIZATION_ID`] = '11111111-1111-4111-8111-111111111111';
  }
  const invalid = run(fixtures, ['--accounts']);
  assert.equal(invalid.status, 1);
  assert.ok(invalid.output.includes('Invalid QA origin: E2E_SUPABASE_URL'));
  assert.ok(!invalid.output.includes('private-invalid-provider'));
  assert.ok(!invalid.output.includes('private-fixture-password'));
  const valid = run({ ...fixtures, E2E_SUPABASE_URL: 'https://synthetic.example.invalid' }, ['--accounts']);
  assert.ok(!valid.output.includes('INVALID:'));
  assert.ok(!valid.output.includes('MISSING: E2E_'));
  assert.ok(valid.output.includes('PREPARATION ONLY'));
});

const managed = {
  E2E_START_SERVERS: '1',
  NEXT_PUBLIC_SUPABASE_URL: 'https://synthetic.example.invalid',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_synthetic',
  NEXT_PUBLIC_API_URL: 'http://127.0.0.1:3101',
};

for (const name of ['E2E_WEB_BASE_URL', 'E2E_API_BASE_URL']) {
  for (const value of ['https://127.0.0.1:3100', 'http://127.0.0.1', 'http://127.0.0.1:80', 'http://localhost:3100', 'http://127.0.0.1:0', 'http://127.0.0.1:00000']) {
    test(`managed preflight rejects ${name}=${value}`, () => {
      const result = run({ ...managed, [name]: value }, [], undefined, true);
      assert.equal(result.status, 1);
      assert.ok(result.output.includes('Managed QA origins require HTTP, IPv4 loopback and explicit non-default ports'));
    });
  }
}

test('managed preflight accepts default and custom configured startup origins', () => {
  for (const origins of [{}, { E2E_WEB_BASE_URL: 'http://127.0.0.1:4200', E2E_API_BASE_URL: 'http://127.0.0.1:4201' }, { E2E_WEB_BASE_URL: 'http://127.0.0.1:00001', E2E_API_BASE_URL: 'http://127.0.0.1:65535' }, { E2E_WEB_BASE_URL: 'http://127.0.0.1:65535', E2E_API_BASE_URL: 'http://127.0.0.1:00001' }]) {
    const result = run({ ...managed, ...origins }, [], undefined, true);
    assert.equal(result.status, 0, result.output);
    assert.ok(!result.output.includes('INVALID:'));
  }
});

test('managed preflight rejects web and API sharing a port', () => {
  const result = run({
    ...managed,
    E2E_WEB_BASE_URL: 'http://127.0.0.1:03101',
    E2E_API_BASE_URL: 'http://127.0.0.1:3101',
  }, [], undefined, true);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.output.includes('Managed QA origins require distinct web and API ports'));
});

for (const name of ['E2E_WEB_BASE_URL', 'E2E_API_BASE_URL']) {
  test(`managed preflight rejects out-of-range ${name}`, () => {
    const result = run({ ...managed, [name]: 'http://127.0.0.1:65536' }, [], undefined, true);
    assert.equal(result.status, 1, result.output);
    assert.ok(result.output.includes(`Invalid QA origin: ${name}`));
  });
}
