import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { runTrustedProcess } from '../ci/trusted-process.mjs';
import {
  applyCutoverPrefix,
  buildCutoverReceipt,
  manifestPath,
  receiptFile,
  receiptInvariantVersion,
  verifyCutoverBoundary,
} from './apply-cutover-prefix.mjs';

/**
 * The staged cutover procedure (GYM-77).
 *
 * The procedure installs exactly a validated registered prefix and stops at the
 * boundary. These tests use a temporary repository and a fake database, so they
 * prove the procedure's decisions — which migrations are installed, what is
 * refused before a write, and what a receipt may claim — without a hosted
 * database. The real PostgreSQL behaviour is proved by
 * `cutover-apply.test.mjs`.
 */

const files = {
  '20261019130000_demo_requests.sql': 'BEGIN;\nSELECT 1;\nCOMMIT;\n',
  '20261019140000_admin_application_review.sql': 'BEGIN;\nSELECT 2;\nCOMMIT;\n',
  '20261019170000_demo_request_receipts.sql': 'BEGIN;\nSELECT 3;\nCOMMIT;\n',
  '20261019180000_admin_application_review_isolation.sql': 'BEGIN;\nSELECT 4;\nCOMMIT;\n',
};

let repo;
let receiptPath;

before(() => {
  repo = mkdtempSync(join(tmpdir(), 'gymtrack-cutover-'));
  receiptPath = join(repo, receiptFile);
  mkdirSync(join(repo, dirname(manifestPath)), { recursive: true });
  const manifest = {};
  for (const [name, text] of Object.entries(files)) {
    writeFileSync(join(repo, 'supabase/migrations', name), text);
    manifest[name] = createHash('sha256').update(text).digest('hex');
  }
  writeFileSync(join(repo, manifestPath), JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(join(repo, '.gitignore'), `${receiptFile}\n`);
  const git = (...args) => String(runTrustedProcess('git', ['-c', 'user.name=Gymtrack Cutover Fixture',
    '-c', 'user.email=cutover-fixture@example.invalid',
    '-c', 'init.defaultBranch=cutover-fixture', ...args],
  { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).trim();
  git('init');
  git('add', '--all');
  git('commit', '--message', 'registered candidate');
});

after(() => rmSync(repo, { recursive: true, force: true }));

/** The checksum check of the registered files, as the real verifier does it. */
function verifyFixtureMigrations() {
  const manifest = JSON.parse(readFileSync(join(repo, manifestPath), 'utf8'));
  for (const [name, checksum] of Object.entries(manifest)) {
    const actual = createHash('sha256')
      .update(readFileSync(join(repo, 'supabase/migrations', name)))
      .digest('hex');
    if (actual !== checksum) throw new Error('Registered migration changed.');
  }
}

function fixtureConnection() {
  const statements = [];
  const connection = async (strings) => {
    statements.push(strings[0]);
    return [];
  };
  connection.unsafe = async (text) => {
    statements.push(text);
    return [];
  };
  return { connection, statements };
}

/**
 * Run the procedure against the fixture and record everything it did.
 */
async function attempt({
  throughVersion = '20261019170000',
  appliedHistory = ['20261019130000', '20261019140000'],
  failVerification = false,
  failRecording = false,
  verifyMigrations = verifyFixtureMigrations,
  moveCandidate = false,
} = {}) {
  const applied = [];
  const recorded = [];
  const verified = [];
  const { connection, statements } = fixtureConnection();
  let candidateReads = 0;
  await applyCutoverPrefix({
    environment: 'dev',
    throughVersion,
    cwd: repo,
    openSql: () => ({
      end: async () => undefined,
      reserve: async () => connection,
    }),
    readCandidate: () => {
      candidateReads += 1;
      const sha = String(runTrustedProcess('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' })).trim();
      return {
        sha: moveCandidate && candidateReads > 1 ? 'f'.repeat(40) : sha,
        branch: 'cutover-fixture',
        porcelain: '',
      };
    },
    verifyMigrations,
    lock: async (_sql, work) => work(connection),
    readHistory: async () => [...appliedHistory],
    applyMigration: async (_connection, { migration }) => { applied.push(migration.version); },
    recordVersion: async (_connection, { migration }) => {
      if (failRecording) throw new Error('the history row could not be written');
      recorded.push(migration.version);
    },
    verifyPreconditions: async () => undefined,
    verifyBoundary: async ({ boundary }) => {
      verified.push(boundary);
      if (failVerification) throw new Error('Boundary verification failed.');
    },
  });
  return { applied, recorded, verified, statements };
}

test('the first stage stops at its boundary and never installs the correcting migration', async () => {
  const result = await attempt({ throughVersion: '20261019170000' });
  assert.deepEqual(result.applied, ['20261019170000']);
  assert.equal(
    result.applied.includes('20261019180000'),
    false,
    'the stage must never install a version past its boundary',
  );
  assert.deepEqual(result.recorded, ['20261019170000']);
  assert.deepEqual(result.verified, ['20261019170000']);
});

test('the second stage resumes from the actual applied boundary', async () => {
  const result = await attempt({
    throughVersion: '20261019180000',
    appliedHistory: ['20261019130000', '20261019140000', '20261019170000'],
  });
  assert.deepEqual(result.applied, ['20261019180000']);
  assert.deepEqual(result.verified, ['20261019180000']);
});

test('the receipt records the commit, the boundary, the versions and the checksums', async () => {
  await attempt({ throughVersion: '20261019170000' });
  const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
  assert.equal(receipt.status, 'success');
  assert.equal(receipt.boundary, '20261019170000');
  assert.match(receipt.candidate.sha, /^[0-9a-f]{40}$/);
  assert.deepEqual(receipt.appliedVersions, [
    '20261019130000',
    '20261019140000',
    '20261019170000',
  ]);
  const manifest = JSON.parse(readFileSync(join(repo, manifestPath), 'utf8'));
  assert.deepEqual(receipt.appliedChecksums, {
    '20261019130000_demo_requests.sql': manifest['20261019130000_demo_requests.sql'],
    '20261019140000_admin_application_review.sql': manifest['20261019140000_admin_application_review.sql'],
    '20261019170000_demo_request_receipts.sql': manifest['20261019170000_demo_request_receipts.sql'],
  });
  assert.equal(JSON.stringify(receipt).includes('postgres://'), false);
});

test('an unknown boundary fails before anything is installed', async () => {
  await assert.rejects(
    attempt({ throughVersion: '20261019999999' }),
    /Unknown migration boundary/,
  );
  assert.equal(existsSync(receiptPath), false);
});

test('a checksum mismatch fails before anything is installed', async () => {
  await assert.rejects(
    attempt({
      verifyMigrations: () => {
        throw new Error('Registered migration changed.');
      },
    }),
    /Registered migration changed/,
  );
  assert.equal(existsSync(receiptPath), false);
});

test('a history gap fails before anything is installed', async () => {
  await assert.rejects(
    attempt({ appliedHistory: ['20261019130000', '20261019170000'] }),
    /not a prefix/,
  );
  assert.equal(existsSync(receiptPath), false);
});

test('a changed candidate fails before anything is installed', async () => {
  await assert.rejects(
    attempt({ moveCandidate: true }),
    /candidate HEAD moved during preparation/,
  );
  assert.equal(existsSync(receiptPath), false);
});

test('a failed verification cannot leave a success receipt behind', async () => {
  await assert.rejects(
    attempt({ failVerification: true }),
    /post-verification/,
  );
  assert.equal(existsSync(receiptPath), false);
});

test('a history row that cannot be written is reported as the ambiguous state it is', async () => {
  await assert.rejects(
    attempt({ failRecording: true }),
    /history recording uncertain/,
  );
  assert.equal(existsSync(receiptPath), false);
});

test('a receipt refuses a timestamp that is not a UTC ISO instant', () => {
  assert.throws(
    () => buildCutoverReceipt({
      environment: 'dev',
      startedAt: 'yesterday',
      completedAt: '2026-10-20T10:00:00.000Z',
      candidate: { sha: 'a'.repeat(40) },
      plan: { boundary: '20261019170000', selected: [], checksums: {} },
      manifest: '{}',
    }),
    /UTC ISO timestamp/,
  );
});

test('boundary verification queries receipts only from the receipt version onwards', async () => {
  for (const environment of ['dev', 'prod']) {
    for (const [boundary, expectReceipts] of [
      ['20261019160000', false],
      [receiptInvariantVersion, true],
    ]) {
      const queries = [];
      const verified = [];
      const connection = (strings) => {
        const text = strings[0];
        queries.push(text);
        if (text.includes('supabase_migrations.schema_migrations')) return [{ version: boundary }];
        if (text.includes('private.demo_request_receipts')) return [{ missing: 0, mismatched: 0 }];
        return [];
      };
      connection.unsafe = async (text) => { queries.push(text); return []; };
      await verifyCutoverBoundary({
        boundary,
        connection,
        environment,
        verifyCatalog: async (options) => { verified.push(options); },
      });
      assert.deepEqual(verified.map(({ boundary: seen }) => seen), [boundary]);
      const receiptQueries = queries.filter((text) => text.includes('private.demo_request_receipts'));
      assert.equal(receiptQueries.length > 0, expectReceipts,
        `${environment} ${boundary} receipt queries: ${queries.join(' | ')}`);
      assert.equal(queries.some((text) => text.includes('row_security')), environment === 'prod' && expectReceipts);
    }
  }
});
