import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { runTrustedProcess } from '../ci/trusted-process.mjs';
import { applyRegisteredMigrations, manifestPath, receiptFile } from './apply-migrations.mjs';
import { withMigrationLock } from './migration-lock.mjs';

const migrations = {
  '20260928225500_initial_schema.sql': '2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae',
  '20260929120000_secure_organizations_runtime.sql': 'f5ca38f7480201d2e3d2c711e91b894f34fdd1548807267fb5e0b6a7a4f4b7bff',
};
const push = 'scripts/db/run-cli.mjs db push --yes --skip-vault';
const syntheticCredential = 'postgresql://postgres.hlycqcypnlycidpgkkyb:synthetic-receipt-token@aws-1-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require';
const forbidden = ['postgres://', 'postgresql://', 'password', 'MIGRATION_DATABASE_URL', '://', 'synthetic-receipt-token'];
let repo;
let receiptPath;
let tempSiblings;
let head;
let branchName;

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'gymtrack-manual-receipt-'));
  receiptPath = join(repo, receiptFile);
  tempSiblings = () => readdirSync(repo).filter(name => name.endsWith('.tmp'));
  const git = (...args) => String(runTrustedProcess('git', ['-c', 'user.name=Gymtrack Receipt Fixture',
    '-c', 'user.email=receipt-fixture@example.invalid',
    '-c', 'init.defaultBranch=receipt-fixture', ...args],
  { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim();
  mkdirSync(join(repo, dirname(manifestPath)), { recursive: true });
  writeFileSync(join(repo, manifestPath), JSON.stringify(migrations, null, 2) + '\n');
  writeFileSync(join(repo, '.gitignore'), `${receiptFile}\n`);
  git('init');
  git('add', '--all');
  git('commit', '--message', 'registered candidate');
  head = git('rev-parse', 'HEAD');
  branchName = git('rev-parse', '--abbrev-ref', 'HEAD');
});

after(() => rmSync(repo, { recursive: true, force: true }));

function fixtureSql(record) {
  const connection = async strings => {
    const query = strings[0];
    if (query.includes('try_advisory_lock')) {
      record.push('lock');
      return [{ acquired: true }];
    }
    if (query.includes('schema_migrations')) {
      // The applied history read of the plain apply path. The fixture starts
      // with an empty history, so every registered migration is pending.
      record.push('history');
      return [];
    }
    record.push('unlock');
    return [{ acquired: true }];
  };
  connection.release = () => record.push('release');
  return { reserve: async () => connection, end: async () => void record.push('end') };
}

// Records every migration step, whether the stale receipt was still on disk when
// the step started, and where the application failed.
async function attempt({ failAt = '' } = {}) {
  const record = [];
  const sql = fixtureSql(record);
  const run = async (file, ...args) => {
    const command = [file, ...args].join(' ');
    record.push({ step: command, staleReceiptPresent: existsSync(receiptPath) });
    if (command === failAt) throw new Error('Migration step failed; inspect the database before retrying.');
  };
  const error = await applyRegisteredMigrations({ environment: 'dev', manual: true, cwd: repo,
    openSql: () => sql, run, verifyMigrations: () => {} }).then(() => undefined, thrown => thrown);
  const steps = record.filter(entry => typeof entry === 'object').map(entry => entry.step);
  return { error, steps, record, sawStaleReceipt: record.some(entry => entry?.staleReceiptPresent) };
}

function withCredential(fn) {
  const previous = process.env.MIGRATION_DATABASE_URL;
  process.env.MIGRATION_DATABASE_URL = syntheticCredential;
  return Promise.resolve().then(fn).finally(() => {
    if (previous === undefined) delete process.env.MIGRATION_DATABASE_URL;
    else process.env.MIGRATION_DATABASE_URL = previous;
  });
}

test('the fixture repository is a committed candidate', () => {
  assert.match(head, /^[0-9a-f]{40}$/);
  assert.equal(branchName, 'receipt-fixture');
  assert.equal(existsSync(receiptPath), false);
});

test('a successful run records a schema-versioned candidate receipt under the lock', async () => {
  await withCredential(async () => {
    const { error, steps, record, sawStaleReceipt } = await attempt();
    assert.equal(error, undefined);
    assert.deepEqual(steps, ['scripts/db/run-cli.mjs migration list', 'scripts/db/verify-state.mjs before',
      'scripts/db/run-cli.mjs db push --dry-run --skip-vault', 'scripts/db/verify-state.mjs before',
      push, 'scripts/db/run-cli.mjs migration list', 'scripts/db/verify-state.mjs after']);
    assert.equal(sawStaleReceipt, false);
    assert.equal(record[0], 'lock');
    assert.deepEqual(record.slice(-3), ['unlock', 'release', 'end']);
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    assert.deepEqual(Object.keys(receipt), ['schemaVersion', 'environment', 'status', 'startedAt', 'completedAt', 'candidate', 'migrations']);
    assert.equal(receipt.schemaVersion, 1);
    assert.equal(receipt.environment, 'dev');
    assert.equal(receipt.status, 'success');
    assert.deepEqual(receipt.candidate, { sha: head, branch: branchName, workingTreeClean: true });
    assert.deepEqual(receipt.migrations, migrations);
    for (const stamp of [receipt.startedAt, receipt.completedAt]) {
      assert.equal(new Date(stamp).toISOString(), stamp);
    }
    assert.ok(Date.parse(receipt.startedAt) <= Date.parse(receipt.completedAt));
    assert.deepEqual(tempSiblings(), []);
  });
});

test('a successful receipt carries no credential content', async () => {
  const { error } = await withCredential(() => attempt());
  assert.equal(error, undefined);
  const serialized = readFileSync(receiptPath, 'utf8');
  const nodes = value => value === null || typeof value !== 'object' ? [String(value)]
    : Object.entries(value).flatMap(([key, nested]) => [key, ...nodes(nested)]);
  for (const text of nodes(JSON.parse(serialized))) {
    for (const marker of forbidden) {
      assert.ok(!text.toLowerCase().includes(marker), `receipt must not contain ${marker}`);
    }
  }
  assert.ok(!serialized.includes('synthetic-receipt-token'));
});

test('a failed preparation step leaves no success receipt', async () => {
  const { error, steps, sawStaleReceipt } = await attempt({ failAt: 'scripts/db/verify-state.mjs before' });
  assert.equal(error.message, 'Migration step failed; inspect the database before retrying.');
  assert.ok(!steps.some(step => step.includes('--yes')));
  assert.equal(sawStaleReceipt, false);
  assert.equal(existsSync(receiptPath), false);
  assert.deepEqual(tempSiblings(), []);
});

test('a failed SQL push leaves no success receipt', async () => {
  const { error, steps } = await attempt({ failAt: push });
  assert.equal(error.message, 'Migration step failed; inspect the database before retrying.');
  assert.ok(steps.includes(push));
  assert.equal(existsSync(receiptPath), false);
  assert.deepEqual(tempSiblings(), []);
});

test('a failed post-check leaves no receipt even though the SQL push succeeded', async () => {
  const { error, steps, record } = await attempt({ failAt: 'scripts/db/verify-state.mjs after' });
  assert.equal(error.message, 'Migration step failed; inspect the database before retrying.');
  assert.ok(steps.includes(push));
  assert.equal(steps.at(-1), 'scripts/db/verify-state.mjs after');
  assert.ok(record.includes('release'));
  assert.equal(record.at(-1), 'end');
  assert.equal(existsSync(receiptPath), false);
  assert.deepEqual(tempSiblings(), []);
});

test('a stale success receipt is invalidated before application and never survives a failure', async () => {
  const stale = { schemaVersion: 1, environment: 'dev', status: 'success',
    startedAt: '2026-10-01T08:00:00.000Z', completedAt: '2026-10-01T08:01:00.000Z',
    candidate: { sha: 'a'.repeat(40), branch: 'stale-branch', workingTreeClean: true }, migrations };
  writeFileSync(receiptPath, JSON.stringify(stale, null, 2) + '\n');
  const failed = await attempt({ failAt: push });
  assert.equal(failed.error.message, 'Migration step failed; inspect the database before retrying.');
  assert.equal(failed.sawStaleReceipt, false, 'the stale receipt must be gone before the first migration step');
  assert.throws(() => readFileSync(receiptPath), { code: 'ENOENT' });
  assert.deepEqual(tempSiblings(), []);

  writeFileSync(receiptPath, JSON.stringify(stale, null, 2) + '\n', { flag: 'wx' });
  const succeeded = await attempt();
  assert.equal(succeeded.error, undefined);
  assert.equal(succeeded.sawStaleReceipt, false);
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  assert.notEqual(receipt.candidate.sha, stale.candidate.sha);
  assert.equal(receipt.candidate.sha, head);
  assert.deepEqual(tempSiblings(), []);
});

test('no temporary receipt sibling survives success or failure', async () => {
  for (const failAt of ['', push, 'scripts/db/verify-state.mjs after']) {
    const { error } = await attempt({ failAt });
    if (failAt) assert.equal(error?.message, 'Migration step failed; inspect the database before retrying.');
    else assert.equal(error, undefined);
    assert.deepEqual(tempSiblings(), []);
  }
});
