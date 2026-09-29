import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCurrentDevelop } from './assert-current-develop.mjs';

const sha = 'a'.repeat(40);
const valid = { branchName: 'develop', commitSha: sha, checkedOutSha: sha, developSha: sha };

test('develop head guard rejects other branches, stale pipeline, different checkout and invalid SHA', () => {
  assert.equal(assertCurrentDevelop(valid), sha);
  for (const change of [{ branchName: 'main' }, { branchName: 'feat/test' },
    { developSha: 'b'.repeat(40) }, { checkedOutSha: 'b'.repeat(40) },
    { commitSha: undefined }, { commitSha: 'short' }]) {
    assert.throws(() => assertCurrentDevelop({ ...valid, ...change }));
  }
});

test('CLI fetches fresh develop from origin and rejects a pipeline after remote advances', () => {
  const dir = mkdtempSync(join(tmpdir(), 'develop-head-test-'));
  const remote = join(dir, 'remote');
  const checkout = join(dir, 'checkout');
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    git(dir, 'init', '--initial-branch=develop', remote);
    git(remote, 'config', 'user.name', 'Migration test');
    git(remote, 'config', 'user.email', 'migration-test@example.invalid');
    git(remote, 'commit', '--allow-empty', '-m', 'initial');
    git(dir, 'clone', remote, checkout);
    const initial = git(checkout, 'rev-parse', 'HEAD');
    const command = fileURLToPath(new URL('./assert-current-develop.mjs', import.meta.url));
    const run = () => spawnSync(process.execPath, [command], { cwd: checkout,
      env: { PATH: process.env.PATH, CI_COMMIT_BRANCH: 'develop', CI_COMMIT_SHA: initial }, encoding: 'utf8' });
    assert.equal(run().status, 0);
    git(remote, 'commit', '--allow-empty', '-m', 'advance develop');
    const rejected = run();
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /does not match CI_COMMIT_SHA/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
