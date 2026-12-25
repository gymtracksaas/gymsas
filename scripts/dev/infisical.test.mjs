import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cliEnv, connect, describeMachine, load, pickKeys, runtimeEnv } from './infisical.mjs';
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

const repository = fileURLToPath(new URL('../../', import.meta.url));
const dotenv = (values) => Object.entries(values).map(([key, value]) => `${key}='${value}'\n`).join('');

function machine(context, files = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'gymtrack-env-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, file)), { recursive: true });
    writeFileSync(join(directory, file), text);
  }
  return { directory, base: pathToFileURL(`${directory}/`) };
}

test('a machine without Infisical starts on its own env files and never calls the CLI', (context) => {
  const warn = context.mock.method(console, 'warn', () => {});
  const run = () => assert.fail('unexpected CLI call');
  const parent = { PATH: '/bin', INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET: 'private-marker' };
  const shared = machine(context, { '.env.dev': dotenv({ ...api, ...web, MIGRATION_DATABASE_URL: 'private-marker' }) });
  assert.deepEqual(load('api', parent, connect(parent, run), { ...shared, run }).env, { PATH: '/bin', ...api });
  assert.deepEqual(load('web', parent, connect(parent, run), { ...shared, run }).env, { PATH: '/bin', ...web });
  const own = machine(context, { 'apps/api/.env': dotenv({ ...api, DATABASE_URL: 'postgresql://localhost/mine' }) });
  assert.deepEqual(load('api', { ...parent, PORT: '4001' }, connect(parent, run), { ...own, run }).env,
    { ...api, DATABASE_URL: 'postgresql://localhost/mine', PORT: '4001', PATH: '/bin' });
  assert.doesNotMatch(JSON.stringify(warn.mock.calls.map((call) => call.arguments)), /private-marker/);
});

test('local files with hosted Observe settings still start and PROD targets never do', (context) => {
  context.mock.method(console, 'warn', () => {});
  context.mock.method(console, 'log', () => {});
  const hosted = { ...api, OBSERVE_ENABLED: 'true', OBSERVE_APP_KEY: 'hosted', OBSERVE_APP_SECRET: 'hosted' };
  const start = (app, files, parent = {}) => load(app, parent, connect(parent), machine(context, files)).env;
  assert.equal(start('api', { 'apps/api/.env': dotenv(hosted) }).OBSERVE_ENABLED, 'false');
  assert.equal(start('api', { '.env.dev': dotenv(hosted) }).OBSERVE_ENABLED, 'false');
  const pair = { OBSERVE_LOCAL_APP_KEY: 'local', OBSERVE_LOCAL_APP_SECRET: 'local' };
  assert.equal(start('api', { 'apps/api/.env': dotenv({ ...hosted, ...pair }) }).OBSERVE_ENABLED, 'true');
  const parent = { INFISICAL_PROJECT_ID: 'project', INFISICAL_TOKEN: 'given' };
  const both = { ...machine(context, { 'apps/api/.env': dotenv(hosted) }), run: () => ({ status: 0, stdout: JSON.stringify(rows(api)) }) };
  assert.equal(load('api', parent, connect(parent), both).env.OBSERVE_ENABLED, 'false');
  const production = targets.prod.apiUrl;
  for (const [app, files] of [
    ['api', { 'apps/api/.env': `SUPABASE_URL=${production}` }],
    ['web', { 'apps/web/.env.local': 'NEXT_PUBLIC_API_URL=local', 'apps/web/.env': `NEXT_PUBLIC_SUPABASE_URL=${production}` }],
  ]) assert.throws(() => start(app, files), /points to PROD/);
  assert.throws(() => start('api', { '.env.dev': 'PORT=3001' }), /not set up on this machine.*\.env\.dev cannot run apps\/api/);
});

