import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

function assertRejected(script, args, message, cwd) {
  const result = spawnSync(process.execPath, ['--', script, ...args], { cwd, encoding: 'utf8', timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
}

test('load runner rejects an env file outside the checkout', () => {
  const script = fileURLToPath(new URL('./run-load-test.mjs', import.meta.url));
  assertRejected(script, ['--env-file=../outside.env'], /--env-file must be inside the GymTrack checkout/);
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
