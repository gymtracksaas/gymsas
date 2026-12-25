import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepareBuild } from '../qa/build-provenance.mjs';
import { journeyEnvironment } from '../qa/journey-environment.mjs';
import { pnpmPath } from '../qa/pnpm-path.mjs';

const require = createRequire(import.meta.url);
const cli = require.resolve('@playwright/test/cli');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'gymtrack-journey-selection-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, contents) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };
  mkdirSync(join(root, 'scripts/qa'), { recursive: true });
  for (const file of ['run-journeys.mjs', 'prove-journey.mjs', 'journey-results.mjs', 'pnpm-path.mjs', 'journey-environment.mjs', 'build-provenance.mjs']) {
    copyFileSync(fileURLToPath(new URL(`../qa/${file}`, import.meta.url)), join(root, 'scripts/qa', file));
  }
  mkdirSync(join(root, 'scripts/dev'), { recursive: true });
  copyFileSync(fileURLToPath(new URL('../dev/local-git.mjs', import.meta.url)), join(root, 'scripts/dev/local-git.mjs'));
  put('.gitignore', '.cache/\nnode_modules/\ndist/\n.next/\n.env*\n');
  put('apps/api/src/main.ts', 'export {};');
  put('apps/web/src/page.tsx', 'export {};');
  put('node_modules/@playwright/test/package.json', '{"type":"module","exports":"./index.js"}');
  put('node_modules/@playwright/test/index.js', 'export const chromium = { executablePath: () => process.execPath };');
  put('tests/e2e/member-permissions/local-harness.ts', 'export function startJourneyTemplate() { throw new Error("Database startup reached"); }');
  put('playwright.config.ts', "export default { testDir: './tests/e2e', projects: [{ name: 'selected' }] };");
  const spec = `import { test } from ${JSON.stringify(require.resolve('@playwright/test'))}; test('known case', () => {});`;
  for (const file of ['present', 'second']) put(`tests/e2e/${file}.spec.ts`, spec);
  put('tests/e2e/skipped.spec.ts', `import { test } from ${JSON.stringify(require.resolve('@playwright/test'))}; test.skip('skipped case', () => {});`);
  put('pnpm.cjs', `
    const args = process.argv.slice(2);
    if (args[0] === '--version') console.log('11.15.0');
    else if (args[0] === 'exec' && args.includes('--list')) {
      const cli = ${JSON.stringify(cli)};
      process.argv = [process.execPath, cli, ...args.slice(2)];
      require(cli);
    }
    else if (args[0]?.startsWith('build:') && require('node:fs').existsSync('build-success')) {
      const { mkdirSync, writeFileSync } = require('node:fs');
      const api = args[0] === 'build:api';
      const output = api ? 'apps/api/dist' : 'apps/web/.next';
      if (process.env.NEXT_PUBLIC_SENTRY_ENABLED !== 'false' || process.env.SENTRY_AUTH_TOKEN !== '' || process.env.VERCEL_ENV !== '') {
        throw new Error('Telemetry build environment was not neutralized');
      }
      mkdirSync(output, { recursive: true });
      writeFileSync(output + (api ? '/main.js' : '/BUILD_ID'), 'fixture');
    }
    else if (args[0] === 'build:api') process.exitCode = 23;
    else if (args[0] === 'build:web') process.exitCode = 0;
    else throw new Error('Unexpected command: ' + args.join(' '));
  `);
  put('prerequisites.mjs', `
    import net from 'node:net';
    import childProcess from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    const exec = childProcess.execFileSync;
    childProcess.execFileSync = (file, ...args) => /pg_ctl(?:[.]exe)?$/.test(file) ? 'pg_ctl (PostgreSQL) 17.4' : exec(file, ...args);
    let nextPort = 41000;
    net.createServer = () => {
      let bound = 0;
      return {
        once() {},
        listen(port, hostOrReady, maybeReady) {
          bound = port === 0 ? nextPort++ : port;
          (typeof hostOrReady === 'function' ? hostOrReady : maybeReady)();
        },
        address() { return { port: bound }; },
        close(done) { done(); },
      };
    };
    syncBuiltinESMExports();
  `);
  for (const program of ['initdb', 'pg_ctl', 'psql']) put(`pg/${program}${process.platform === 'win32' ? '.exe' : ''}`, '');
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture');
  return root;
}

function runJourney(root, output, args, postgres = 'missing-postgres', nodeArgs = []) {
  return spawnSync(process.execPath, [...nodeArgs, 'scripts/qa/run-journeys.mjs', '--output', output, ...args], {
    cwd: root,
    env: { ...process.env, PNPM_HOME: '', LOCALAPPDATA: '', npm_execpath: join(root, 'pnpm.cjs'), GYMTRACK_TEST_PG_BIN: join(root, postgres) },
    encoding: 'utf8',
    timeout: 15000,
  });
}

