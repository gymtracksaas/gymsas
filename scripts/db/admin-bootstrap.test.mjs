import test from 'node:test';
import assert from 'node:assert/strict';
import { bootstrapCli, bootstrapInput, grantPlatformAdmin, resolveAuthPrincipal, runBootstrap } from '../admin/bootstrap.mjs';

const id = '00000000-0000-4000-8000-000000000014';
const env = {
  GYMTRACK_TARGET_ENV: 'dev', GYMTRACK_BOOTSTRAP_OPERATOR_REF: id,
  MIGRATION_DATABASE_URL: 'postgresql://postgres.hlycqcypnlycidpgkkyb:synthetic@aws-1-eu-west-1.pooler.supabase.com:5432/postgres',
  SUPABASE_URL: 'https://hlycqcypnlycidpgkkyb.supabase.co', SUPABASE_SECRET_KEY: 'synthetic-secret',
};
const args = ['--email', 'admin@example.invalid', '--env', 'dev'];
const input = bootstrapInput(args, env);
const principal = { id, email: input.email, role: 'authenticated', aud: 'authenticated',
  is_anonymous: false, email_confirmed_at: '2026-01-01T00:00:00Z' };
const response = value => ({ ok: true, json: async () => value });
const auth = users => async url => response(url.includes('?') ? { users } : users[0]);

test('target, arguments and operator reference fail closed before Auth or database', async () => {
  for (const [argv, config] of [
    [args, { ...env, SUPABASE_URL: 'https://wrong.supabase.co' }],
    [args, { ...env, MIGRATION_DATABASE_URL: env.MIGRATION_DATABASE_URL.replace('hlycqcypnlycidpgkkyb', 'wrong') }],
    [args, { ...env, GYMTRACK_TARGET_ENV: 'prod' }],
    [args, { ...env, GYMTRACK_TARGET_ENV: undefined }],
    [args, { ...env, GYMTRACK_BOOTSTRAP_OPERATOR_REF: undefined }],
    [args, { ...env, SUPABASE_SECRET_KEY: '' }],
    [args, { ...env, CI: 'true' }],
    [args.slice(0, 3), env], [args.concat('--extra'), env],
    [['--email', input.email, '--env', 'prod'], { ...env, GYMTRACK_TARGET_ENV: 'prod' }],
  ]) {
    await assert.rejects(runBootstrap(argv, config, {
      resolveAuth: () => assert.fail('Auth must not be called'),
      connect: () => assert.fail('database must not be opened'),
    }));
  }
  const previousRuntime = process.env.DATABASE_URL;
  try {
    process.env.DATABASE_URL = env.MIGRATION_DATABASE_URL;
    assert.throws(() => bootstrapInput(args, env), /runtime credentials forbidden/);
  } finally {
    if (previousRuntime === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousRuntime;
  }
});

test('requires exactly one valid confirmed identity and refreshes it by ID', async () => {
  assert.equal(await resolveAuthPrincipal(input, 'synthetic', auth([principal])), id);
  for (const users of [[], [principal, { ...principal, id: '00000000-0000-4000-8000-000000000015' }],
    ...[
      { email_confirmed_at: null }, { email_confirmed_at: 'invalid' },
      { email_confirmed_at: '2999-01-01' }, { banned_until: '2999-01-01' },
      { banned_until: 'invalid' }, { deleted_at: '2026-01-01' },
      { role: 'service_role' }, { aud: 'service_role' }, { is_anonymous: true },
      { is_anonymous: undefined }, { id: 'invalid' },
    ].map(change => [{ ...principal, ...change }]),
  ]) await assert.rejects(resolveAuthPrincipal(input, 'synthetic', auth(users)));
  await assert.rejects(resolveAuthPrincipal(input, 'synthetic', async url =>
    response(url.includes('?') ? { users: [principal] } : { ...principal, email_confirmed_at: null })));
  await assert.rejects(resolveAuthPrincipal(input, 'synthetic', async () => ({ ok: false })));
  await assert.rejects(resolveAuthPrincipal(input, 'synthetic', async () => response({ users: 'invalid' })));
});

test('enumerates beyond first matching page; refuses duplicates and incomplete enumeration', async () => {
  const page = Array.from({ length: 1000 }, (_, n) => ({ ...principal,
    id: `synthetic-${n}`, email: `user${n}@example.invalid` }));
  page[0] = principal;
  const urls = [];
  const fetcher = async (url, options) => {
    urls.push(url);
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    return response(url.includes('page=1&') ? { users: page } : url.includes('page=2&') ? { users: [] } : principal);
  };
  assert.equal(await resolveAuthPrincipal(input, 'synthetic', fetcher), id);
  assert.equal(urls.length, 3);
  await assert.rejects(resolveAuthPrincipal(input, 'synthetic', async url => response({ users:
    url.includes('page=1&') ? page : [{ ...principal, id: '00000000-0000-4000-8000-000000000015' }] })));
  await assert.rejects(resolveAuthPrincipal(input, 'synthetic', async () => response({ users: page })));
});

function fakeDatabase(previous, failAudit = false) {
  const writes = [];
  const tx = async (strings, ...values) => {
    const query = strings.join('?');
    if (query.includes('session_user AS')) return [{ session_user: 'postgres', current_user: 'postgres' }];
    if (query.includes('SELECT revoked_at')) return previous ? [previous] : [];
    if (query.includes('INSERT')) {
      writes.push({ query, values });
      if (failAudit && query.includes('audit_events')) throw new Error('synthetic audit failure');
    }
    return [];
  };
  tx.json = value => value;
  return { writes, begin: async callback => callback(tx), end: async () => {} };
}

test('create, restore and active no-op record operator audit; no-op preserves grant', async () => {
  for (const [previous, expected] of [[undefined, 'created'], [{ revoked_at: new Date() }, 'restored'], [{ revoked_at: null }, 'unchanged']]) {
    const db = fakeDatabase(previous);
    assert.equal(await grantPlatformAdmin(db, input, id), expected);
    assert.equal(db.writes.length, expected === 'unchanged' ? 1 : 2);
    const audit = db.writes.at(-1);
    assert.equal(audit.values[0], id);
    assert.equal(audit.values[1].operator_ref, id);
    assert.equal(audit.values[1].database_session_user, 'postgres');
    assert.equal(audit.values[1].outcome, expected);
    assert.ok(!JSON.stringify(audit).includes(input.email));
  }
  await assert.rejects(grantPlatformAdmin(fakeDatabase(undefined, true), input, id));
});

test('Auth failure never opens DB; CLI suppresses sensitive raw errors and success identity', async () => {
  const messages = [];
  const output = { log: value => messages.push(value), error: value => messages.push(value) };
  assert.equal(await bootstrapCli(args, env, {
    resolveAuth: () => { throw new Error(`${input.email} ${id} ${env.SUPABASE_SECRET_KEY} ${env.MIGRATION_DATABASE_URL}`); },
    connect: () => assert.fail('database must not be opened'),
  }, output), 1);
  assert.equal(await bootstrapCli(args, env, {
    resolveAuth: async () => id, connect: () => fakeDatabase(),
  }, output), 0);
  let closed = false;
  assert.equal(await bootstrapCli(args, env, {
    resolveAuth: async () => id,
    connect: () => ({ begin: async () => { throw new Error(env.MIGRATION_DATABASE_URL); },
      end: async () => { closed = true; } }),
  }, output), 1);
  assert.equal(closed, true);
  for (const secret of [input.email, id, env.SUPABASE_SECRET_KEY, env.MIGRATION_DATABASE_URL]) assert.ok(!messages.join('\n').includes(secret));
});
