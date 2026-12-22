import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applySteps } from './apply-steps.mjs';
import { buildSuccessReceipt, manifestPath, prepareGuard } from './apply-migrations.mjs';
import { assertCandidateUnchanged, buildCandidate, readCandidateState } from './migration-candidate.mjs';

const head = '4f1c9d3ab27e5c0168bd4a7f29e0c3d5b6a18247';
const movedHead = 'c7b30e5d91a24f6802c4be9371d5a80f63e9c471';
const branch = 'chore/45-developer_platform_readiness_and_quality_gates';
const manifest = readFileSync(new URL(`../../${manifestPath}`, import.meta.url), 'utf8');
const clean = { sha: head, branch, porcelain: '' };
const startedAt = '2026-10-06T09:15:04.120Z';
const completedAt = '2026-10-06T09:16:47.900Z';
const push = 'scripts/db/run-cli.mjs db push --yes --skip-vault';
const dryRun = 'scripts/db/run-cli.mjs db push --dry-run --skip-vault';

function recordingRun() {
  const calls = [];
  return { calls, run: async (...args) => void calls.push(args.join(' ')) };
}

function guard({ manual = true, candidate = buildCandidate(clean), current = clean, manifestText = manifest } = {}) {
  return prepareGuard({ manual, candidate, manifest: manifestText, readCandidate: () => current, verifyMigrations: () => {} });
}

function rejection(fn) {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return assert.fail('expected a rejection');
}

function candidateFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'gymtrack-candidate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  writeFileSync(join(root, '.gitignore'), readFileSync(new URL('../../.gitignore', import.meta.url), 'utf8').replaceAll('\r\n', '\n'));
  writeFileSync(join(root, 'README.md'), 'fixture');
  git('init', '--quiet');
  git('config', 'core.autocrlf', 'false');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'base');
  return { root, git };
}

test('a clean committed candidate produces the documented receipt metadata', () => {
  const candidate = buildCandidate(clean);
  assert.deepEqual(candidate, { sha: head, branch, workingTreeClean: true });
  const receipt = buildSuccessReceipt({ environment: 'dev', startedAt, completedAt, candidate, manifest });
  assert.deepEqual(Object.keys(receipt), ['schemaVersion', 'environment', 'status', 'startedAt', 'completedAt', 'candidate', 'migrations']);
  assert.equal(receipt.schemaVersion, 1);
  assert.equal(receipt.environment, 'dev');
  assert.equal(receipt.status, 'success');
  assert.equal(receipt.startedAt, startedAt);
  assert.equal(receipt.completedAt, completedAt);
  assert.deepEqual(receipt.candidate, candidate);
  assert.deepEqual(receipt.migrations, JSON.parse(manifest));
  assert.ok(Date.parse(receipt.startedAt) <= Date.parse(receipt.completedAt));
  for (const stamp of [receipt.startedAt, receipt.completedAt]) {
    assert.equal(new Date(stamp).toISOString(), stamp, 'receipt timestamps must be UTC ISO');
  }
});

test('a receipt rejects any timestamp that is not UTC ISO', () => {
  const candidate = buildCandidate(clean);
  const receipt = overrides => buildSuccessReceipt({ environment: 'dev', startedAt, completedAt, candidate, manifest, ...overrides });
  for (const stamp of ['2026-10-06 09:15:04Z', '2026-10-06T09:15:04+02:00', 'yesterday', 1757146504120, undefined]) {
    assert.throws(() => receipt({ startedAt: stamp }), /startedAt/);
    assert.throws(() => receipt({ completedAt: stamp }), /completedAt/);
  }
});

const dirtyFixtures = [
  { name: 'staged', porcelain: 'M  supabase/migrations/20261005190000_add_organization_note.sql\nA  scripts/db/apply-migrations.mjs\n' },
  { name: 'unstaged', porcelain: ' M supabase/migrations/manifest.json\n M scripts/db/migration-candidate.mjs\n' },
  { name: 'untracked', porcelain: '?? supabase/migrations/20261006093000_create_session_index.sql\n' },
];

for (const fixture of dirtyFixtures) {
  test(`a ${fixture.name} change rejects the manual candidate`, () => {
    const error = rejection(() => buildCandidate({ ...clean, porcelain: fixture.porcelain }));
    assert.match(error.message, /clean working tree/);
    assert.match(error.message, /staged, unstaged and untracked changes must be committed first/);
    assert.equal(error.operatorMessage, error.message);
    for (const line of fixture.porcelain.trim().split('\n')) {
      assert.ok(error.message.includes(line.slice(3)), `expected ${line.slice(3)} to be reported`);
    }
  });
}

test('a dirty tree never yields candidate evidence claiming a clean tree', () => {
  for (const fixture of dirtyFixtures) assert.throws(() => buildCandidate({ ...clean, porcelain: fixture.porcelain }));
  assert.deepEqual(buildCandidate({ ...clean, porcelain: '\n' }), { sha: head, branch, workingTreeClean: true });
  assert.throws(() => buildCandidate({ ...clean, porcelain: undefined }), /could not read Git working-tree status/);
});