test('invalid Playwright project, file and case fail before builds or PostgreSQL', t => {
  const root = fixture(t);
  for (const [i, args, message] of [
    [0, ['--project=missing'], /Project.*missing/i],
    [1, ['--project=selected', 'missing.spec.ts'], /No tests found/],
    [2, ['--project=selected', '--grep', '^missing case$'], /No tests found/],
    [3, ['--project=selected', 'present.spec.ts', '--selected-file', 'tests/e2e/second.spec.ts'], /No runnable Playwright cases discovered in selected file/],
    [4, ['--project=selected', 'skipped.spec.ts'], /Playwright selection did not discover runnable cases/],
    [5, ['--project=selected', 'present.spec.ts', 'skipped.spec.ts', '--selected-file', 'tests/e2e/present.spec.ts', '--selected-file', 'tests/e2e/skipped.spec.ts'], /No runnable Playwright cases discovered in selected file/],
    [6, ['--project=selected', 'present.spec.ts', '--selected-file', 'tests/e2e/present.spec.ts'], /Missing PostgreSQL program/],
  ]) {
    const output = join(root, '.cache', String(i));
    const result = runJourney(root, output, args);
    assert.equal(result.status, 1, result.error ?? result.stderr);
    const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
    assert.match(result.stdout + result.stderr + readFileSync(join(output, 'selection.log'), 'utf8'), message);
    assert.equal(manifest.cleanup, 'no resources started');
    assert.equal(manifest.phases.length, 1);
    assert.ok(manifest.phases[0].command.includes('--list'));
    assert.equal(existsSync(join(output, 'build-api.log')), false);
  }
});

test('a failed cold API build prevents the web build and database startup', t => {
  const root = fixture(t);
  const output = join(root, '.cache', 'serial-build');
  const result = runJourney(root, output, ['--project=selected', '--rebuild'], 'pg', ['--import', './prerequisites.mjs']);
  assert.equal(result.status, 23, result.error ?? result.stderr);
  assert.match(result.stderr, /api build failed/);
  const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
  assert.equal(manifest.cleanup, 'no resources started');
  assert.equal(manifest.phases.length, 2);
  assert.ok(manifest.phases[0].command.includes('--list'));
  assert.deepEqual(manifest.phases[1].command, ['build:api']);
  assert.equal(existsSync(join(output, 'build-web.log')), false);
});

test('parallel builds complete before a failed build stops browser acceptance', t => {
  const root = fixture(t);
  const output = join(root, '.cache', 'parallel-build');
  const args = ['--project=selected', '--rebuild', '--parallel-builds'];
  const result = runJourney(root, output, args, 'pg', ['--import', './prerequisites.mjs']);
  assert.equal(result.status, 23, result.error ?? result.stderr);
  const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
  assert.equal(manifest.cleanup, 'no resources started');
  assert.deepEqual(manifest.phases.slice(1).map(phase => phase.command[0]).sort(), ['build:api', 'build:web']);
  assert.doesNotMatch(result.stderr, /Database startup reached/);
});

test('--ephemeral-ports allocates distinct dynamic loopback ports without mutating build provenance', t => {
  const root = fixture(t);
  const output = join(root, '.cache', 'ephemeral-ports');
  const result = runJourney(root, output, ['--project=selected', '--ephemeral-ports', '--rebuild'], 'pg', ['--import', './prerequisites.mjs']);
  assert.equal(result.status, 23, result.error ?? result.stderr);
  const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
  assert.equal(manifest.ephemeralPorts, true);
  const allocated = [manifest.ports.auth, manifest.ports.web, manifest.ports.api];
  assert.equal(new Set(allocated).size, 3);
  for (const port of allocated) assert.ok(Number.isInteger(port) && port > 0);
});

test('journey runs only the stale target and records both actions', t => {
  const root = fixture(t);
  writeFileSync(join(root, 'build-success'), '');
  const args = ['--project=selected', '--parallel-builds'];
  for (const [label, changed, expected] of [
    ['cold', [], ['build', 'build']],
    ['api', ['apps/api/src/main.ts'], ['build', 'reuse']],
    ['web', ['apps/web/src/page.tsx'], ['reuse', 'build']],
  ]) {
    for (const path of changed) writeFileSync(join(root, path), 'export const changed = true;');
    const output = join(root, '.cache', label);
    const result = runJourney(root, output, args, 'pg', ['--import', './prerequisites.mjs']);
    assert.equal(result.status, 1, result.error ?? result.stderr);
    assert.match(result.stderr, /Database startup reached/);
    const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
    assert.deepEqual([manifest.build.api.action, manifest.build.web.action], expected);
    assert.equal(manifest.build.action, expected.every(action => action === 'reuse') ? 'reuse' : 'build');
    const commands = manifest.phases.slice(1).map(phase => phase.command[0]).sort();
    assert.deepEqual(commands, ['api', 'web'].filter((_, index) => expected[index] === 'build').map(target => `build:${target}`));
  }
});

