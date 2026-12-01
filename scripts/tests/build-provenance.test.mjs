import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, unlinkSync, existsSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { assertBuildOutputs, buildInputs, buildOutputs, prepareBuild } from '../qa/build-provenance.mjs';

test('reuse rejects changed compiled trees and dependency installation records', () => {
  const root = mkdtempSync(join(tmpdir(), 'journey-provenance-'));
  try {
    for (const dir of ['apps/api/dist/nested', 'apps/web/.next/server/chunks', 'node_modules', 'apps/api/node_modules', 'apps/web/node_modules']) mkdirSync(join(root, dir), { recursive: true });
    for (const file of ['apps/api/dist/main.js', 'apps/api/dist/nested/module.js', 'apps/web/.next/BUILD_ID', 'apps/web/.next/server/chunks/chunk.js', 'pnpm-lock.yaml', 'node_modules/.modules.yaml']) writeFileSync(join(root, file), 'original');
    const stamp = buildOutputs(root);
    assert.deepEqual(buildOutputs(root), stamp);
    assert.doesNotThrow(() => assertBuildOutputs(root, stamp));
    assert.throws(() => assertBuildOutputs(root, undefined), /changed/);
    mkdirSync(join(root, 'apps/web/.next/cache'), { recursive: true });
    writeFileSync(join(root, 'apps/web/.next/cache/runtime'), 'mutable runtime cache');
    mkdirSync(join(root, 'apps/web/.next/server/route-cache'), { recursive: true });
    writeFileSync(join(root, 'apps/web/.next/server/route-cache/login.html'), 'runtime page cache');
    assert.doesNotThrow(() => assertBuildOutputs(root, stamp));
    for (const file of ['apps/api/dist/nested/module.js', 'apps/web/.next/server/chunks/chunk.js', 'node_modules/.modules.yaml']) {
      writeFileSync(join(root, file), 'changed');
      assert.notDeepEqual(buildOutputs(root), stamp);
      assert.throws(() => assertBuildOutputs(root, stamp), /changed/);
      writeFileSync(join(root, file), 'original');
    }
    unlinkSync(join(root, 'apps/api/dist/nested/module.js'));
    assert.throws(() => assertBuildOutputs(root, stamp), /changed/);
    writeFileSync(join(root, 'apps/api/dist/nested/module.js'), 'original');
    assert.doesNotThrow(() => assertBuildOutputs(root, stamp));
    writeFileSync(join(root, 'node_modules/.package-map.json'), 'changed dependency graph');
    assert.throws(() => assertBuildOutputs(root, stamp), /changed/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('reuse rejects linked compiled output', () => {
  const root = mkdtempSync(join(tmpdir(), 'journey-dependency-links-'));
  try {
    for (const dir of ['apps/api/dist', 'apps/web/.next', 'node_modules', 'apps/api/node_modules', 'apps/web/node_modules', 'dependency']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, 'pnpm-lock.yaml'), 'lock');
    writeFileSync(join(root, 'dependency/index.js'), 'original');
    const stamp = buildOutputs(root);
    assert.doesNotThrow(() => assertBuildOutputs(root, stamp));
    symlinkSync(join(root, 'dependency'), join(root, 'apps/api/dist/linked'), 'junction');
    assert.throws(() => assertBuildOutputs(root, stamp), /Unexpected symlink/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

function buildFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'journey build inputs '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, value = 'original') => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), value); };
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  put('.gitignore', 'node_modules/\n.cache/\n.next/\ndist/\n.env*\n');
  put('apps/api/src/main.ts');
  put('apps/web/src/app/page.tsx');
  put('package.json', '{}');
  put('pnpm-lock.yaml');
  git('add', '.');
  const commit = () => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixture');
  commit();
  let builds = 0;
  const build = async () => {
    builds++;
    put('apps/api/dist/main.js');
    put('apps/web/.next/BUILD_ID', String(builds));
    put('apps/web/.next/server/page.js');
  };
  return { root, put, git, commit, build, count: () => builds, env: { NEXT_PUBLIC_API_URL: 'http://127.0.0.1:5601' }, stamp: join(root, '.cache/journeys-build.json') };
}

test('automatic preparation builds once, reuses across docs commits and honors force rebuild', async t => {
  const f = buildFixture(t);
  assert.equal((await prepareBuild(f.root, f.env, 'auto', f.build)).action, 'build');
  const identity = buildInputs(f.root, f.env);
  f.put('docs/readme.md', 'docs only');
  f.git('add', '.'); f.commit();
  assert.equal(buildInputs(f.root, f.env), identity);
  assert.equal((await prepareBuild(f.root, f.env, 'auto', f.build)).action, 'reuse');
  assert.equal(f.count(), 1);
  assert.equal((await prepareBuild(f.root, f.env, 'rebuild', f.build)).action, 'build');
  assert.equal(f.count(), 2);
});

test('source, ignored environment, public config, dependency and output changes invalidate reuse', async t => {
  const f = buildFixture(t);
  await prepareBuild(f.root, f.env, 'auto', f.build);
  for (const file of ['apps/api/src/main.ts', 'apps/web/.env.local', 'node_modules/.modules.yaml', 'apps/web/.next/server/page.js']) {
    f.put(file, 'changed');
    await assert.rejects(prepareBuild(f.root, f.env, 'reuse', f.build), /refused/);
    assert.equal((await prepareBuild(f.root, f.env, 'auto', f.build)).action, 'build');
  }
  const changedEnv = { ...f.env, NEXT_PUBLIC_API_URL: 'http://127.0.0.1:9999' };
  await assert.rejects(prepareBuild(f.root, changedEnv, 'reuse', f.build), /refused/);
  assert.equal((await prepareBuild(f.root, changedEnv, 'auto', f.build)).action, 'build');
  f.put('apps/web/src/new.ts', 'new');
  assert.notEqual(buildInputs(f.root, changedEnv), JSON.parse(readFileSync(f.stamp, 'utf8')).identity);
  rmSync(join(f.root, 'apps/api/src/main.ts'));
  assert.equal((await prepareBuild(f.root, changedEnv, 'auto', f.build)).action, 'build');
});

test('malformed or missing receipts rebuild, while build failures never retry or retain proof', async t => {
  const f = buildFixture(t);
  await assert.rejects(prepareBuild(f.root, f.env, 'reuse', f.build), /refused/);
  f.put('.cache/journeys-build.json', '{bad json');
  assert.equal((await prepareBuild(f.root, f.env, 'auto', f.build)).action, 'build');
  let attempts = 0;
  await assert.rejects(prepareBuild(f.root, f.env, 'rebuild', async () => { attempts++; throw new Error('compiler failed'); }), /compiler failed/);
  assert.equal(attempts, 1);
  assert.equal(existsSync(f.stamp), false);
  await assert.rejects(prepareBuild(f.root, f.env, 'auto', async () => { await f.build(); f.put('apps/api/src/main.ts', 'changed mid-build'); }), /inputs changed during execution/);
  assert.equal(existsSync(f.stamp), false);
});

test('receipts cannot be reused in a different checkout or with a different toolchain identity', async t => {
  const f = buildFixture(t);
  const other = buildFixture(t);
  await prepareBuild(f.root, f.env, 'auto', f.build);
  await other.build();
  other.put('.cache/placeholder');
  copyFileSync(f.stamp, other.stamp);
  await assert.rejects(prepareBuild(other.root, other.env, 'reuse', other.build), /refused/);
  const stamp = JSON.parse(readFileSync(f.stamp, 'utf8'));
  f.put('.cache/journeys-build.json', JSON.stringify({ ...stamp, identity: 'different-platform-or-toolchain' }));
  await assert.rejects(prepareBuild(f.root, f.env, 'reuse', f.build), /refused/);
});

test('strict production reuse ignores API unit specs and Next development outputs', async t => {
  const f = buildFixture(t);
  const unit = 'apps/api/src/main.spec.ts';
  f.put(unit);
  f.git('add', unit);
  f.commit();
  await prepareBuild(f.root, f.env, 'auto', f.build);
  f.put(unit, 'changed test');
  f.put('apps/web/.next/dev/server/page.js', 'dev server output');
  assert.equal((await prepareBuild(f.root, f.env, 'reuse', f.build)).action, 'reuse');
  assert.equal(f.count(), 1);
  f.put('apps/api/src/main.ts', 'changed production source');
  await assert.rejects(prepareBuild(f.root, f.env, 'reuse', f.build), /refused/);
});

test('strict production reuse invalidates when production code imports a spec file', async t => {
  const f = buildFixture(t);
  const importedSpec = 'apps/api/src/value.spec.ts';
  f.put(importedSpec, 'export const value = 1;\n');
  f.put('apps/api/src/value.spec.js', 'export const value = 1;\n');
  f.put('apps/api/src/main.ts', "import { value } from './value.spec.js';\nexport const out = value;\n");
  f.git('add', '.');
  f.commit();
  await prepareBuild(f.root, f.env, 'auto', f.build);
  f.put(importedSpec, 'export const value = 2;\n');
  await assert.rejects(prepareBuild(f.root, f.env, 'reuse', f.build), /refused/);
});
