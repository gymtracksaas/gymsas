import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve('tests/e2e/preflight.ts');
function run(values = {}, args = [], file) {
  const cwd = mkdtempSync(join(tmpdir(), 'qa-preflight-'));
  try {
    if (file) writeFileSync(join(cwd, '.env.qa'), file);
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('E2E_') && !name.startsWith('NEXT_PUBLIC_')));
    const result = spawnSync(process.execPath, ['--experimental-strip-types', script, ...args], {
      cwd, env: { ...env, ...values }, encoding: 'utf8', timeout: 20000,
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
