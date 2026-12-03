import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(process.cwd(), 'scripts', 'ci', 'vercel-preview-filter.mjs');

function git(dir, args) {
  return execFileSync('git', args, { cwd: dir, encoding: 'utf8' });
}

function runCli(dir, project, env) {
  return spawnSync('node', [SCRIPT, '--project', project], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } });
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

function verifiedBinding(dir, branch, targetRef = 'refs/heads/develop') {
  const head = git(dir, ['rev-parse', 'HEAD']).trim();
  const targetSha = git(dir, ['rev-parse', `${targetRef}^{commit}`]).trim();
  const binding = {
    event: 'gitlab-merge-request-preview',
    project: null,
    repository: 'trackgym101/gymsas',
    mrId: '42',
    sourceRef: branch,
    sourceSha: head,
    targetRef,
    targetSha,
  };
  return { binding, head, targetSha };
}

function makeEnv(dir, branch, project, targetRef = 'refs/heads/develop') {
  const { binding } = verifiedBinding(dir, branch, targetRef);
  binding.project = project;
  return {
    VERCEL_GIT_PROVIDER: 'gitlab',
    VERCEL_GIT_REPO_OWNER: 'trackgym101',
    VERCEL_GIT_REPO_SLUG: 'gymsas',
    VERCEL_GIT_COMMIT_REF: branch,
    VERCEL_GIT_COMMIT_SHA: git(dir, ['rev-parse', 'HEAD']).trim(),
    VERCEL_GIT_PULL_REQUEST_ID: '42',
    VERCEL_ENV: 'preview',
    VERCEL_GITLAB_PREVIEW_BINDING: JSON.stringify(binding),
  };
}

test('core matrix: web-only builds web and skips api', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/web-only']);
  writeFileSync(join(dir, 'apps', 'web', 'page.tsx'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'web only']);
  const env = makeEnv(dir, 'feature/web-only', 'web');
  const web = runCli(dir, 'web', env);
  const apiEnv = { ...env, VERCEL_GITLAB_PREVIEW_BINDING: JSON.stringify({ ...JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING), project: 'api' }) };
  const api = runCli(dir, 'api', apiEnv);
  assert.equal(web.status, 1);
  assert.equal(api.status, 0);
});

test('core matrix: api-only skips web and builds api', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'route.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'api');
  const api = runCli(dir, 'api', env);
  const webEnv = { ...env, VERCEL_GITLAB_PREVIEW_BINDING: JSON.stringify({ ...JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING), project: 'web' }) };
  const web = runCli(dir, 'web', webEnv);
  assert.equal(api.status, 1);
  assert.equal(web.status, 0);
});

test('shared input builds both projects', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/shared']);
  writeFileSync(join(dir, 'pnpm-lock.yaml'), 'lock2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'shared']);
  for (const project of ['web', 'api']) {
    const env = makeEnv(dir, 'feature/shared', project);
    const res = runCli(dir, project, env);
    assert.equal(res.status, 1, project);
  }
});

test('mixed paths build both projects', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/mixed']);
  writeFileSync(join(dir, 'apps', 'web', 'page.tsx'), 'x\n');
  writeFileSync(join(dir, 'apps', 'api', 'route.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'mixed']);
  for (const project of ['web', 'api']) {
    const env = makeEnv(dir, 'feature/mixed', project);
    const res = runCli(dir, project, env);
    assert.equal(res.status, 1, project);
  }
});

test('empty commit builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/empty']);
  run(['commit', '--allow-empty', '-q', '-m', 'empty']);
  const env = makeEnv(dir, 'feature/empty', 'web');
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('develop always builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', 'develop']);
  const env = makeEnv(dir, 'develop', 'web');
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('main always builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'main']);
  run(['commit', '--allow-empty', '-q', '-m', 'mainhead']);
  const env = makeEnv(dir, 'main', 'web');
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('missing binding builds', t => {
  const { dir } = tempRepo(t);
  const res = runCli(dir, 'web', {});
  assert.equal(res.status, 1);
});

test('alias PREVIEW_BINDING ignored', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const aliasEnv = { ...env };
  delete aliasEnv.VERCEL_GITLAB_PREVIEW_BINDING;
  aliasEnv.PREVIEW_BINDING = env.VERCEL_GITLAB_PREVIEW_BINDING;
  const res = runCli(dir, 'web', aliasEnv);
  assert.equal(res.status, 1);
});

