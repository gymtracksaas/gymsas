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

function verifiedBinding(dir, branch, targetRef = 'develop') {
  const head = git(dir, ['rev-parse', 'HEAD']).trim();
  const targetSha = git(dir, ['rev-parse', `${targetRef}^{commit}`]).trim();
  const binding = {
    provider: 'gitlab',
    pullRequestId: '42',
    sourceRef: branch,
    sourceSha: head,
    targetRef,
    targetSha,
    preview: true,
  };
  return {
    VERCEL_GIT_PROVIDER: 'gitlab',
    VERCEL_GIT_COMMIT_REF: branch,
    VERCEL_GIT_COMMIT_SHA: head,
    VERCEL_GIT_PULL_REQUEST_ID: '42',
    VERCEL_ENV: 'preview',
    VERCEL_GITLAB_PREVIEW_BINDING: JSON.stringify(binding),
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
  const result = decidePreviewBuild({ project: 'web', ref: 'develop' });
  assert.equal(result.build, true);
  assert.equal(result.exitCode, 1);
});

test('main builds (suppression is Vercel config)', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'main' });
  assert.equal(result.build, true);
  assert.equal(result.exitCode, 1);
});

test('missing binding builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', env: {} });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('shallow repository builds (actual clone)', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const shallowDir = mkdtempSync(join(tmpdir(), 'shallow-'));
  t.after(() => rmSync(shallowDir, { recursive: true, force: true }));
  execFileSync('git', ['clone', '--depth=1', '--branch', 'feature/api-only', dir, shallowDir], { encoding: 'utf8' });
  const env = verifiedBinding(shallowDir, 'feature/api-only', 'HEAD');
  const result = decidePreviewBuild({ project: 'web', cwd: shallowDir, env });
  assert.equal(result.build, true, result.reason);
});

test('ordinary push builds', () => {
  const result = decidePreviewBuild({ project: 'web', ref: 'feature/x', env: { VERCEL_GIT_PROVIDER: 'gitlab' } });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('unclassified path builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/x']);
  mkdirSync(join(dir, 'mystery'), { recursive: true });
  writeFileSync(join(dir, 'mystery', 'file.txt'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'mystery']);
  const env = verifiedBinding(dir, 'feature/x');
  const result = decidePreviewBuild({ project: 'web', cwd: dir, env, changedFiles: ['mystery/file.txt'] });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('shared input builds both projects', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/shared']);
  writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lock2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'shared']);
  const env = verifiedBinding(dir, 'feature/shared');
  for (const project of ['web', 'api']) {
    const result = decidePreviewBuild({ project, cwd: dir, env });
    assert.equal(result.build, true, project);
  }
});

test('web-only MR builds web and skips api', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/web-only']);
  writeFileSync(join(dir, 'apps', 'web', 'page.tsx'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'web only']);
  const env = verifiedBinding(dir, 'feature/web-only');
  const web = decidePreviewBuild({ project: 'web', cwd: dir, env });
  const api = decidePreviewBuild({ project: 'api', cwd: dir, env });
  assert.equal(web.build, true);
  assert.equal(api.build, false);
  assert.equal(api.exitCode, 0);
});

test('api-only MR builds api and skips web', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'route.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = verifiedBinding(dir, 'feature/api-only');
  const web = decidePreviewBuild({ project: 'web', cwd: dir, env });
  const api = decidePreviewBuild({ project: 'api', cwd: dir, env });
  assert.equal(web.build, false);
  assert.equal(api.build, true);
});

test('ordinary mixed MR builds both', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/mixed']);
  writeFileSync(join(dir, 'apps', 'web', 'page.tsx'), 'x\n');
  writeFileSync(join(dir, 'apps', 'api', 'route.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'mixed']);
  const env = verifiedBinding(dir, 'feature/mixed');
  const web = decidePreviewBuild({ project: 'web', cwd: dir, env });
  const api = decidePreviewBuild({ project: 'api', cwd: dir, env });
  assert.equal(web.build, true);
  assert.equal(api.build, true);
});

test('metrics distinguish build CPU from deployment slot', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'route.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = verifiedBinding(dir, 'feature/api-only');
  const skipped = decidePreviewBuild({ project: 'web', cwd: dir, env });
  assert.equal(skipped.buildCpuAvoided, true);
  assert.equal(skipped.deploymentSlotAvoided, false);
  const { dir: dir2, run: run2 } = tempRepo(t);
  run2(['checkout', '-q', '-b', 'feature/web-only2']);
  writeFileSync(join(dir2, 'apps', 'web', 'page.tsx'), 'x\n');
  run2(['add', '.']);
  run2(['commit', '-q', '-m', 'web only']);
  const env2 = verifiedBinding(dir2, 'feature/web-only2');
  const built2 = decidePreviewBuild({ project: 'web', cwd: dir2, env: env2 });
  assert.equal(built2.buildCpuAvoided, false);
  assert.equal(built2.deploymentSlotAvoided, false);
});

