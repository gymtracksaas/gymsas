import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

function assertRejected(script, args, message, cwd, env) {
  const result = spawnSync(process.execPath, ['--', script, ...args], { cwd, env, encoding: 'utf8', timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
}

test('load runner rejects an env file outside the checkout', () => {
  const script = fileURLToPath(new URL('./run-load-test.mjs', import.meta.url));
  assertRejected(script, ['--env-file=../outside.env'], /--env-file must be inside the GymTrack checkout/);
});

function loadRunnerFixture(context) {
  const fixture = mkdtempSync(join(tmpdir(), 'gymtrack-perf-cli-'));
  context.after(() => rmSync(fixture, { recursive: true, force: true }));
  for (const file of [
    'scripts/perf/run-load-test.mjs',
    'scripts/dev/local-git.mjs',
    'scripts/qa/journey-environment.mjs',
    'tests/e2e/member-permissions/local-auth-server.ts',
    'tests/e2e/member-permissions/local-harness.ts',
    'tests/e2e/member-permissions/local-mail-server.ts',
    'tests/e2e/member-permissions/local-storage-server.ts',
    'apps/api/src/authorization/permission-catalog.ts',
    'apps/api/src/authorization/implemented-actions.ts',
  ]) {
    const destination = join(fixture, file);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(new URL(`../../${file}`, import.meta.url), destination);
  }
  return { fixture, script: join(fixture, 'scripts/perf/run-load-test.mjs') };
}

test('load runner distinguishes regular env files, missing defaults, and invalid entries', (context) => {
  const { fixture, script } = loadRunnerFixture(context);
  const hostedTarget = 'https://fixture.vercel.app';
  const hostedError = /Refusing to load test hosted target/;
  mkdirSync(join(fixture, 'config'));
  writeFileSync(join(fixture, 'config/load.env'), `GYMTRACK_LOAD_BASE_URL="${hostedTarget}"\n`);

  assertRejected(script, ['--env-file=config/load.env'], hostedError, fixture, {});
  assertRejected(script, [`--target=${hostedTarget}`], hostedError, fixture, {});
  assertRejected(script, ['--env-file=.env.loadtest'], /--env-file does not exist/, fixture, {});
  assertRejected(script, ['--env-file=config'], /--env-file must be a regular file/, fixture, {});
});

test('load runner rejects env file and parent symlinks', { skip: process.platform === 'win32' }, (context) => {
  const { fixture, script } = loadRunnerFixture(context);
  mkdirSync(join(fixture, 'config'));
  writeFileSync(join(fixture, 'config/load.env'), '');
  symlinkSync(join(fixture, 'config/load.env'), join(fixture, '.env.loadtest'));
  symlinkSync(join(fixture, 'config'), join(fixture, 'linked-config'), 'dir');

  assertRejected(script, [], /--env-file must be a regular file without symlinks/, fixture, {});
  assertRejected(script, ['--env-file=linked-config/load.env'], /--env-file must use checkout directories without symlinks/, fixture, {});
});

test('startup timer rejects an entry outside the API build layouts', () => {
  const script = fileURLToPath(new URL('./measure-api-startup.mjs', import.meta.url));
  assertRejected(script, ['--entry=package.json'], /--entry must select the bundled or unbundled API build/);
});

test('startup timer rejects an API build symlink', { skip: process.platform === 'win32' }, (context) => {
  const fixture = mkdtempSync(join(tmpdir(), 'gymtrack-perf-cli-'));
  context.after(() => rmSync(fixture, { recursive: true, force: true }));
  const source = fileURLToPath(new URL('./measure-api-startup.mjs', import.meta.url));
  const destination = join(fixture, 'scripts/perf/measure-api-startup.mjs');
  const target = join(fixture, 'alternate.mjs');
  mkdirSync(join(fixture, 'scripts/perf'), { recursive: true });
  mkdirSync(join(fixture, 'apps/api/dist/bundle'), { recursive: true });
  copyFileSync(source, destination);
  writeFileSync(target, '');
  symlinkSync(target, join(fixture, 'apps/api/dist/bundle/main.mjs'));
  assertRejected(destination, [], /--entry must be a regular API build file/, fixture);
});
