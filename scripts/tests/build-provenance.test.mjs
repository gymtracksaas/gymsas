import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync, unlinkSync, existsSync, readFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildInputs, buildOutputs, prepareBuild } from '../qa/build-provenance.mjs';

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
  const builds = [];
  const build = async target => {
    builds.push(target);
    if (target === 'api') {
      put('apps/api/dist/main.js');
      put('apps/api/dist/nested/module.js');
    } else {
      put('apps/web/.next/BUILD_ID', String(builds.length));
      put('apps/web/.next/server/page.js');
    }
  };
  const env = { NEXT_PUBLIC_API_URL: 'http://127.0.0.1:5601' };
  const prepare = (mode = 'auto', run = build, environment = env) => prepareBuild(root, environment, mode, run);
  return { root, put, git, commit, build, builds, env, prepare };
}

function actions(result) {
  return [result.api.action, result.web.action];
}

test('build provenance finds Git without relying on PATH', t => {
  const { root, env } = buildFixture(t);
  const expected = buildInputs(root, env, 'api');
  const pathKey = Object.keys(process.env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH';
  const previousPath = process.env[pathKey];
  try {
    process.env[pathKey] = join(root, 'missing-bin');
    assert.deepEqual(buildInputs(root, env, 'api'), expected);
  } finally {
    if (previousPath === undefined) delete process.env[pathKey];
    else process.env[pathKey] = previousPath;
  }
});

test('receipts split API and web edits and reuse across docs and test-only changes', async t => {
  const f = buildFixture(t);
  f.put('.cache/journeys-build.json', JSON.stringify({ identity: 'legacy' }));
  assert.deepEqual(actions(await f.prepare()), ['build', 'build']);
  f.put('apps/api/src/main.ts', 'API edit');
  await assert.rejects(f.prepare('reuse'), /api:.*refused/);
  assert.deepEqual(actions(await f.prepare()), ['build', 'reuse']);
  f.put('apps/web/src/app/page.tsx', 'web edit');
  assert.deepEqual(actions(await f.prepare()), ['reuse', 'build']);
  f.put('docs/readme.md', 'docs only');
  f.put('apps/web/AGENTS.md', 'app docs only');
  f.put('apps/api/src/main.spec.ts', 'API test only');
  f.put('apps/web/src/app/page.test.mjs', 'web test only');
  f.git('add', '.'); f.commit();
  assert.deepEqual(actions(await f.prepare('reuse')), ['reuse', 'reuse']);
  assert.deepEqual(f.builds, ['api', 'web', 'api', 'web']);
  f.put('packages/shared/index.ts', 'export {};');
  assert.deepEqual(actions(await f.prepare()), ['build', 'build']);
  assert.deepEqual(actions(await f.prepare('rebuild')), ['build', 'build']);
});

test('API ignores DEV env links and only web tracks its local in-repo env link and target', async t => {
  const f = buildFixture(t);
  f.put('.env.dev', 'synthetic fixture only');
  f.put('.env.prod', 'synthetic fixture only');
  symlinkSync('../../.env.dev', join(f.root, 'apps/api/.env'), 'file');
  await f.prepare();
  f.put('.env.dev', 'DEV fixture edit');
  f.put('.env.prod', 'PROD fixture edit');
  assert.deepEqual(actions(await f.prepare('reuse')), ['reuse', 'reuse']);

  const link = join(f.root, 'apps/web/.env.local');
  symlinkSync('../../.env.dev', link, 'file');
  assert.deepEqual(actions(await f.prepare()), ['reuse', 'build']);
  f.put('.env.dev', 'linked fixture edit');
  assert.deepEqual(actions(await f.prepare()), ['reuse', 'build']);
  f.put('.env.prod', 'linked fixture edit');
  unlinkSync(link);
  symlinkSync('../../.env.prod', link, 'file');
  assert.deepEqual(actions(await f.prepare()), ['reuse', 'build']);

  const other = buildFixture(t);
  for (const destination of [join(other.root, 'package.json'), '../../missing', '../../apps/api']) {
    unlinkSync(link);
    symlinkSync(destination, link, destination.endsWith('/api') ? 'dir' : 'file');
    await assert.rejects(f.prepare(), /Unexpected build input: apps\/web\/\.env.local/);
  }
});

test('strict reuse notices changed outputs and installation records but ignores runtime web cache', async t => {
  const f = buildFixture(t);
  await f.prepare();
  for (const file of ['apps/web/.next/cache/runtime', 'apps/web/.next/server/route-cache/login.html', 'apps/web/.next/dev/server/page.js']) f.put(file);
  assert.deepEqual(actions(await f.prepare('reuse')), ['reuse', 'reuse']);
  for (const [file, expected] of [
    ['apps/api/dist/nested/module.js', ['build', 'reuse']],
    ['apps/web/.next/server/page.js', ['reuse', 'build']],
    ['node_modules/.modules.yaml', ['build', 'build']],
    ['node_modules/.package-map.json', ['build', 'build']],
  ]) {
    f.put(file, 'changed');
    await assert.rejects(f.prepare('reuse'), /refused/);
    assert.deepEqual(actions(await f.prepare()), expected);
  }
  await assert.rejects(f.prepare('reuse', f.build, { ...f.env, NEXT_PUBLIC_API_URL: 'http://127.0.0.1:9999' }), /refused/);
  rmSync(join(f.root, 'apps/api/src/main.ts'));
  assert.deepEqual(actions(await f.prepare()), ['build', 'reuse']);
});

test('production provenance rejects symlinks in source and compiled output', async t => {
  const f = buildFixture(t);
  await f.prepare();
  for (const target of ['api', 'web']) {
    const link = join(f.root, `apps/${target}/src/link.ts`);
    symlinkSync(join(f.root, 'package.json'), link, 'file');
    assert.throws(() => buildInputs(f.root, f.env, target), /Unexpected build input/);
    unlinkSync(link);
    const outputLink = target === 'api' ? 'apps/api/dist/linked' : 'apps/web/.next/server/linked';
    mkdirSync(join(f.root, outputLink, '..'), { recursive: true });
    symlinkSync(join(f.root, 'apps/api/src'), join(f.root, outputLink), 'junction');
    assert.throws(() => buildOutputs(f.root, target), /Unexpected symlink/);
  }
});

test('malformed or missing receipts rebuild, while build failures never retry or retain proof', async t => {
  const f = buildFixture(t);
  const stamp = '.cache/journeys-build-api.json';
  await assert.rejects(f.prepare('reuse'), /refused/);
  f.put(stamp, '{bad json');
  assert.deepEqual(actions(await f.prepare()), ['build', 'build']);
  let attempts = 0;
  await assert.rejects(f.prepare('rebuild', async () => { attempts++; throw new Error('compiler failed'); }), /compiler failed/);
  assert.equal(attempts, 1);
  assert.equal(existsSync(join(f.root, stamp)), false);
  await assert.rejects(f.prepare('auto', async target => { await f.build(target); f.put('apps/api/src/main.ts', 'changed mid-build'); }), /inputs changed during execution/);
  assert.equal(existsSync(join(f.root, stamp)), false);
  assert.equal(existsSync(join(f.root, '.cache/journeys-build-web.json')), true);
});

test('receipts cannot be reused in a different checkout or with a different toolchain identity', async t => {
  const f = buildFixture(t);
  const other = buildFixture(t);
  await f.prepare();
  await other.prepare();
  const stamp = '.cache/journeys-build-api.json';
  copyFileSync(join(f.root, stamp), join(other.root, stamp));
  await assert.rejects(other.prepare('reuse'), /refused/);
  const receipt = JSON.parse(readFileSync(join(f.root, stamp), 'utf8'));
  f.put(stamp, JSON.stringify({ ...receipt, identity: 'different-platform-or-toolchain' }));
  await assert.rejects(f.prepare('reuse'), /refused/);
});

test('strict production reuse invalidates when production code imports a spec file', async t => {
  const f = buildFixture(t);
  const importedSpec = 'apps/api/src/value.spec.ts';
  f.put(importedSpec, 'export const value = 1;\n');
  f.put('apps/api/src/value.spec.js', 'export const value = 1;\n');
  f.put('apps/api/src/main.ts', "import { value } from './value.spec.js';\nexport const out = value;\n");
  f.git('add', '.');
  f.commit();
  await f.prepare();
  f.put(importedSpec, 'export const value = 2;\n');
  await assert.rejects(f.prepare('reuse'), /refused/);
});
