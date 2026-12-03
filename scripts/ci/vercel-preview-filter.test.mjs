import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  classifyPath,
  classifyPaths,
  decidePreviewBuild,
  normalizeProject,
  resolveMergeBaseSafe,
} from './vercel-preview-filter.mjs';

const gitlab = { provider: 'gitlab' };

function tempRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gymtrack-vercel-preview-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
  run(['init', '-q']);
  run(['config', 'user.email', 'test@example.com']);
  run(['config', 'user.name', 'Test']);
  writeFileSync(join(dir, 'README.md'), 'root\n');
  mkdirSync(join(dir, 'apps', 'web'), { recursive: true });
  mkdirSync(join(dir, 'apps', 'api'), { recursive: true });
  writeFileSync(join(dir, 'apps', 'web', 'index.ts'), 'web\n');
  writeFileSync(join(dir, 'apps', 'api', 'index.ts'), 'api\n');
  writeFileSync(join(dir, 'package.json'), '{}\n');
  writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lock\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'base']);
  run(['branch', '-M', 'develop']);
  return { dir, run };
}

test('classifyPath maps app, shared, and unknown paths', () => {
  assert.equal(classifyPath('apps/web/src/page.tsx'), 'web');
  assert.equal(classifyPath('apps/api/src/main.ts'), 'api');
  assert.equal(classifyPath('pnpm-lock.yaml'), 'shared');
  assert.equal(classifyPath('package.json'), 'shared');
  assert.equal(classifyPath('scripts/ci/x.mjs'), 'shared');
  assert.equal(classifyPath('totally/unknown/file.txt'), 'unknown');
});

test('classifyPaths groups changed files', () => {
  const result = classifyPaths(['apps/web/a.ts', 'apps/api/b.ts', 'pnpm-lock.yaml', 'foo']);
  assert.deepEqual(result.web, ['apps/web/a.ts']);
  assert.deepEqual(result.api, ['apps/api/b.ts']);
  assert.deepEqual(result.shared, ['pnpm-lock.yaml']);
  assert.deepEqual(result.unknown, ['foo']);
});

test('develop always builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'develop', ...gitlab, changedFiles: ['apps/api/x.ts'] });
  assert.equal(result.build, true);
  assert.equal(result.exitCode, 1);
});

test('main stays suppressed', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'main', ...gitlab, changedFiles: ['apps/web/x.ts'] });
  assert.equal(result.build, false);
  assert.equal(result.exitCode, 0);
});

test('indistinguishable provider context builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', provider: '', changedFiles: ['apps/api/x.ts'] });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('shallow repository builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, isShallow: true, changedFiles: ['apps/api/x.ts'] });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('missing merge base builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, mergeBaseCount: 0, changedFiles: ['apps/api/x.ts'] });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('ambiguous merge base builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, ambiguous: true, changedFiles: ['apps/api/x.ts'] });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('unclassified path builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, changedFiles: ['mystery/file.txt'] });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('shared input builds both projects', () => {
  for (const project of ['web', 'api']) {
    const result = decidePreviewBuild({ project, ref: 'feature/x', ...gitlab, changedFiles: ['pnpm-lock.yaml'] });
    assert.equal(result.build, true, project);
  }
});

test('web-only MR builds web and skips api', () => {
  const web = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, changedFiles: ['apps/web/page.tsx'] });
  const api = decidePreviewBuild({ project: 'api', ref: 'feature/x', ...gitlab, changedFiles: ['apps/web/page.tsx'] });
  assert.equal(web.build, true);
  assert.equal(api.build, false);
  assert.equal(api.exitCode, 0);
});

test('api-only MR builds api and skips web', () => {
  const web = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, changedFiles: ['apps/api/route.ts'] });
  const api = decidePreviewBuild({ project: 'api', ref: 'feature/x', ...gitlab, changedFiles: ['apps/api/route.ts'] });
  assert.equal(web.build, false);
  assert.equal(api.build, true);
});

test('ordinary mixed MR builds both', () => {
  const files = ['apps/web/page.tsx', 'apps/api/route.ts'];
  const web = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, changedFiles: files });
  const api = decidePreviewBuild({ project: 'api', ref: 'feature/x', ...gitlab, changedFiles: files });
  assert.equal(web.build, true);
  assert.equal(api.build, true);
});

test('metrics distinguish build CPU from deployment slot', () => {
  const skipped = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, changedFiles: ['apps/api/route.ts'] });
  assert.equal(skipped.buildCpuAvoided, true);
  assert.equal(skipped.potentialBuildCpuAvoided, true);
  assert.equal(skipped.deploymentSlotAvoided, false);
  const built = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, changedFiles: ['apps/web/page.tsx'] });
  assert.equal(built.buildCpuAvoided, false);
  assert.equal(built.deploymentSlotAvoided, false);
});

test('git merge base integration skips api-only change', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const result = decidePreviewBuild({
    project: 'web',
    ref: 'feature/api-only',
    provider: 'gitlab',
    cwd: dir,
    base: 'develop',
  });
  assert.equal(result.build, false, result.reason);
  assert.equal(result.exitCode, 0);
});

test('git merge base integration builds shared change', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/shared']);
  writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lock2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'shared']);
  const result = decidePreviewBuild({
    project: 'api',
    ref: 'feature/shared',
    provider: 'gitlab',
    cwd: dir,
    base: 'develop',
  });
  assert.equal(result.build, true, result.reason);
});

test('cli exits 1 for build and 0 for skip', t => {
  const script = join(process.cwd(), 'scripts', 'ci', 'vercel-preview-filter.mjs');
  const build = spawnSync('node', [script, '--project', 'web', '--provider', 'gitlab', '--ref', 'feature/x', '--files', 'apps/web/page.tsx', '--json'], { encoding: 'utf8' });
  assert.equal(build.status, 1);
  const skip = spawnSync('node', [script, '--project', 'web', '--provider', 'gitlab', '--ref', 'feature/x', '--files', 'apps/api/route.ts', '--json'], { encoding: 'utf8' });
  assert.equal(skip.status, 0);
});

