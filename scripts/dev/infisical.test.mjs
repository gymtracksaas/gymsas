import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cliEnv, runtimeEnv } from './infisical.mjs';
import targets from '../../docs/environments.json' with { type: 'json' };
const { dev } = targets;

const api = {
  SUPABASE_URL: dev.apiUrl,
  SUPABASE_PUBLISHABLE_KEY: 'fixture',
  DATABASE_URL: `postgresql://gymtrack_runtime.${dev.projectRef}:fixture@${dev.poolerHost}:6543/postgres?sslmode=require`,
  PORT: '3001',
  CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
};
const web = {
  NEXT_PUBLIC_SUPABASE_URL: dev.apiUrl,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'fixture',
  NEXT_PUBLIC_API_URL: 'http://localhost:3001',
};
const rows = (values) => Object.entries(values).map(([key, value]) => ({ key, value }));

test('DEV runtimes receive only their folder and minimal process settings', () => {
  for (const [app, values] of Object.entries({ api, web })) {
    const env = runtimeEnv(app, rows(values), { PATH: '/bin', INFISICAL_TOKEN: 'fixture', MIGRATION_DATABASE_URL: 'fixture', DATABASE_URL: 'fixture', SENTRY_AUTH_TOKEN: 'fixture' });
    assert.deepEqual(env, { PATH: '/bin', ...values });
    assert.throws(() => runtimeEnv(app, [], {}));
  }
});

test('DEV startup rejects an elevated role, another database host or a different auth target', () => {
  for (const database of [api.DATABASE_URL.replace('gymtrack_runtime', 'postgres'), api.DATABASE_URL.replace(dev.poolerHost, 'example.org')]) {
    assert.throws(() => runtimeEnv('api', rows({ ...api, DATABASE_URL: database }), {}));
  }
  assert.throws(() => runtimeEnv('web', rows({ ...web, NEXT_PUBLIC_SUPABASE_URL: 'https://example.org' }), {}));
});

test('hosted Observe secrets never reach local apps and local telemetry needs its own pair', () => {
  const hosted = { ...api, OBSERVE_ENABLED: 'true', OBSERVE_APP_KEY: 'hosted', OBSERVE_APP_SECRET: 'hosted' };
  assert.deepEqual(runtimeEnv('api', rows(hosted), {}), { ...api, OBSERVE_ENABLED: 'false' });
  const local = { OBSERVE_LOCAL_APP_KEY: 'local', OBSERVE_LOCAL_APP_SECRET: 'local' };
  assert.deepEqual(runtimeEnv('api', rows({ ...hosted, ...local }), {}), { ...api, ...local, OBSERVE_ENABLED: 'true' });
});

test('a name this branch does not list is skipped without stopping startup or printing its value', (context) => {
  const warn = context.mock.method(console, 'warn', () => {});
  const extra = { NEXT_PUBLIC_NEW_FLAG: 'private-marker', DATABASE_URL: 'private-marker', NODE_OPTIONS: 'private-marker' };
  assert.deepEqual(runtimeEnv('web', rows({ ...web, ...extra }), {}), web);
  const message = warn.mock.calls.map((call) => call.arguments.join(' ')).join(' ');
  for (const name of Object.keys(extra)) assert.match(message, new RegExp(name));
  assert.doesNotMatch(message, /private-marker/);
});

test('rejects duplicate and hidden values without printing them', () => {
  for (const entry of [
    { key: 'NEXT_PUBLIC_API_URL' },
    { key: 'NEXT_PUBLIC_POSTHOG_KEY', secretValueHidden: true },
  ]) {
    assert.throws(() => runtimeEnv('web', [...rows(web), { ...entry, value: 'private-marker' }], {}),
      (error) => !error.message.includes('private-marker'));
  }
});

test('machine credentials become a token without entering the command line or the app', () => {
  const machine = { PATH: '/bin', INFISICAL_UNIVERSAL_AUTH_CLIENT_ID: 'machine-id', INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET: 'machine-secret' };
  const calls = [];
  const session = cliEnv(machine, (...call) => {
    calls.push(call);
    return { status: 0, stdout: 'short-lived\n' };
  });
  assert.equal(session.INFISICAL_TOKEN, 'short-lived');
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0][1].join(' '), /machine-(id|secret)/);
  assert.deepEqual(runtimeEnv('web', rows(web), session), { PATH: '/bin', ...web });
});

test('an existing token or personal login skips machine sign-in and a refused one stops startup', () => {
  const never = () => assert.fail('unexpected sign-in');
  const machine = { INFISICAL_UNIVERSAL_AUTH_CLIENT_ID: 'machine-id', INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET: 'machine-secret' };
  for (const parent of [{}, { ...machine, INFISICAL_TOKEN: 'given' }]) assert.equal(cliEnv(parent, never), parent);
  for (const result of [{ status: 1, stdout: '', stderr: 'machine-secret' }, { status: null, stdout: null }, { status: 0, stdout: '\n' }]) {
    assert.throws(() => cliEnv(machine, () => result),
      (error) => /sign-in failed/.test(error.message) && !error.message.includes('machine-secret'));
  }
});
