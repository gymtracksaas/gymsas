import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createServer } from 'node:net';

import {
  applyCutoverPrefix,
  MIGRATION_HISTORY_SELECT,
  recordAppliedVersion,
} from './apply-cutover-prefix.mjs';
import { splitMigrationStatements } from './sql-statements.mjs';

/**
 * The staged cutover against a real PostgreSQL 17 cluster.
 *
 * This test drives the production path: the real advisory lock, the real
 * executor, the real history recorder and the real boundary verifier, against
 * the history table shape the pinned Supabase CLI creates. Nothing is replaced
 * by a fake except the candidate state, which is a value the procedure reads.
 *
 * Every test owns its own cluster, so the tests do not depend on each other's
 * schema or history.
 */

const binaries = process.env.GYMTRACK_CUSTOMER_TEST_PG_BIN;
const enabled = Boolean(binaries);
const boundary = '20261019180000';
const expand = '20261019170000';
const rootUser = process.platform !== 'win32' && process.getuid?.() === 0;

/** The disposable cluster's creator is its bootstrap superuser. */
const localCreatorContract = {
  verified: true,
  name: 'postgres',
  kind: 'createrole16',
  grantor: 'postgres',
  serverMajor: 17,
  superuser: true,
};

function command(name, args) {
  const program = join(binaries, name + (process.platform === 'win32' ? '.exe' : ''));
  return execFileSync(rootUser ? 'runuser' : program, rootUser ? ['-u', 'postgres', '--', program, ...args] : args,
    { stdio: 'ignore', timeout: 60000 });
}

/**
 * A cluster with the expanded schema and the history the pinned CLI records.
 */