test('environment-only instead of event builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  delete binding.event;
  binding.environment = 'preview';
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('missing project builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  delete binding.project;
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('mismatched project builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  binding.project = 'api';
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('missing repository builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  delete binding.repository;
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('mismatched repository builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  binding.repository = 'other/repo';
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('missing source ref builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  delete binding.sourceRef;
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('mismatched source ref builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  binding.sourceRef = 'other-branch';
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('missing source SHA builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  delete binding.sourceSha;
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('mismatched source SHA builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  binding.sourceSha = '0'.repeat(40);
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('missing target ref builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  delete binding.targetRef;
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('non-qualified target ref builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web', 'develop');
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('missing target SHA builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  delete binding.targetSha;
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('mismatched target SHA builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  binding.targetSha = '0'.repeat(40);
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('missing preview env builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  env.VERCEL_ENV = 'production';
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('missing trigger builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  delete binding.event;
  binding.environment = 'preview';
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('shallow clone builds (real clone)', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const shallowDir = mkdtempSync(join(tmpdir(), 'shallow-'));
  t.after(() => rmSync(shallowDir, { recursive: true, force: true }));
  execFileSync('git', ['clone', '--depth=1', '--branch', 'feature/api-only', '--no-local', dir, shallowDir], { encoding: 'utf8' });
  assert.equal(git(shallowDir, ['rev-parse', '--is-shallow-repository']).trim(), 'true');
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const head = git(shallowDir, ['rev-parse', 'HEAD']).trim();
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  binding.sourceSha = head;
  env.VERCEL_GIT_COMMIT_SHA = head;
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(shallowDir, 'web', env);
  assert.equal(res.status, 1);
  assert.match(res.stdout, /shallow repository/);
});

test('ambiguous merge base builds', t => {
  const dir = mkdtempSync(join(tmpdir(), 'ambig-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'Test']);
  const rootFile = join(dir, 'f');
  writeFileSync(rootFile, 'root\n');
  git(dir, ['add', 'f']);
  function g(args, env = {}) {
    return execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } }).trim();
  }
  writeFileSync(join(dir, 'f'), 'root\n');
  const blobR = g(['hash-object', '-w', join(dir, 'f')]);
  let envIdx = { GIT_INDEX_FILE: join(dir, 'idx_root') };
  g(['read-tree', '--empty'], envIdx);
  g(['update-index', '--add', '--cacheinfo', `100644,${blobR},f`], envIdx);
  const treeR = g(['write-tree'], envIdx);
  const commitR = g(['commit-tree', treeR, '-m', 'root']);

  writeFileSync(join(dir, 'a.txt'), 'a\n');
  const blobA = g(['hash-object', '-w', join(dir, 'a.txt')]);
  envIdx = { GIT_INDEX_FILE: join(dir, 'idx_a') };
  g(['read-tree', commitR + '^{tree}'], envIdx);
  g(['update-index', '--add', '--cacheinfo', `100644,${blobA},a.txt`], envIdx);
  const treeA = g(['write-tree'], envIdx);
  const commitA = g(['commit-tree', treeA, '-p', commitR, '-m', 'a']);

  writeFileSync(join(dir, 'b.txt'), 'b\n');
  const blobB = g(['hash-object', '-w', join(dir, 'b.txt')]);
  envIdx = { GIT_INDEX_FILE: join(dir, 'idx_b') };
  g(['read-tree', commitR + '^{tree}'], envIdx);
  g(['update-index', '--add', '--cacheinfo', `100644,${blobB},b.txt`], envIdx);
  const treeB = g(['write-tree'], envIdx);
  const commitB = g(['commit-tree', treeB, '-p', commitR, '-m', 'b']);

  const commitC = g(['commit-tree', treeA, '-p', commitA, '-p', commitB, '-m', 'c']);
  const commitD = g(['commit-tree', treeB, '-p', commitB, '-p', commitA, '-m', 'd']);

  const mb = g(['merge-base', '--all', commitC, commitD]);
  const mbCount = mb.split(/\r?\n/).filter(Boolean).length;
  assert.equal(mbCount, 2);

  g(['update-ref', 'HEAD', commitC]);
  g(['update-ref', 'refs/heads/target', commitD]);

  const binding = {
    event: 'gitlab-merge-request-preview',
    project: 'web',
    repository: 'trackgym101/gymsas',
    mrId: '42',
    sourceRef: 'feature/ambig',
    sourceSha: commitC,
    targetRef: 'refs/heads/target',
    targetSha: commitD,
  };
  const env = {
    VERCEL_GIT_PROVIDER: 'gitlab',
    VERCEL_GIT_REPO_OWNER: 'trackgym101',
    VERCEL_GIT_REPO_SLUG: 'gymsas',
    VERCEL_GIT_COMMIT_REF: 'feature/ambig',
    VERCEL_GIT_COMMIT_SHA: commitC,
    VERCEL_GIT_PULL_REQUEST_ID: '42',
    VERCEL_ENV: 'preview',
    VERCEL_GITLAB_PREVIEW_BINDING: JSON.stringify(binding),
  };
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
  assert.match(res.stdout, /ambiguous merge base/);
});

test('rename builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/rename']);
  run(['mv', 'apps/web/index.ts', 'apps/api/renamed.ts']);
  run(['add', '-A']);
  run(['commit', '-q', '-m', 'rename']);
  const env = makeEnv(dir, 'feature/rename', 'web');
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('unknown path builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/unknown']);
  mkdirSync(join(dir, 'mystery'), { recursive: true });
  writeFileSync(join(dir, 'mystery', 'file.txt'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'mystery']);
  const env = makeEnv(dir, 'feature/unknown', 'web');
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('nested cwd resolves root', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/web-only']);
  writeFileSync(join(dir, 'apps', 'web', 'page.tsx'), 'x\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'web only']);
  const env = makeEnv(dir, 'feature/web-only', 'api');
  const nested = join(dir, 'apps', 'web');
  const res = runCli(nested, 'api', env);
  assert.equal(res.status, 0);
});

test('wrong target SHA builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api2\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  const binding = JSON.parse(env.VERCEL_GITLAB_PREVIEW_BINDING);
  binding.targetSha = '0'.repeat(40);
  env.VERCEL_GITLAB_PREVIEW_BINDING = JSON.stringify(binding);
  const res = runCli(dir, 'web', env);
  assert.equal(res.status, 1);
});

test('missing or mismatched native repository metadata builds', t => {
  const { dir, run } = tempRepo(t);
  run(['checkout', '-q', '-b', 'feature/api-only']);
  writeFileSync(join(dir, 'apps', 'api', 'new.ts'), 'api\n');
  run(['add', '.']);
  run(['commit', '-q', '-m', 'api only']);
  const env = makeEnv(dir, 'feature/api-only', 'web');
  assert.equal(runCli(dir, 'web', env).status, 0);
  for (const owner of ['', 'another-group']) {
    const result = runCli(dir, 'web', { ...env, VERCEL_GIT_REPO_OWNER: owner });
    assert.equal(result.status, 1);
    assert.match(result.stdout, /repository identity mismatch/);
  }
});
