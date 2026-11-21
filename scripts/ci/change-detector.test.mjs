import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  VALIDATION_JOBS,
  classifyChanges,
  collectChangedPaths,
  reconcileGatePlan,
} from './change-detector.mjs';

const detector = resolve(import.meta.dirname, 'change-detector.mjs');
const headSha = 'a'.repeat(40);
const mergeBase = 'b'.repeat(40);
const webPath = 'apps/web/src/app/page.tsx';
const docsPath = 'docs/simple-delivery.md';

function plan(changedPaths, overrides = {}) {
  return classifyChanges({
    branch: 'feature/449-example',
    headSha,
    baseRef: 'origin/develop',
    mergeBase,
    changedPaths,
    ...overrides,
  });
}

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout.trim();
}

function write(cwd, path, content) {
  const target = join(cwd, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function commit(cwd, message) {
  git(cwd, ['add', '-A']);
  git(cwd, ['commit', '-m', message]);
}

function temporaryRepository(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'change-detector-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  git(cwd, ['init', '-b', 'develop']);
  git(cwd, ['config', 'user.email', 'agent@example.com']);
  git(cwd, ['config', 'user.name', 'Agent']);
  write(cwd, 'README.md', 'base\n');
  commit(cwd, 'base');
  return cwd;
}

test('docs-only change on a feature branch selects no validation job and explains every skip', () => {
  const result = plan([docsPath, 'docs/agents/testing-debugging.md', 'README.md']);
  assert.equal(result.mode, 'selective');
  assert.deepEqual(result.selectedJobs, []);
  assert.deepEqual(result.skippedJobs, [...VALIDATION_JOBS]);
  for (const job of result.skippedJobs) assert.ok(result.reasons[job].length > 0, `${job} needs a reason`);
  assert.equal(reconcileGatePlan(result, []).ok, true);
});

test('merge-base detection reports every commit in the MR, never only the docs tip', (t) => {
  const cwd = temporaryRepository(t);
  const baseCommit = git(cwd, ['rev-parse', 'HEAD']);
  git(cwd, ['checkout', '-b', 'feature/449-web']);
  write(cwd, webPath, 'export default function Page() { return null; }\n');
  commit(cwd, 'web page');
  write(cwd, docsPath, '# delivery\n');
  commit(cwd, 'docs only tip');

  const collected = collectChangedPaths({ cwd, baseRef: 'develop' });
  assert.equal(collected.mergeBase, baseCommit);
  assert.deepEqual(collected.paths, [docsPath, webPath].sort());

  const result = classifyChanges({
    branch: 'feature/449-web',
    headSha: collected.headSha,
    baseRef: 'develop',
    mergeBase: collected.mergeBase,
    changedPaths: collected.paths,
  });
  assert.equal(result.mode, 'selective');
  assert.ok(result.selectedJobs.includes('web-validation'));
  assert.ok(result.selectedJobs.includes('member-browser-validation'));
  assert.ok(!result.selectedJobs.includes('database-validation'));

  const cli = spawnSync(process.execPath, [detector, '--base', 'develop', '--branch', 'feature/449-web', '--json'], { cwd, encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  const output = JSON.parse(cli.stdout);
  assert.deepEqual(output.changedPaths, [docsPath, webPath].sort());
  assert.equal(output.baseSha, baseCommit);
  assert.equal(output.mergeBase, baseCommit);
  assert.equal(output.headSha, collected.headSha);
  assert.deepEqual(output.selectedJobs, ['web-validation', 'member-browser-validation']);
});

test('protected branches force full validation even for a docs-only diff', () => {
  for (const branch of ['develop', 'main', 'refs/heads/develop']) {
    const result = plan([docsPath], { branch });
    assert.equal(result.mode, 'full', branch);
    assert.deepEqual(result.selectedJobs, [...VALIDATION_JOBS]);
    assert.deepEqual(result.skippedJobs, []);
    assert.match(result.reasons.mode, /Protected branch/);
  }
});

test('fail-closed inputs force full validation', () => {
  const cases = [
    ['unknown/path.txt'],
    ['.circleci/config.yml'],
    ['package.json'],
    ['pnpm-lock.yaml'],
    ['supabase/migrations/0001_init.sql'],
    ['docs/customer-domain-api-contract.yaml'],
    ['docs/payment-periods.md'],
    ['apps/web/src/lib/auth/session.ts'],
    ['apps/api/src/database/database.service.ts'],
    ['scripts/ci/circleci-evidence.mjs'],
    ['scripts/delivery/circleci-collector.mjs'],
    ['docker/api.Dockerfile'],
    [webPath, 'apps/api/src/members/members.service.ts'],
  ];
  for (const changedPaths of cases) {
    const result = plan(changedPaths);
    assert.equal(result.mode, 'full', changedPaths.join(', '));
    assert.deepEqual(result.skippedJobs, [], changedPaths.join(', '));
    assert.deepEqual(result.selectedJobs, [...VALIDATION_JOBS], changedPaths.join(', '));
  }
});

test('missing identity or an empty diff forces full validation', () => {
  assert.equal(plan([docsPath], { branch: '' }).mode, 'full');
  assert.equal(plan([docsPath], { headSha: '' }).mode, 'full');
  assert.equal(plan([docsPath], { baseRef: '' }).mode, 'full');
  assert.equal(plan([docsPath], { mergeBase: '' }).mode, 'full');
  assert.equal(plan([]).mode, 'full');
  assert.equal(plan(undefined).mode, 'full');
  assert.equal(plan([docsPath], { changedPaths: [docsPath, 42] }).mode, 'full');
});

test('web-only change selects web and member browser validation', () => {
  const result = plan([webPath, 'apps/web/src/lib/api/server-api.ts']);
  assert.equal(result.mode, 'selective');
  assert.deepEqual(result.selectedJobs, ['web-validation', 'member-browser-validation']);
  assert.deepEqual(result.skippedJobs, ['api-unit-validation', 'api-e2e-validation', 'delivery-validation', 'database-validation']);
  for (const job of result.skippedJobs) assert.ok(result.reasons[job].length > 0, `${job} needs a reason`);
});

test('API-only change selects conservative API validation and explains other skips', () => {
  const result = plan(['apps/api/src/members/members.service.ts', 'apps/api/test/members/members.spec.ts']);
  assert.equal(result.mode, 'selective');
  assert.deepEqual(result.selectedJobs, ['api-unit-validation', 'api-e2e-validation']);
  assert.deepEqual(result.skippedJobs, ['web-validation', 'delivery-validation', 'database-validation', 'member-browser-validation']);
  for (const job of result.skippedJobs) assert.ok(result.reasons[job].length > 0, `${job} needs a reason`);
});

test('reconcileGatePlan accepts a valid selective run with recorded skips', () => {
  const result = plan([webPath]);
  const verdict = reconcileGatePlan(result, [
    { name: 'web-validation', status: 'success' },
    { name: 'member-browser-validation', status: 'success' },
  ]);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.mode, 'selective');
  assert.deepEqual(verdict.executed, ['member-browser-validation', 'web-validation']);
  assert.deepEqual(verdict.skipped.map(entry => entry.job), result.skippedJobs);
  assert.equal(reconcileGatePlan(result, { headSha: result.headSha, jobs: ['web-validation', 'member-browser-validation'] }).ok, true);
});

test('reconcileGatePlan rejects a skipped job with no explicit reason', () => {
  const result = plan([webPath]);
  delete result.reasons['api-unit-validation'];
  assert.throws(() => reconcileGatePlan(result, ['web-validation', 'member-browser-validation']), /has no explicit reason/);
});

test('reconcileGatePlan rejects a selected job that did not run', () => {
  const result = plan([webPath]);
  assert.throws(() => reconcileGatePlan(result, ['web-validation']), /did not run/);
});

test('reconcileGatePlan rejects a failed job', () => {
  const result = plan([webPath]);
  assert.throws(
    () => reconcileGatePlan(result, [{ name: 'web-validation', status: 'success' }, { name: 'member-browser-validation', status: 'failed' }]),
    /not successful/,
  );
});

test('reconcileGatePlan rejects a head SHA mismatch', () => {
  const result = plan([webPath]);
  assert.throws(
    () => reconcileGatePlan(result, { headSha: 'c'.repeat(40), jobs: ['web-validation', 'member-browser-validation'] }),
    /not planned head/,
  );
});

test('reconcileGatePlan rejects jobs that the plan does not list', () => {
  const result = plan([webPath]);
  assert.throws(
    () => reconcileGatePlan(result, ['web-validation', 'member-browser-validation', 'validation-gate']),
    /Unexpected job/,
  );
});

test('reconcileGatePlan rejects unexplained skips and missing jobs in full mode', () => {
  const full = plan(['package.json']);
  assert.equal(reconcileGatePlan(full, [...VALIDATION_JOBS]).ok, true);
  assert.throws(() => reconcileGatePlan(full, ['web-validation']), /did not run/);
  assert.throws(() => reconcileGatePlan({ ...full, selectedJobs: full.selectedJobs.filter(job => job !== 'database-validation'), skippedJobs: ['database-validation'], reasons: { ...full.reasons, 'database-validation': 'no reason needed' } }, [...VALIDATION_JOBS]), /cannot skip/);
  assert.throws(() => reconcileGatePlan({ ...full, headSha: '' }, [...VALIDATION_JOBS]), /exact head SHA/);
});