async function startExpandedCluster() {
  mkdirSync('.cache', { recursive: true });
  const directory = mkdtempSync(resolve('.cache/cutover-db-'));
  if (rootUser) execFileSync('chown', ['postgres:postgres', directory]);
  command('initdb', ['-D', join(directory, 'data'), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  command('pg_ctl', ['-D', join(directory, 'data'), '-l', join(directory, 'server.log'), '-o', `-h 127.0.0.1 -k ${directory} -p ${port}`, '-w', 'start']);
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres');
  const sql = postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, onnotice: () => {} });
  // The history table in the shape the pinned Supabase CLI creates.
  await sql.unsafe(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE SCHEMA IF NOT EXISTS supabase_migrations;
    CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text NOT NULL PRIMARY KEY);
    ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS statements text[];
    ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS name text;`);
  for (const filename of readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort()) {
    if (filename.slice(0, 14) > expand) break;
    const text = readFileSync(`supabase/migrations/${filename}`, 'utf8');
    await sql.unsafe(text);
    const version = filename.slice(0, 14);
    const name = filename.replace(/^\d{14}_/, '').replace(/\.sql$/, '');
    await sql`INSERT INTO supabase_migrations.schema_migrations(version, name, statements)
      VALUES (${version}, ${name}, ${splitMigrationStatements(text)}::text[])`;
  }
  // The creator holds the runtime role, the way the authorized migration
  // credential does on the target.
  await sql.unsafe('GRANT gymtrack_runtime TO postgres WITH ADMIN OPTION, INHERIT FALSE, SET FALSE;');
  await sql.unsafe('ALTER ROLE gymtrack_runtime LOGIN;');
  return {
    sql,
    port,
    async stop() {
      await sql.end();
      command('pg_ctl', ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop']);
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

/**
 * Run the staged procedure exactly as the operator command does.
 *
 * The only injections are the candidate state, which the procedure reads, and
 * the failure the test needs.
 */
async function runStaged(cluster, { throughVersion = boundary, recordVersion = recordAppliedVersion, verifyBoundary, creatorContract = localCreatorContract } = {}) {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres');
  const client = postgres({ host: '127.0.0.1', port: cluster.port, database: 'postgres', user: 'postgres', max: 4, onnotice: () => {} });
  const applied = [];
  try {
    await applyCutoverPrefix({
      environment: 'dev',
      throughVersion,
      cwd: process.cwd(),
      openSql: () => client,
      receipt: '.cache/cutover-receipt.json',
      readCandidate: () => ({ sha: 'a'.repeat(40), branch: 'cutover-fixture', porcelain: '' }),
      creatorContract,
      recordVersion: async (connection, entry) => {
        applied.push(entry.migration.version);
        return recordVersion(connection, entry);
      },
      ...(verifyBoundary ? { verifyBoundary } : {}),
    });
  } finally {
    await client.end({ timeout: 5 });
  }
  return applied;
}

const skip = enabled ? false : 'PostgreSQL 17 binaries are not available.';

test('the staged cutover installs the correcting migration and records it in the CLI history shape', { skip }, async () => {
  const cluster = await startExpandedCluster();
  try {
    const applied = await runStaged(cluster);
    assert.deepEqual(applied, [boundary]);

    const history = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    const row = history.find((entry) => entry.version === boundary);
    assert.ok(row, 'the applied version has to be in the migration history');
    assert.equal(row.name, 'admin_application_review_isolation');
    assert.equal(Array.isArray(row.statements), true, 'the CLI reads the statements as an array');
    assert.equal(
      row.statements.some((statement) => /INSERT INTO private\.demo_request_receipts/.test(statement)),
      true,
      'the recorded statements are the executed statements',
    );

    // The registered bytes ran: the public receipt policy left the applicant
    // table and the applicant PII privilege is back.
    const policies = await cluster.sql`SELECT policyname FROM pg_policies
      WHERE schemaname = 'private' AND tablename = 'demo_requests' ORDER BY policyname`;
    assert.deepEqual(policies.map((entry) => entry.policyname), [
      'demo_requests_platform_admin_select',
      'demo_requests_platform_admin_update',
      'demo_requests_public_insert',
    ]);
  } finally {
    await cluster.stop();
  }
});

test('the same boundary is re-verified without running the migration again', { skip }, async () => {
  const cluster = await startExpandedCluster();
  try {
    await runStaged(cluster);
    const before = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    const applied = await runStaged(cluster);
    assert.deepEqual(applied, [], 'a boundary that is already applied must not run any migration');
    const after = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    assert.deepEqual(after, before, 'the history must not change');
    const receipt = JSON.parse(readFileSync('.cache/cutover-receipt.json', 'utf8'));
    assert.equal(receipt.status, 'success');
    assert.equal(receipt.boundary, boundary);
  } finally {
    await cluster.stop();
  }
});

test('a failed post-verification leaves no receipt, and the retry re-verifies without duplicating the SQL', { skip }, async () => {
  const cluster = await startExpandedCluster();
  try {
    const before = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    await assert.rejects(
      runStaged(cluster, {
        verifyBoundary: async () => {
          throw new Error('the boundary verification failed');
        },
      }),
      /the boundary verification failed/,
    );
    assert.equal(
      existsSync('.cache/cutover-receipt.json'),
      false,
      'a failed verification must not leave a success receipt',
    );
    // The migration itself ran and was recorded; only the verification failed.
    const afterFailure = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    assert.equal(
      afterFailure.some((entry) => entry.version === boundary),
      true,
      'the applied version is recorded',
    );

    const applied = await runStaged(cluster);
    assert.deepEqual(applied, [], 'the retry must not run the migration again');
    const afterRetry = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    assert.deepEqual(afterRetry, afterFailure, 'the retry must not duplicate the history');
    const receipt = JSON.parse(readFileSync('.cache/cutover-receipt.json', 'utf8'));
    assert.equal(receipt.status, 'success');
  } finally {
    await cluster.stop();
  }
});

test('a history row that cannot be written leaves the schema committed and the run fail-closed', { skip }, async () => {
  const cluster = await startExpandedCluster();
  try {
    await assert.rejects(
      runStaged(cluster, {
        recordVersion: async () => {
          throw new Error('the history row could not be written');
        },
      }),
      /committed but its history row is missing/,
    );
    assert.equal(
      existsSync('.cache/cutover-receipt.json'),
      false,
      'an ambiguous run must not leave a success receipt',
    );
    // The schema of the migration is committed while its history row is missing.
    const policies = await cluster.sql`SELECT policyname FROM pg_policies
      WHERE schemaname = 'private' AND tablename = 'demo_requests' ORDER BY policyname`;
    assert.equal(
      policies.some((entry) => entry.policyname === 'demo_requests_idempotency_select'),
      false,
      'the registered migration ran',
    );
    const history = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    assert.equal(
      history.some((entry) => entry.version === boundary),
      false,
      'the history row is missing',
    );

    // A retry refuses before it writes anything: the live schema is ahead of
    // the recorded history, so the migration must never be run again.
    await assert.rejects(runStaged(cluster), /committed but its history row is missing/);
    const after = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    assert.equal(after.some((entry) => entry.version === boundary), false);
  } finally {
    await cluster.stop();
  }
});

test('an unexpected catalog drift is refused before the target changes', { skip }, async () => {
  const cluster = await startExpandedCluster();
  try {
    const before = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    await cluster.sql.unsafe('CREATE TABLE private.drift_probe(id int)');
    try {
      await assert.rejects(runStaged(cluster), /does not match the recorded migration history/);
    } finally {
      await cluster.sql.unsafe('DROP TABLE private.drift_probe');
    }
    const after = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    assert.deepEqual(after, before, 'the target must not change');
  } finally {
    await cluster.stop();
  }
});

test('an invalid creator contract is refused before the target changes', { skip }, async () => {
  const cluster = await startExpandedCluster();
  try {
    const before = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    await assert.rejects(
      runStaged(cluster, { creatorContract: { ...localCreatorContract, superuser: false } }),
      /creator/i,
    );
    const after = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    assert.deepEqual(after, before, 'the target must not change');
  } finally {
    await cluster.stop();
  }
});

test('an incompatible history is refused before the target changes', { skip }, async () => {
  const cluster = await startExpandedCluster();
  try {
    const before = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    await cluster.sql`DELETE FROM supabase_migrations.schema_migrations WHERE version = ${expand}`;
    try {
      // The live schema is the expanded one, so the missing history row is
      // named precisely instead of being replayed.
      await assert.rejects(runStaged(cluster), /20261019170000 is committed but its history row is missing/);
    } finally {
      await cluster.sql`INSERT INTO supabase_migrations.schema_migrations(version, name, statements)
        VALUES (${expand}, ${'demo_request_receipts'}, ARRAY['SELECT 1']::text[])`;
    }
    const after = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    assert.equal(after.some((entry) => entry.version === boundary), false, 'no version may be installed');
  } finally {
    await cluster.stop();
  }
});
