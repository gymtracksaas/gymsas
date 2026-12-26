import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { testWorkers } from './run-node-tests.mjs';

test('two-core machines get two workers and larger machines keep the Node default', () => {
  const memory = 8 * 2 ** 30;
  assert.deepEqual([1, 2, 3, 4, 16].map(processors => testWorkers(processors, memory)), [1, 2, 2, 3, 15]);
  assert.deepEqual([1, 2, 4].map(processors => testWorkers(processors, 2 ** 30)), [1, 1, 3]);
});

test('the runner forwards Node options and fails when a test fails', t => {
  const root = mkdtempSync(join(tmpdir(), 'gymtrack node tests '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'hook.mjs'), 'globalThis.hooked = true;');
  writeFileSync(join(root, 'pass.test.mjs'), "import test from 'node:test'; test('pass', t => t.assert.equal(globalThis.hooked, true));");
  writeFileSync(join(root, 'fail.test.mjs'), "import test from 'node:test'; test('fail', () => { throw new Error('planted'); });");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const run = pattern => spawnSync(process.execPath, [
    fileURLToPath(new URL('./run-node-tests.mjs', import.meta.url)), '--import', './hook.mjs', pattern,
  ], { cwd: root, encoding: 'utf8', env });
  const passed = run('pass.test.mjs');
  assert.equal(passed.status, 0, passed.stdout);
  assert.match(passed.stdout, /pass 1/);
  const failed = run('*.test.mjs');
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /planted/);
});