test('empty paths build', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/empty']);
  run(['commit', '--allow-empty', '-q', '-m', 'empty']);
  const env = verifiedBinding(dir, 'feature/empty');
  const result = decidePreviewBuild({ project: 'web', cwd: dir, env });
  assert.equal(result.build, true);
});

test('git merge base integration skips api-only change', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = verifiedBinding(dir, 'feature/api-only');
  const result = decidePreviewBuild({ project: 'web', cwd: dir, env });
  assert.equal(result.build, false, result.reason);
  assert.equal(result.exitCode, 0);
});

test('git merge base integration builds shared change', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/shared']);
  writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lock2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'shared']);
  const env = verifiedBinding(dir, 'feature/shared');
  const result = decidePreviewBuild({ project: 'api', cwd: dir, env });
  assert.equal(result.build, true, result.reason);
});

test('rename both sides build when either side shared', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/rename']);
  run(['mv', 'apps/web/index.ts', 'apps/api/renamed.ts']);
  run(['add', '-A']);
  run(['commit', '-q', '-m', 'rename']);
  const env = verifiedBinding(dir, 'feature/rename');
  const result = decidePreviewBuild({ project: 'web', cwd: dir, env });
  assert.equal(result.build, true, result.reason);
});

test('nested project cwd resolves repo root', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/web-only']);
  writeFileSync(join(dir, 'apps', 'web', 'page.tsx'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'web only']);
  const env = verifiedBinding(dir, 'feature/web-only');
  const nested = join(dir, 'apps', 'web');
  const result = decidePreviewBuild({ project: 'api', cwd: nested, env });
  assert.equal(result.build, false, result.reason);
});

test('wrong target SHA builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = verifiedBinding(dir, 'feature/api-only');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  binding.targetSha = '0'.repeat(40);
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const result = decidePreviewBuild({ project: 'web', cwd: dir, env });
  assert.equal(result.build, true);
  assert.equal(result.failOpen, true);
});

test('missing preview builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = verifiedBinding(dir, 'feature/api-only');
  env.VERCEL_ENV = 'production';
  const result = decidePreviewBuild({ project: 'web', cwd: dir, env });
  assert.equal(result.build, true);
});

test('missing trigger builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = verifiedBinding(dir, 'feature/api-only');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  delete binding.preview;
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const result = decidePreviewBuild({ project: 'web', cwd: dir, env });
  assert.equal(result.build, true);
});

test('missing source ref builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = verifiedBinding(dir, 'feature/api-only');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  delete binding.sourceRef;
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const result = decidePreviewBuild({ project: 'web', cwd: dir, env });
  assert.equal(result.build, true);
});

test('missing source SHA builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = verifiedBinding(dir, 'feature/api-only');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  delete binding.sourceSha;
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const result = decidePreviewBuild({ project: 'web', cwd: dir, env });
  assert.equal(result.build, true);
});

test('missing target SHA builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = verifiedBinding(dir, 'feature/api-only');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  delete binding.targetSha;
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const result = decidePreviewBuild({ project: 'web', cwd: dir, env });
  assert.equal(result.build, true);
});

test('cli smoke runs', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = verifiedBinding(dir, 'feature/api-only');
  const script = join(process.cwd(), 'scripts', 'ci', 'vercel-preview-filter.mjs');
  const build = spawnSync('node', [script, '--project', 'web', '--json'], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(build.status, 0, build.stderr);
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

test('nul paths preserved', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/space']);
  mkdirSync(join(dir, 'apps', 'web', 'dir with space'), { recursive: true });
  writeFileSync(join(dir, 'apps', 'web', 'dir with space', 'file.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'space']);
  const mb = git(dir, ['merge-base', 'develop', 'feature/space']).trim();
  const files = getChangedFiles(dir, mb);
  assert.ok(files.some(f => f.includes('dir with space')));
});