test('a candidate error reports safe, printable, bounded paths', () => {
  const escape = `?? ${'a'.repeat(120)}\u001b[31mred\u001b[2J\n`;
  const error = rejection(() => buildCandidate({ ...clean, porcelain: escape }));
  const listed = error.message.slice(error.message.indexOf('first: ') + 'first: '.length, -1);
  assert.equal(listed, 'a'.repeat(77) + '...');
  assert.ok(!/[\u0000-\u001f\u007f]/.test(error.message));
  for (const marker of ['postgres://', 'postgresql://', 'password', 'MIGRATION_DATABASE_URL', '://']) {
    assert.ok(!error.message.includes(marker));
  }
  const many = Array.from({ length: 7 }, (_, index) => `?? file-${index}.sql\n`).join('');
  assert.match(rejection(() => buildCandidate({ ...clean, porcelain: many })).message,
    /file-0\.sql, file-1\.sql, file-2\.sql, file-3\.sql, file-4\.sql, and 2 more\.$/);
});

test('a detached HEAD yields a null branch', () => {
  assert.deepEqual(buildCandidate({ ...clean, branch: 'HEAD' }), { sha: head, branch: null, workingTreeClean: true });
  assert.deepEqual(buildCandidate({ ...clean, branch: '' }), { sha: head, branch: null, workingTreeClean: true });
  assert.equal(buildCandidate({ ...clean, branch: ' HEAD \n' }).branch, null);
  const receipt = buildSuccessReceipt({ environment: 'dev', startedAt, completedAt, candidate: buildCandidate({ ...clean, branch: 'HEAD' }), manifest });
  assert.equal(receipt.candidate.branch, null);
  for (const sha of ['not-a-commit', head.slice(0, 39), `${head}0`, undefined]) {
    assert.throws(() => buildCandidate({ ...clean, sha }), /full Git HEAD commit/);
  }
});

test('an unchanged candidate passes revalidation', () => {
  const candidate = buildCandidate(clean);
  assert.equal(assertCandidateUnchanged(candidate, clean).sha, head);
  assert.equal(assertCandidateUnchanged(candidate, { ...clean, branch: 'HEAD' }).branch, null);
  assert.throws(() => assertCandidateUnchanged(candidate, { ...clean, sha: movedHead }), /HEAD moved during preparation/);
  assert.throws(() => assertCandidateUnchanged(candidate, { ...clean, porcelain: ' M dirty.sql\n' }), /clean working tree/);
});

test('a HEAD move between capture and the pre-push guard prevents the SQL push', async () => {
  const { calls, run } = recordingRun();
  await assert.rejects(applySteps({ run, manual: true, verifyFiles: guard({ current: { ...clean, sha: movedHead } }) }),
    /HEAD moved during preparation/);
  assert.deepEqual(calls, ['scripts/db/run-cli.mjs migration list', 'scripts/db/verify-state.mjs before', dryRun, 'scripts/db/verify-state.mjs before']);
  assert.ok(!calls.some(command => command.includes('--yes')));
});

test('a newly dirty file between capture and the pre-push guard prevents the SQL push', async () => {
  const { calls, run } = recordingRun();
  await assert.rejects(applySteps({ run, manual: true, verifyFiles: guard({ current: { ...clean, porcelain: '?? supabase/migrations/draft.sql\n' } }) }),
    /clean working tree/);
  assert.ok(calls.includes(dryRun));
  assert.ok(!calls.some(command => command.includes('--yes')));
});

test('an unchanged candidate lets the SQL push proceed for manual and protected runs', async () => {
  for (const manual of [true, false]) {
    const { calls, run } = recordingRun();
    await applySteps({ run, manual, verifyFiles: guard({ manual, candidate: manual ? buildCandidate(clean) : null }) });
    assert.ok(calls.includes(push), `push must run for manual=${manual}`);
  }
});

test('protected application never reads candidate identity and never requires a clean tree', async () => {
  let reads = 0;
  const readCandidate = () => { reads += 1; throw new Error('protected CI must not require a clean tree'); };
  const { calls, run } = recordingRun();
  const verifyFiles = prepareGuard({ manual: false, candidate: null, manifest, readCandidate, verifyMigrations: () => {} });
  await applySteps({ run, manual: false, verifyFiles });
  assert.equal(reads, 0);
  assert.ok(calls.includes('scripts/ci/assert-current-head.mjs'));
  assert.ok(calls.includes(push));
});

test('the guard still refuses a migration set changed during preparation', () => {
  assert.doesNotThrow(() => guard()());
  assert.throws(() => guard({ manifestText: '{"20261005190000_changed.sql":"deadbeef"}\n' })(),
    /Migration set changed during preparation/);
  assert.throws(() => prepareGuard({ manual: true, candidate: buildCandidate(clean), manifest,
    readCandidate: () => clean, verifyMigrations: () => { throw new Error('checksum drift'); } })(),
  /checksum drift/);
});

test('an ignored .factory report leaves a real candidate clean but an unignored file fails', t => {
  const { root, git } = candidateFixture(t);
  mkdirSync(join(root, '.factory', 'reports'), { recursive: true });
  writeFileSync(join(root, '.factory', 'reports', 'example.md'), 'local task report');
  const state = readCandidateState({ cwd: root });
  assert.equal(state.porcelain, '');
  const candidate = buildCandidate(state);
  assert.equal(candidate.workingTreeClean, true);
  assert.equal(candidate.sha, git('rev-parse', 'HEAD').toLowerCase());

  writeFileSync(join(root, 'draft.sql'), '-- untracked draft');
  const dirty = readCandidateState({ cwd: root });
  assert.match(dirty.porcelain, /\?\? draft\.sql/);
  assert.throws(() => buildCandidate(dirty), /clean working tree/);
});
