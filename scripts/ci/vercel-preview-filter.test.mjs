import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyPath,
  classifyPaths,
  decidePreviewBuild,
  normalizeProject,
  resolveMergeBaseSafe,
  getChangedFiles,
} from './vercel-preview-filter.mjs';

const gitlab = { provider: 'gitlab' };

function git(dir, args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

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

function commitFile(dir, run, branch, file, content) {
  run(['checkout', '-q', '-b', branch]);
  const full = join(dir, ...file.split('/'));
  mkdirSync(join(dir, ...file.split('/').slice(0, -1)), { recursive: true });
  writeFileSync(full, content);
  run(['add', '.']);
  run(['commit', '-q', '-m', branch]);
}

function verifiedEnv(dir, targetRef = 'develop') {
  const head = git(dir, ['rev-parse', 'HEAD']).trim();
  const targetSha = git(dir, ['rev-parse', `${targetRef}^{commit}`]).trim();
  return {
    provider: 'gitlab',
    VERCEL_GIT_PROVIDER: 'gitlab',
    VERCEL_GIT_COMMIT_REF: 'feature/test',
    VERCEL_GIT_COMMIT_SHA: head,
    VERCEL_GIT_PULL_REQUEST_ID: '42',
    VERCEL_GIT_TARGET_REF: targetRef,
    VERCEL_GIT_TARGET_SHA: targetSha,
  };
}

test('classifyPath maps app, shared, and unknown paths', () => {
  assert.equal(classifyPath('apps/web/src/page.tsx'), 'web');
  assert.equal(classifyPath('apps/api/src/main.ts'), 'api');
  assert.equal(classifyPath('pnpm-lock.yaml'), 'shared');
  assert.equal(classifyPath('package.json'), 'shared');
  assert.equal(classifyPath('scripts/ci/x.mjs'), 'shared');
  assert.equal(classifyPath('totally/unknown/file.txt'), 'unknown');
  assert.equal(classifyPath(''), 'unknown');
});

test('classifyPath preserves raw names', () => {
  assert.equal(classifyPath('  apps/web/x.ts'), 'unknown');
  assert.equal(classifyPath('apps\\web\\x.ts'), 'unknown');
});

test('classifyPaths groups changed files', () => {
  const result = classifyPaths(['apps/web/a.ts', 'apps/api/b.ts', 'pnpm-lock.yaml', 'foo']);
  assert.deepEqual(result.web, ['apps/web/a.ts']);
  assert.deepEqual(result.api, ['apps/api/b.ts']);
  assert.deepEqual(result.shared, ['pnpm-lock.yaml', 'foo']);
});

test('develop always builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'develop', ...gitlab, changedFiles: ['apps/api/x.ts'] });
  assert.equal(result.build, true);
  assert.equal(result.exitCode, 1);
});

test('main builds (suppression is Vercel config)', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'main', ...gitlab, changedFiles: ['apps/web/x.ts'] });
  assert.equal(result.build, true);
  assert.equal(result.exitCode, 1);
});

test('indistinguishable provider context builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', provider: '', changedFiles: ['apps/api/x.ts'] });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('shallow repository builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, isShallow: true, pullRequestId: '1', targetRef: 'develop', changedFiles: ['apps/api/x.ts'] });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('missing target despite local develop builds (git fixture)', t => {
  const { dir } = tempRepo(t);
  const run = (a) => execFileSync('git', a, { cwd: dir, encoding: 'utf8' });
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const head = git(dir, ['rev-parse', 'HEAD']).trim();
  const result = decidePreviewBuild({
    project: 'web',
    ref: 'feature/api-only',
    cwd: dir,
    env: {
      VERCEL_GIT_PROVIDER: 'gitlab',
      VERCEL_GIT_COMMIT_REF: 'feature/api-only',
      VERCEL_GIT_COMMIT_SHA: head,
      VERCEL_GIT_PULL_REQUEST_ID: '42',
    },
  });
  assert.equal(result.build, true, result.reason);
});

test('ordinary push builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, changedFiles: ['apps/api/x.ts'] });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('source SHA mismatch builds', () => {
  const result = decidePreviewBuild({
    project: 'web',
    ref: 'feature/x',
    env: {
      VERCEL_GIT_PROVIDER: 'gitlab',
      VERCEL_GIT_COMMIT_REF: 'feature/x',
      VERCEL_GIT_COMMIT_SHA: 'deadbeef',
      VERCEL_GIT_PULL_REQUEST_ID: '42',
      VERCEL_GIT_TARGET_REF: 'develop',
    },
    cwd: process.cwd(),
  });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('unclassified path builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, pullRequestId: '1', targetRef: 'develop', changedFiles: ['mystery/file.txt'] });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('shared input builds both projects', () => {
  for (const project of ['web', 'api']) {
    const result = decidePreviewBuild({ project, ref: 'feature/x', ...gitlab, pullRequestId: '1', targetRef: 'develop', changedFiles: ['pnpm-lock.yaml'] });
    assert.equal(result.build, true, project);
  }
});