test('proof rejects a selector with multiple cases before creating the base worktree', t => {
  const root = fixture(t);
  const result = spawnSync(process.execPath, ['scripts/qa/prove-journey.mjs',
    '--base', 'HEAD', '--assertion-step', 'fixture', '--expected-error', 'fixture', '--project=selected',
  ], {
    cwd: root, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, PNPM_HOME: '', LOCALAPPDATA: '', npm_execpath: join(root, 'pnpm.cjs') },
  });
  assert.equal(result.status, 2, result.error ?? result.stderr);
  assert.match(result.stderr, /requires exactly one runnable Playwright case/);
  const worktrees = execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: root, encoding: 'utf8' });
  assert.equal(worktrees.split('worktree ').length - 1, 1);
});

test('strict journey reuse accepts both receipts written by the CI build stamper', async t => {
  const root = fixture(t);
  for (const [folder, file] of [['apps/api/dist', 'main.js'], ['apps/web/.next', 'BUILD_ID']]) {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, file), 'fixture');
  }
  const provenance = {
    ...journeyEnvironment({ ...process.env, LOCALAPPDATA: '', GYMTRACK_TEST_PG_BIN: join(root, 'pg') }),
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:5599',
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'local-fixture-publishable-key',
    NEXT_PUBLIC_API_URL: 'http://127.0.0.1:5601',
  };
  for (const name of Object.keys(provenance)) if (name.toLowerCase() === 'circle_sha1') delete provenance[name];
  await prepareBuild(root, provenance, 'rebuild', async () => {});
  const output = join(root, '.cache', 'ci-reuse');
  const result = runJourney(root, output, ['--project=selected', '--reuse-build'], 'pg', ['--import', './prerequisites.mjs']);
  assert.equal(result.status, 1, result.error ?? result.stderr);
  assert.match(result.stderr, /Database startup reached/);
  const manifest = JSON.parse(readFileSync(join(output, 'manifest.json'), 'utf8'));
  assert.equal(manifest.build.action, 'reuse');
  assert.deepEqual([manifest.build.api.action, manifest.build.web.action], ['reuse', 'reuse']);
  assert.deepEqual(manifest.phases.map(phase => phase.command[0]), ['exec']);
});

test('proof exits after base setup fails without running head attempts', t => {
  const root = fixture(t);
  writeFileSync(join(root, 'pnpm.cjs'), "if (process.argv[2] === '--version') console.log('11.15.0');");
  writeFileSync(join(root, 'scripts/qa/run-journeys.mjs'), `
    import { mkdirSync, writeFileSync } from 'node:fs';
    import { basename } from 'node:path';
    const args = process.argv.slice(2);
    if (!args.includes('--proof-preflight')) {
      const root = args[args.indexOf('--app-root') + 1];
      const output = args[args.indexOf('--output') + 1];
      mkdirSync(output, { recursive: true });
      writeFileSync(output + '/manifest.json', JSON.stringify({
        exitCode: 23, source: { ref: basename(root) }, testSource: { ref: 'working-tree' },
      }));
      process.exitCode = 23;
    }
  `);
  const result = spawnSync(process.execPath, ['scripts/qa/prove-journey.mjs',
    '--base', 'HEAD', '--assertion-step', 'fixture', '--expected-error', 'fixture', '--project=selected', 'present.spec.ts',
  ], {
    cwd: root, encoding: 'utf8', timeout: 15000,
    env: { ...process.env, PNPM_HOME: '', LOCALAPPDATA: '', npm_execpath: join(root, 'pnpm.cjs') },
  });
  assert.equal(result.status, 2, result.error ?? result.stderr);
  const [, output] = result.stdout.match(/Regression proof: (.+)/);
  const proof = JSON.parse(readFileSync(join(output, 'proof.json'), 'utf8'));
  assert.equal(proof.sides.base.classification, 'setup');
  assert.equal(proof.sides.base.attempts[0].processExitCode, 23);
  assert.equal(proof.sides.head, undefined);
  assert.equal(existsSync(join(output, 'head')), false);
});

test('pnpmPath accepts the pnpm.mjs entrypoint used by npm global installs', t => {
  const root = mkdtempSync(join(tmpdir(), 'gymtrack-pnpm-path-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(root, 'pnpm.mjs'), "if (process.argv[2] === '--version') console.log('11.15.0');");
  symlinkSync(join(root, 'pnpm.mjs'), join(bin, 'pnpm'));
  const previous = { PATH: process.env.PATH, PNPM_HOME: process.env.PNPM_HOME, LOCALAPPDATA: process.env.LOCALAPPDATA, npm_execpath: process.env.npm_execpath };
  t.after(() => Object.assign(process.env, previous));
  process.env.PATH = bin;
  delete process.env.PNPM_HOME;
  delete process.env.LOCALAPPDATA;
  delete process.env.npm_execpath;
  assert.equal(pnpmPath(), join(root, 'pnpm.mjs'));
});
