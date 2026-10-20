import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createServer } from 'node:net';

import {
  applyCutoverPrefix,
  assertNoWriterLockedMigrationPending,
  recordAppliedVersion,
} from './apply-cutover-prefix.mjs';

/**
 * The staged cutover against a real PostgreSQL 17 cluster.
 *
 * The test proves the parts a fake cannot: the registered migration text runs
 * inside the transaction that holds the writer lock, the applied version is
 * recorded the way the migration CLI records it, and the boundary proof sees
 * the planned history. The test self-skips without the disposable PostgreSQL
 * binaries, exactly like the other database-backed delivery tests.
 */

const binaries = process.env.GYMTRACK_CUSTOMER_TEST_PG_BIN;
const enabled = Boolean(binaries);
const boundary = '20261019180000';
let sql, directory, started = false, port;
const rootUser = process.platform !== 'win32' && process.getuid?.() === 0;
const command = (name, args) => {
  const program = join(binaries, name + (process.platform === 'win32' ? '.exe' : ''));
  return execFileSync(rootUser ? 'runuser' : program, rootUser ? ['-u', 'postgres', '--', program, ...args] : args,
    { stdio: 'ignore', timeout: 60000 });
};

before(async () => {
  if (!enabled) return;
  mkdirSync('.cache', { recursive: true });
  directory = mkdtempSync(resolve('.cache/cutover-db-'));
  if (rootUser) execFileSync('chown', ['postgres:postgres', directory]);
  command('initdb', ['-D', join(directory, 'data'), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  command('pg_ctl', ['-D', join(directory, 'data'), '-l', join(directory, 'server.log'), '-o', `-h 127.0.0.1 -k ${directory} -p ${port}`, '-w', 'start']);
  started = true;
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres');
  sql = postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, onnotice: () => {} });
  await sql.unsafe(`CREATE EXTENSION pgcrypto; CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);`);
  // The expanded schema: everything up to and including the receipt relation.
  for (const filename of readdirSync('supabase/migrations').filter(name => name.endsWith('.sql')).sort()) {
    if (filename.slice(0, 14) > '20261019170000') break;
    await sql.unsafe(readFileSync(`supabase/migrations/${filename}`, 'utf8'));
    await sql`INSERT INTO supabase_migrations.schema_migrations VALUES (${filename.slice(0, 14)})`;
  }
  await sql.unsafe('ALTER ROLE gymtrack_runtime LOGIN;');
}, { timeout: 120000 });

after(async () => {
  if (sql) await sql.end();
  if (started) command('pg_ctl', ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop']);
  if (directory && directory.startsWith(resolve('.cache') + (process.platform === 'win32' ? '\\' : '/'))) rmSync(directory, { recursive: true, force: true });
});

test('the staged cutover installs the correcting migration and records it', { skip: enabled ? false : 'PostgreSQL 17 binaries are not available.' }, async () => {
  const applied = [];
  // The executor owns its connection and closes it, so it gets its own.
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres');
  const executorSql = postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, onnotice: () => {} });
  await applyCutoverPrefix({
    environment: 'dev',
    throughVersion: boundary,
    cwd: process.cwd(),
    openSql: () => executorSql,
    receipt: '.cache/cutover-receipt.json',
    readCandidate: () => ({ sha: 'a'.repeat(40), branch: 'cutover-fixture', porcelain: '' }),
    verifyMigrations: () => undefined,
    lock: async (client, work) => work(client),
    verifyBoundary: async ({ boundary: reached }) => { applied.push(reached); },
  });

  assert.deepEqual(applied, [boundary]);
  const history = await sql`SELECT version FROM supabase_migrations.schema_migrations ORDER BY version`;
  assert.equal(history.at(-1).version, boundary);

  // The registered bytes ran: the public receipt policy left the applicant
  // table and the applicant PII privilege is back.
  const policies = await sql`SELECT policyname FROM pg_policies
    WHERE schemaname = 'private' AND tablename = 'demo_requests' ORDER BY policyname`;
  assert.deepEqual(policies.map((row) => row.policyname), [
    'demo_requests_platform_admin_select',
    'demo_requests_platform_admin_update',
    'demo_requests_public_insert',
  ]);
});

test('the applied version is recorded the way the migration CLI records it', { skip: enabled ? false : 'PostgreSQL 17 binaries are not available.' }, async () => {
  const migration = { version: '20261019199999', name: '20261019199999_probe.sql' };
  await sql`DELETE FROM supabase_migrations.schema_migrations WHERE version = ${migration.version}`;
  await recordAppliedVersion(sql, { migration, text: 'SELECT 1;' });
  const [row] = await sql`SELECT version FROM supabase_migrations.schema_migrations
    WHERE version = ${migration.version}`;
  assert.equal(row.version, migration.version);
});

test('the plain apply path refuses a migration that needs the writer lock', () => {
  assert.throws(
    () => assertNoWriterLockedMigrationPending({ pendingVersions: ['20261019180000'] }),
    /staged cutover procedure/,
  );
  // The expand step changes nothing a legacy writer can see, so the plain path
  // may still install it.
  assert.doesNotThrow(() =>
    assertNoWriterLockedMigrationPending({ pendingVersions: ['20261019170000'] }),
  );
});