test('web-only MR builds web and skips api', () => {
  const files = ['apps/web/page.tsx'];
  const web = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, pullRequestId: '1', targetRef: 'develop', changedFiles: files });
  const api = decidePreviewBuild({ project: 'api', ref: 'feature/x', ...gitlab, pullRequestId: '1', targetRef: 'develop', changedFiles: files });
  assert.equal(web.build, true);
  assert.equal(api.build, false);
  assert.equal(api.exitCode, 0);
});

test('api-only MR builds api and skips web', () => {
  const files = ['apps/api/route.ts'];
  const web = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, pullRequestId: '1', targetRef: 'develop', changedFiles: files });
  const api = decidePreviewBuild({ project: 'api', ref: 'feature/x', ...gitlab, pullRequestId: '1', targetRef: 'develop', changedFiles: files });
  assert.equal(web.build, false);
  assert.equal(api.build, true);
});

test('ordinary mixed MR builds both', () => {
  const files = ['apps/web/page.tsx', 'apps/api/route.ts'];
  const web = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, pullRequestId: '1', targetRef: 'develop', changedFiles: files });
  const api = decidePreviewBuild({ project: 'api', ref: 'feature/x', ...gitlab, pullRequestId: '1', targetRef: 'develop', changedFiles: files });
  assert.equal(web.build, true);
  assert.equal(api.build, true);
});

test('metrics distinguish build CPU from deployment slot', () => {
  const skipped = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, pullRequestId: '1', targetRef: 'develop', changedFiles: ['apps/api/route.ts'] });
  assert.equal(skipped.buildCpuAvoided, true);
  assert.equal(skipped.potentialBuildCpuAvoided, true);
  assert.equal(skipped.deploymentSlotAvoided, false);
  const built = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, pullRequestId: '1', targetRef: 'develop', changedFiles: ['apps/web/page.tsx'] });
  assert.equal(built.buildCpuAvoided, false);
  assert.equal(built.deploymentSlotAvoided, false);
});

test('empty paths build', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, pullRequestId: '1', targetRef: 'develop', changedFiles: [] });
  assert.equal(result.build, true);
});

test('git merge base integration skips api-only change', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = verifiedEnv(dir);
  const result = decidePreviewBuild({
    project: 'web',
    ref: 'feature/api-only',
    cwd: dir,
    env,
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
  const env = verifiedEnv(dir);
  const result = decidePreviewBuild({
    project: 'api',
    ref: 'feature/shared',
    cwd: dir,
    env,
  });
  assert.equal(result.build, true, result.reason);
});

test('rename both sides build when either side shared', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/rename']);
  run(['mv', 'apps/web/index.ts', 'apps/api/renamed.ts']);
  run(['add', '-A']);
  run(['commit', '-q', '-m', 'rename']);
  const env = verifiedEnv(dir);
  const result = decidePreviewBuild({
    project: 'web',
    ref: 'feature/rename',
    cwd: dir,
    env,
  });
  assert.equal(result.build, true, result.reason);
});

test('nested project cwd resolves repo root', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/web-only']);
  writeFileSync(join(dir, 'apps', 'web', 'page.tsx'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'web only']);
  const env = verifiedEnv(dir);
  const nested = join(dir, 'apps', 'web');
  const result = decidePreviewBuild({
    project: 'api',
    ref: 'feature/web-only',
    cwd: nested,
    env,
  });
  assert.equal(result.build, false, result.reason);
});

test('ambiguous merge base builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', ...gitlab, pullRequestId: '1', targetRef: 'develop', changedFiles: ['apps/api/x.ts'] });
  assert.equal(result.build, false);
});

test('cli smoke runs', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const head = git(dir, ['rev-parse', 'HEAD']).trim();
  const targetSha = git(dir, ['rev-parse', 'develop']).trim();
  const script = join(process.cwd(), 'scripts', 'ci', 'vercel-preview-filter.mjs');
  const build = spawnSync('node', [script, '--project', 'web', '--provider', 'gitlab', '--ref', 'feature/api-only', '--cwd', dir, '--pull-request-id', '42', '--target-ref', 'develop', '--target-sha', targetSha, '--source-sha', head, '--json'], { encoding: 'utf8' });
  assert.equal(build.status, 0);
  const parsed = JSON.parse(build.stdout);
  assert.equal(parsed.build, false);
});

test('getChangedFiles preserves rename sides', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/rename2']);
  run(['mv', 'apps/web/index.ts', 'apps/api/moved.ts']);
  run(['add', '-A']);
  run(['commit', '-q', '-m', 'rename2']);
  const mb = git(dir, ['merge-base', 'develop', 'feature/rename2']).trim();
  const files = getChangedFiles(dir, mb);
  assert.ok(files.includes('apps/web/index.ts'));
  assert.ok(files.includes('apps/api/moved.ts'));
});