import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { runTrustedProcess } from './trusted-process.mjs';

test('current-head and current-main validate the remote with an unavailable inherited PATH', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'current-ref-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));

  const git = (...args) => runTrustedProcess('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '--initial-branch=main');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-m', 'Initial');
  const commitSha = git('rev-parse', 'HEAD');
  git('clone', '--bare', '.', 'remote.git');
  git('remote', 'add', 'origin', join(cwd, 'remote.git'));

  for (const [script, expected] of [
    ['./assert-current-head.mjs', 'Validating current commit'],
    ['../delivery/assert-current-main.mjs', 'Current main delivery SHA verified'],
  ]) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL(script, import.meta.url))], {
      cwd,
      encoding: 'utf8',
      env: { PATH: join(cwd, 'missing-bin'), CI_COMMIT_BRANCH: 'main', CI_COMMIT_SHA: commitSha },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.stdout.includes(expected), result.stdout);
  }
});