test('a linked worktree uses the .env.dev of its main checkout', (context) => {
  context.mock.method(console, 'warn', () => {});
  const { directory } = machine(context, { 'main/.env.dev': dotenv({ ...api, GRAFANA_TOKEN: 'main' }) });
  const main = join(directory, 'main');
  const env = { PATH: process.env.PATH, HOME: directory, GIT_CONFIG_NOSYSTEM: '1' };
  for (const args of [['init', '-q'], ['-c', 'user.name=t', '-c', 'user.email=t@example.org', 'commit', '-qm', 'first', '--allow-empty'], ['worktree', 'add', '-q', '../linked']]) {
    const result = spawnSync('git', args, { cwd: main, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
  const linked = { base: pathToFileURL(`${join(directory, 'linked')}/`) };
  assert.equal(load('api', {}, connect({}), linked).source, '.env.dev');
  assert.deepEqual(pickKeys(['GRAFANA_TOKEN'], {}, connect({}), linked), { GRAFANA_TOKEN: 'main' });
  assert.match(describeMachine({}, linked.base), /^using your local env files/);
});

test('Infisical wins when it works and any failure falls back to the local file', (context) => {
  const warn = context.mock.method(console, 'warn', () => {});
  context.mock.method(console, 'log', () => {});
  const parent = { INFISICAL_PROJECT_ID: 'project', INFISICAL_TOKEN: 'given' };
  const both = machine(context, { 'apps/web/.env.local': dotenv(web) });
  const answer = (result) => load('web', parent, connect(parent), { ...both, run: () => result });
  const working = answer({ status: 0, stdout: JSON.stringify(rows(web)) });
  assert.equal(working.source, 'Infisical');
  assert.deepEqual(working.env, web);
  assert.match(warn.mock.calls.at(-1).arguments[0], /Infisical values win/);
  for (const result of [{ status: 1, stdout: '' }, { status: null, stdout: null }, { status: 0, stdout: '{}' }, { status: 0, stdout: '[]' }]) {
    const fallback = answer(result);
    assert.equal(fallback.source, 'apps/web/.env.local');
    assert.deepEqual(fallback.env, web);
  }
  const empty = machine(context);
  assert.throws(() => load('web', {}, connect({}), empty), /not set up on this machine.*No local env file.*README/);
});

test('legacy shared files cannot inject operational credentials or redirect local web traffic', (context) => {
  context.mock.method(console, 'warn', () => {});
  context.mock.method(console, 'log', () => {});
  const extra = { INFISICAL_TOKEN: 'private-marker', MIGRATION_DATABASE_URL: 'private-marker', GRAFANA_TOKEN: 'private-marker' };
  const stale = { GYMTRACK_API_URL: 'https://api.gymtrack.space' };
  const files = machine(context, {
    'apps/api/.env': dotenv({ ...api, ...extra }),
    'apps/web/.env.local': dotenv({ ...web, ...extra, ...stale }),
  });
  const local = load('api', { GH_TOKEN: 'private-marker' }, connect({}), files);
  assert.doesNotMatch(JSON.stringify(local.env), /private-marker/);
  assert.throws(() => load('web', {}, connect({}), files), /unsafe|PROD/);
  for (const [app, settings] of Object.entries({ api, web })) {
    const run = () => ({ status: 0, stdout: JSON.stringify(rows(settings)) });
    const selected = load(app, {}, { session: {} }, { ...files, run });
    assert.equal(selected.source, 'Infisical');
    for (const key of Object.keys(extra)) assert.equal(selected.env[key], '');
    if (app === 'web') assert.equal(selected.env.GYMTRACK_API_URL || selected.env.NEXT_PUBLIC_API_URL, web.NEXT_PUBLIC_API_URL);
  }
});

test('a key is found by name in Infisical, then in .env.dev, and a missing one is named without values', (context) => {
  const files = machine(context, { '.env.dev': dotenv({ GRAFANA_TOKEN: 'local', SENTRY_API_TOKEN: 'local', VERCEL_TOKEN: 'private-marker' }) });
  const secret = (secretKey, secretValue) => ({ secretKey, secretValue });
  const access = { session: { INFISICAL_PROJECT_ID: 'project' } };
  const run = () => ({ status: 0, stdout: JSON.stringify([secret('GRAFANA_TOKEN', 'cloud'), secret('PORT', '1'), secret('PORT', '2')]) });
  assert.deepEqual(pickKeys(['GRAFANA_TOKEN', 'SENTRY_API_TOKEN'], {}, access, { ...files, run }), { GRAFANA_TOKEN: 'cloud', SENTRY_API_TOKEN: 'local' });
  assert.deepEqual(pickKeys(['GRAFANA_TOKEN'], {}, connect({}), files), { GRAFANA_TOKEN: 'local' });
  assert.deepEqual(pickKeys(['GRAFANA_TOKEN'], { GRAFANA_TOKEN: 'given' }, access, { ...files, run: () => assert.fail('unexpected CLI call') }), { GRAFANA_TOKEN: 'given' });
  assert.throws(() => pickKeys(['PORT'], {}, access, { ...files, run }), /PORT has different values/);
  assert.throws(() => pickKeys(['MISSING_KEY'], {}, connect({}), files),
    (error) => /MISSING_KEY/.test(error.message) && !error.message.includes('private-marker'));
});

test('the machine check separates Infisical, local files and nothing', (context) => {
  const bin = machine(context, { infisical: '' });
  const local = machine(context, { '.env.dev': '' });
  const empty = machine(context);
  const ready = { INFISICAL_PROJECT_ID: 'project', PATH: ['/missing', bin.directory].join(delimiter) };
  assert.match(describeMachine(ready, local.base), /^Infisical CLI and project ID found/);
  assert.match(describeMachine({ ...ready, PATH: '/missing' }, local.base), /^using your local env files/);
  assert.match(describeMachine({}, local.base), /^using your local env files/);
  assert.match(describeMachine({}, empty.base), /^not set up/);
});

test('pull and push report new names, never start the CLI, never block and leave env files alone', { skip: process.platform === 'win32' }, (context) => {
  const { directory } = machine(context, { 'remote/.keep': '', 'bin/infisical': '#!/bin/sh\ntouch "$CALLED"\nexit 1\n', '.gitconfig': '[user]\nname=t\nemail=t@example.org\n' });
  chmodSync(join(directory, 'bin/infisical'), 0o755);
  symlinkSync(process.execPath, join(directory, 'bin/node'));
  const called = join(directory, 'called');
  const env = { HOME: directory, PATH: `${join(directory, 'bin')}${delimiter}/usr/bin${delimiter}/bin`, GIT_CONFIG_NOSYSTEM: '1', INFISICAL_PROJECT_ID: 'project', CALLED: called };
  const run = (cwd, command, ...args) => {
    const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout + result.stderr;
  };
  const [remote, author, teammate] = ['remote', 'author', 'teammate'].map((name) => join(directory, name));
  run(remote, 'git', 'init', '-q', '--bare', '-b', 'develop');
  run(directory, 'git', 'clone', '-q', remote, author);
  run(author, 'git', 'switch', '-q', '-c', 'develop');
  for (const file of ['.githooks', 'scripts/dev/infisical.mjs', 'scripts/dev/install-hooks.mjs', 'scripts/dev/local-git.mjs', 'docs/environments.json', 'apps/api/.env.example', 'apps/web/.env.example']) {
    cpSync(join(repository, file), join(author, file), { recursive: true });
  }
  writeFileSync(join(author, '.gitignore'), '.env.dev\n');
  const commit = () => { run(author, 'git', 'add', '-A'); run(author, 'git', 'commit', '-qm', 'change'); };
  commit();
  run(author, 'git', 'push', '-q', 'origin', 'develop');
  run(directory, 'git', 'clone', '-q', remote, teammate);
  for (const clone of [author, teammate]) run(clone, 'node', 'scripts/dev/install-hooks.mjs');
  assert.equal(run(author, 'git', 'config', 'core.hooksPath').trim(), '.githooks');
  writeFileSync(join(teammate, '.env.dev'), 'NEXT_PUBLIC_NEW_FLAG=private-marker\n');

  writeFileSync(join(author, 'apps/web/.env.example'), `${readFileSync(join(author, 'apps/web/.env.example'), 'utf8')}\nNEXT_PUBLIC_NEW_FLAG=\n`);
  commit();
  assert.match(run(author, 'git', 'push', 'origin', 'develop'), /Infisical CLI and project ID found[\s\S]*new for apps\/web: NEXT_PUBLIC_NEW_FLAG/);
  delete env.INFISICAL_PROJECT_ID;
  const pulled = run(teammate, 'git', 'pull', 'origin', 'develop');
  assert.match(pulled, /using your local env files[\s\S]*new for apps\/web: NEXT_PUBLIC_NEW_FLAG/);
  assert.doesNotMatch(pulled, /private-marker/);
  assert.equal(readFileSync(join(teammate, '.env.dev'), 'utf8'), 'NEXT_PUBLIC_NEW_FLAG=private-marker\n');

  run(author, 'git', 'branch', 'outgoing');
  run(author, 'git', 'push', '-q', 'origin', 'outgoing');
  run(author, 'git', 'switch', '-q', 'outgoing');
  const example = join(author, 'apps/web/.env.example');
  writeFileSync(example, readFileSync(example, 'utf8') + '\nNEXT_PUBLIC_OUTGOING=\n');
  commit();
  run(author, 'git', 'switch', '-q', 'develop');
  writeFileSync(example, readFileSync(example, 'utf8') + '\nNEXT_PUBLIC_UNCOMMITTED=\n');
  const pushed = run(author, 'git', 'push', 'origin', 'outgoing');
  assert.match(pushed, /NEXT_PUBLIC_OUTGOING/);
  assert.doesNotMatch(pushed, /NEXT_PUBLIC_UNCOMMITTED/);
  for (const flag of ['CI', 'VERCEL']) {
    env[flag] = '1';
    for (const hook of ['post-merge', 'post-rewrite', 'pre-push']) {
      assert.equal(run(author, 'sh', '.githooks/' + hook, 'rebase'), '');
    }
    delete env[flag];
  }
  writeFileSync(join(author, 'scripts/dev/infisical.mjs'), 'broken(');
  commit();
  run(author, 'git', 'push', '-q', 'origin', 'develop');
  run(teammate, 'git', 'pull', '-q', 'origin', 'develop');
  assert.throws(() => readFileSync(called), { code: 'ENOENT' });
});

test('hook installation keeps an existing hook setup and skips CI', { skip: process.platform === 'win32' }, (context) => {
  const installer = join(repository, 'scripts/dev/install-hooks.mjs');
  const install = (files, extra = {}, setup = []) => {
    const { directory } = machine(context, files);
    const env = { HOME: directory, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', ...extra };
    const git = (...args) => spawnSync('git', args, { cwd: directory, env, encoding: 'utf8' }).stdout.trim();
    git('init', '-q');
    if (setup.length) git(...setup);
    assert.equal(spawnSync(process.execPath, [installer], { cwd: directory, env: { ...env, PATH: '' } }).status, 0);
    return git('config', '--get', 'core.hooksPath');
  };
  assert.equal(install(), '.githooks');
  assert.equal(install({}, { CI: 'true' }), '');
  assert.equal(install({}, {}, ['config', 'core.hooksPath', 'mine']), 'mine');
  assert.equal(install({ '.git/hooks/pre-push': '#!/bin/sh\n' }), '');
});
