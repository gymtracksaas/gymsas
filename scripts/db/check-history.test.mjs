import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertTargetOrdering, orderedVersions } from './check-history.mjs';

const script = fileURLToPath(new URL('./check-history.mjs', import.meta.url));
const buffer = value => Buffer.from(value);
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function writeMigration(dir, name, content) {
  mkdirSync(join(dir, 'supabase/migrations'), { recursive: true });
  writeFileSync(join(dir, 'supabase/migrations', name), content);
}

function writeCatalog(dir, version, content = '{}\n') {
  mkdirSync(join(dir, 'scripts/db/catalogs'), { recursive: true });
  writeFileSync(join(dir, 'scripts/db/catalogs', `${version}.json`), content);
}

function commitAll(cwd, message) {
  git(cwd, 'add', '-A');
  git(cwd, 'commit', '-m', message);
}

function setup(dir, { base = ['20261120120000_base.sql'], develop = [], feature = [], modifyBase = false, catalog } = {}) {
  const remote = join(dir, 'remote');
  const checkout = join(dir, 'checkout');
  mkdirSync(remote, { recursive: true });
  git(remote, 'init', '--initial-branch=develop');
  git(remote, 'config', 'user.name', 'Migration test');
  git(remote, 'config', 'user.email', 'migration-test@example.invalid');
  for (const name of base) writeMigration(remote, name, `base ${name}\n`);
  writeCatalog(remote, '20261120120000', catalog);
  commitAll(remote, 'base');
  git(dir, 'clone', remote, checkout);
  for (const cwd of [checkout]) {
    git(cwd, 'config', 'user.name', 'Migration test');
    git(cwd, 'config', 'user.email', 'migration-test@example.invalid');
  }
  git(checkout, 'checkout', '-b', 'feat/a');
  for (const name of develop) writeMigration(remote, name, `develop ${name}\n`);
  if (develop.length) commitAll(remote, 'develop advances');
  for (const name of feature) writeMigration(checkout, name, `feature ${name}\n`);
  if (modifyBase) writeMigration(checkout, base[0], `modified ${base[0]}\n`);
  commitAll(checkout, 'feature');
  git(checkout, 'fetch', '--no-tags', 'origin', 'refs/heads/develop:refs/ci/history/develop');
  return checkout;
}

function run(checkout, prefetched) {
  return spawnSync(process.execPath, [script, ...(prefetched ? ['--prefetched'] : []), 'develop'], {
    cwd: checkout,
    encoding: 'utf8',
  });
}

test('pure ordering helpers report versions and detect conflicts without git', () => {
  assert.equal(orderedVersions(['20261121020000_b.sql', '20261121010000_a.sql', '20261120120000_base.sql']).join(','),
    '20261120120000,20261121010000,20261121020000');
  assert.doesNotThrow(() => assertTargetOrdering(
    [{ name: '20261121020000_b.sql', bytes: buffer('b') }],
    [{ name: '20261122000000_c.sql', bytes: buffer('c') }],
  ));
  assert.throws(() => assertTargetOrdering(
    [{ name: '20261121020000_b.sql', bytes: buffer('b') }],
    [{ name: '20261121010000_a.sql', bytes: buffer('a') }],
  ), /Out-of-order migration timestamp/);
  assert.throws(() => assertTargetOrdering(
    [{ name: '20261121010000_b.sql', bytes: buffer('b') }],
    [{ name: '20261121010000_a.sql', bytes: buffer('a') }],
  ), /timestamp collision/);
  assert.throws(() => assertTargetOrdering(
    [{ name: '20261121010000_b.sql', bytes: buffer('same') }],
    [{ name: '20261121010000_a.sql', bytes: buffer('same') }],
  ), /timestamp collision/);
  assert.throws(() => assertTargetOrdering(
    [{ name: '20261120120000_base.sql', bytes: buffer('base') }],
    [
      { name: '20261121010000_a.sql', bytes: buffer('a') },
      { name: '20261121010000_b.sql', bytes: buffer('b') },
    ],
  ), /Duplicate migration timestamp/);
  assert.doesNotThrow(() => assertTargetOrdering(
    [{ name: '20261121010000_same.sql', bytes: buffer('same') }],
    [{ name: '20261121010000_same.sql', bytes: buffer('same') }],
  ));
});

test('a migration strictly newer than the target head passes in both modes', () => {
  for (const prefetched of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), 'check-history-ok-'));
    try {
      const result = run(setup(dir, { feature: ['20261122000000_add.sql'] }), prefetched);
      assert.equal(result.status, 0, result.stderr);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('a historical catalog larger than one megabyte is compared in full', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'migration-history-large-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const catalog = `${JSON.stringify({ padding: 'x'.repeat(2 * 1024 * 1024) })}\n`;
  const checkout = setup(dir, { catalog, feature: ['20261122000000_feature.sql'] });
  const unchanged = run(checkout, true);
  assert.equal(unchanged.status, 0, unchanged.stderr);
  writeCatalog(checkout, '20261120120000', `${catalog.slice(0, -2)} }\n`);
  const changed = run(checkout, true);
  assert.notEqual(changed.status, 0);
  assert.match(changed.stderr, /Historical catalog changed/);
});

test('two-branch out-of-order timestamps fail with an actionable error in both modes', () => {
  for (const prefetched of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), 'check-history-order-'));
    try {
      const result = run(setup(dir, {
        develop: ['20261121020000_b.sql'],
        feature: ['20261121010000_a.sql'],
      }), prefetched);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Out-of-order migration timestamp/);
      assert.match(result.stderr, /20261121010000_a\.sql/);
      assert.match(result.stderr, /latest migration 20261121020000/);
      assert.match(result.stderr, /Rebase and renumber/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('a timestamp collision with the target head fails in both modes', () => {
  for (const prefetched of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), 'check-history-collision-'));
    try {
      const result = run(setup(dir, {
        develop: ['20261121010000_b.sql'],
        feature: ['20261121010000_a.sql'],
      }), prefetched);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /timestamp collision with target branch/);
      assert.match(result.stderr, /20261121010000/);
      assert.match(result.stderr, /Rebase and renumber/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('a modified historical migration at the merge-base still fails in both modes', () => {
  for (const prefetched of [false, true]) {
    const dir = mkdtempSync(join(tmpdir(), 'check-history-history-'));
    try {
      const result = run(setup(dir, { modifyBase: true }), prefetched);
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /Historical migration changed: 20261120120000_base\.sql/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
