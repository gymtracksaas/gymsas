import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createServer } from 'node:net';
import { rootCertificates } from 'node:tls';

import {
  applyCutoverPrefix,
  MIGRATION_HISTORY_SELECT,
  recordAppliedVersion,
  verifyCutoverBoundary,
  verifyLivePreconditions,
} from './apply-cutover-prefix.mjs';
import { runProductionMigration } from './manual-prod.mjs';
import { manifestVersions, readReleasedManifest } from './release-migrations.mjs';
import { readReadiness } from '../delivery/release-readiness.mjs';
import { splitMigrationStatements } from './sql-statements.mjs';
import { registeredMigrationVersions } from './verify-state.mjs';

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
async function startExpandedCluster({ bootstrapUser = 'postgres', startingPrefix = expand, fresh = false, tls = false, bypassRls = false } = {}) {
  mkdirSync('.cache', { recursive: true });
  const directory = mkdtempSync(resolve('.cache/cutover-db-'));
  if (rootUser) execFileSync('chown', ['postgres:postgres', directory]);
  command('initdb', ['-D', join(directory, 'data'), '-U', bootstrapUser, '-A', 'trust', '--no-locale', '-E', 'UTF8']);
  if (tls) {
    const key = join(directory, 'data', 'server.key');
    const certificate = join(directory, 'data', 'server.crt');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-noenc', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost', '-keyout', key, '-out', certificate],
    { stdio: 'ignore' });
    if (rootUser) execFileSync('chown', ['postgres:postgres', key, certificate]);
  }
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  command('pg_ctl', ['-D', join(directory, 'data'), '-l', join(directory, 'server.log'), '-o', `-h 127.0.0.1 -k ${directory} -p ${port}${tls ? " -c ssl=on" : ""}`, '-w', 'start']);
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres').default ?? require('postgres');
  if (bootstrapUser !== 'postgres') {
    const bootstrap = postgres({ host: '127.0.0.1', port, database: 'postgres', user: bootstrapUser });
    if (fresh) {
      await bootstrap.unsafe(`
        CREATE ROLE postgres LOGIN CREATEROLE ${bypassRls ? 'BYPASSRLS' : 'NOBYPASSRLS'};
        ALTER DATABASE postgres OWNER TO postgres;
        CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
        CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
        GRANT USAGE ON SCHEMA auth TO postgres;
        GRANT REFERENCES ON auth.users TO postgres;
        CREATE SCHEMA storage AUTHORIZATION postgres;
        CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL,
          file_size_limit bigint, allowed_mime_types text[]);
        CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text NOT NULL);
        ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
        ALTER TABLE storage.buckets OWNER TO postgres;
        ALTER TABLE storage.objects OWNER TO postgres;
      `);
    } else {
      await bootstrap.unsafe('CREATE ROLE postgres LOGIN SUPERUSER CREATEROLE');
    }
    await bootstrap.end();
  }
  const sql = postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, onnotice: () => {} });
  if (!fresh) {
    await installExpandedSchema(sql, startingPrefix);
  }
  return {
    sql,
    port,
    directory,
    async stop() {
      await sql.end();
      command('pg_ctl', ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop']);
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

function openDatabase(cluster, database = 'postgres') {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres').default ?? require('postgres');
  return postgres({ host: '127.0.0.1', port: cluster.port, database, user: 'postgres', max: 1, onnotice: () => {} });
}

async function installExpandedSchema(sql, startingPrefix) {
  // The history table in the shape the pinned Supabase CLI creates.
  await sql.unsafe(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets (id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL,
      file_size_limit bigint, allowed_mime_types text[]);
    CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text NOT NULL);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE SCHEMA IF NOT EXISTS supabase_migrations;
    CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text NOT NULL PRIMARY KEY);
    ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS statements text[];
    ALTER TABLE supabase_migrations.schema_migrations ADD COLUMN IF NOT EXISTS name text;`);
  for (const filename of readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort()) {
    if (filename.slice(0, 14) > startingPrefix) break;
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
}

/**
 * Run the staged procedure exactly as the operator command does.
 *
 * The only injections are the candidate state, which the procedure reads, and
 * the failure the test needs.
 */
async function runStaged(cluster, { throughVersion = boundary, recordVersion = recordAppliedVersion, verifyBoundary, creatorContract = localCreatorContract, release, receipt = '.cache/cutover-receipt.json' } = {}) {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres').default ?? require('postgres');
  const client = postgres({ host: '127.0.0.1', port: cluster.port, database: 'postgres', user: 'postgres', max: 4, onnotice: () => {} });
  const applied = [];
  try {
    await applyCutoverPrefix({
      environment: release ? 'prod' : 'dev',
      throughVersion,
      cwd: process.cwd(),
      openSql: () => client,
      receipt,
      release,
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

test('the PROD runner requires a trusted certificate and a matching hostname', { skip }, async () => {
  const cluster = await startExpandedCluster({ fresh: true, tls: true });
  try {
    const caFile = join(cluster.directory, 'data', 'server.crt');
    const unrelatedCa = join(cluster.directory, 'unrelated-ca.pem');
    writeFileSync(unrelatedCa, rootCertificates[0]);
    const sha = 'a'.repeat(40);
    const run = (host, ca) => runProductionMigration(
      ['--release', 'prod-v1.0.0', '--sha', sha, '--from', 'empty', '--through', boundary],
      {
        env: {
          MIGRATION_DATABASE_URL: `postgresql://postgres@${host}:${cluster.port}/postgres?sslmode=require`,
          MIGRATION_CA_FILE: ca,
        },
        interactive: true,
        verifyTarget: () => 'disposable',
        creatorContract: localCreatorContract,
        readCandidate: () => ({ sha, porcelain: '' }),
        confirm: () => true,
        verifyRefs: () => {},
        execute: async ({ openSql }) => {
          const sql = openSql();
          try {
            const [session] = await sql`SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()`;
            assert.equal(session.ssl, true);
          } finally {
            await sql.end();
          }
        },
      },
    );

    await run('localhost', caFile);
    await assert.rejects(run('localhost', unrelatedCa), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' });
    await assert.rejects(run('127.0.0.1', caFile), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
  } finally {
    await cluster.stop();
  }
});

test('the PROD rehearsal applies every registered migration to a fresh ledger', { skip }, async () => {
  const cluster = await startExpandedCluster({ bootstrapUser: 'supabase_admin', fresh: true, bypassRls: true });
  const versions = registeredMigrationVersions();
  const throughVersion = versions.at(-1);
  const receipt = join(cluster.directory, 'receipt.json');
  const release = { tag: 'prod-v1.0.0', sha: 'a'.repeat(40), from: 'empty', projectRef: 'disposable' };
  const options = { throughVersion, receipt, release, creatorContract: 'dev' };
  const readLedger = async () => {
    const [result] = await cluster.sql`SELECT to_regclass('supabase_migrations.schema_migrations')::text AS ledger`;
    return result.ledger;
  };
  try {
    assert.equal(await readLedger(), null);
    await assert.rejects(runStaged(cluster, { ...options, release: { ...release, from: versions[0] } }),
      /differs from the approved starting boundary/);
    await cluster.sql.unsafe('CREATE SCHEMA private');
    await assert.rejects(runStaged(cluster, options), /pre-write verification/);
    assert.equal(await readLedger(), null);
    assert.equal(existsSync(receipt), false);
    await cluster.sql.unsafe('DROP SCHEMA private');
    assert.deepEqual(await runStaged(cluster, options), versions);
    const history = await cluster.sql.unsafe(`${MIGRATION_HISTORY_SELECT} ORDER BY version`);
    assert.deepEqual(history.map((row) => row.version), versions);
    assert.ok(history.every((row) => row.name && row.statements.length > 0));
    const [role] = await cluster.sql`SELECT rolcanlogin FROM pg_roles WHERE rolname = 'gymtrack_runtime'`;
    assert.equal(role.rolcanlogin, false);
    const applied = JSON.parse(readFileSync(receipt, 'utf8'));
    assert.equal(applied.candidate.sha, release.sha);
    assert.equal(applied.releaseTag, release.tag);
    assert.equal(applied.projectRef, release.projectRef);
    assert.equal(applied.previousHead, 'empty');
    assert.deepEqual(applied.installedVersions, versions);
    await assert.rejects(runStaged(cluster, { ...options, receipt: join(cluster.directory, 'stale.json') }),
      /differs from the approved starting boundary/);
    assert.deepEqual(await runStaged(cluster, { ...options, release: { ...release, from: throughVersion } }), []);
    assert.deepEqual(JSON.parse(readFileSync(receipt, 'utf8')).installedVersions, []);
  } finally { await cluster.stop(); }
});

test('the PROD rehearsal upgrades the version on main to this candidate', { skip }, async () => {
  const versions = registeredMigrationVersions();
  const released = manifestVersions(readReleasedManifest());
  assert.deepEqual(versions.slice(0, released.length), released);
  const cluster = await startExpandedCluster({ bootstrapUser: 'supabase_admin', fresh: true, bypassRls: true });
  const receipt = join(cluster.directory, 'receipt.json');
  const release = { tag: 'prod-v1.0.0', sha: 'a'.repeat(40), from: 'empty', projectRef: 'disposable' };
  const options = { receipt, creatorContract: 'dev' };
  try {
    assert.deepEqual(await runStaged(cluster, { ...options, throughVersion: released.at(-1), release }), released);
    const pending = await runStaged(cluster, {
      ...options, throughVersion: versions.at(-1), release: { ...release, from: released.at(-1) },
    });
    assert.deepEqual(pending, versions.slice(released.length));
    const upgraded = JSON.parse(readFileSync(receipt, 'utf8'));
    assert.equal(upgraded.previousHead, released.at(-1));
    assert.deepEqual(upgraded.installedVersions, pending);
  } finally { await cluster.stop(); }
});

test('the readiness check accepts the schema of main with its waiting migrations and refuses a drifted one', { skip }, async () => {
  const cluster = await startExpandedCluster({ bootstrapUser: 'supabase_admin', fresh: true, bypassRls: true });
  const versions = registeredMigrationVersions();
  const head = manifestVersions(readReleasedManifest()).at(-1);
  const { prod } = JSON.parse(readFileSync('docs/environments.json', 'utf8'));
  const readRows = async () => {
    const { rows } = await readReadiness({
      env: {
        PROD_MIGRATION_DATABASE_URL: `postgresql://postgres.${prod.projectRef}:fixture@${prod.poolerHost}:5432/postgres`,
        PROD_MIGRATION_CA_PEM_B64: 'fixture', PROD_RUNTIME_DATABASE_URL: 'fixture',
      },
      openSql: () => openDatabase(cluster), creatorContract: 'dev',
      fetchImpl: async () => new Response('', { status: 503 }), run: async () => ({ code: 0 }),
    });
    return rows.filter(({ name }) => /database/i.test(name));
  };
  try {
    await runStaged(cluster, {
      throughVersion: head, creatorContract: 'dev', receipt: join(cluster.directory, 'receipt.json'),
      release: { tag: 'prod-v1.0.0', sha: 'a'.repeat(40), from: 'empty', projectRef: 'disposable' },
    });
    const ready = await readRows();
    assert.deepEqual(ready.map(({ passed }) => passed), [true, true], ready[0].detail);
    assert.match(ready[0].detail, new RegExp(`at ${head}, ${versions.length - versions.indexOf(head) - 1} migrations waiting`));
    await cluster.sql.unsafe('ALTER TABLE app.organizations DISABLE ROW LEVEL SECURITY');
    const drifted = await readRows();
    assert.deepEqual(drifted.map(({ passed }) => passed), [false, false]);
    assert.match(drifted[0].detail, /does not match the recorded migration history/);
  } finally { await cluster.stop(); }
});

test('PostgreSQL itself reprints every listed rule, and a restored newest schema still passes the strict check', { skip }, async () => {
  const cluster = await startExpandedCluster({ bootstrapUser: 'supabase_admin', fresh: true, bypassRls: true });
  const versions = registeredMigrationVersions();
  const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
  try {
    await runStaged(cluster, {
      throughVersion: versions.at(-1), creatorContract: 'dev', receipt: join(cluster.directory, 'receipt.json'),
      release: { tag: 'prod-v1.0.0', sha: 'a'.repeat(40), from: 'empty', projectRef: 'disposable' },
    });
    const rules = JSON.parse(readFileSync('scripts/db/reprinted-rules.json', 'utf8'));
    for (const [index, { table, kind, reviewed, reprinted }] of rules.entries()) {
      const name = `reprint_${index}`;
      if (kind === 'policy') {
        await cluster.sql.unsafe(`CREATE POLICY ${name} ON ${table} USING (${reviewed})`);
        const [{ qual }] = await cluster.sql`SELECT qual FROM pg_policies WHERE policyname = ${name}`;
        assert.equal(oneLine(qual), reprinted);
        await cluster.sql.unsafe(`DROP POLICY ${name} ON ${table}`);
      } else {
        await cluster.sql.unsafe(`ALTER TABLE ${table} ADD CONSTRAINT ${name} ${reviewed}`);
        const [{ definition }] = await cluster.sql`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = ${name}`;
        assert.equal(oneLine(definition), reprinted);
        await cluster.sql.unsafe(`ALTER TABLE ${table} DROP CONSTRAINT ${name}`);
      }
    }
    const admin = ['-h', '127.0.0.1', '-p', String(cluster.port), '-U', 'supabase_admin'];
    const dump = join(cluster.directory, 'schema.dump');
    command('createdb', [...admin, '-O', 'postgres', 'restored']);
    command('pg_dump', [...admin, '--format=custom', `--file=${dump}`, 'postgres']);
    command('pg_restore', [...admin, '--exit-on-error', '--dbname=restored', dump]);
    const restored = openDatabase(cluster, 'restored');
    try {
      await verifyLivePreconditions({
        connection: restored, plan: { pending: [] }, appliedHistory: versions, creatorContract: 'dev', environment: 'prod',
      });
    } finally {
      await restored.end();
    }
  } finally { await cluster.stop(); }
});

test('PROD backfills existing requests and refuses filtered receipt verification', { skip }, async () => {
  const cluster = await startExpandedCluster({ bootstrapUser: 'supabase_admin', fresh: true, bypassRls: true });
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const admin = (require('postgres').default ?? require('postgres'))({ host: '127.0.0.1', port: cluster.port, database: 'postgres', user: 'supabase_admin' });
  const receipt = join(cluster.directory, 'receipt.json');
  const release = { tag: 'prod-v1.0.0', sha: 'a'.repeat(40), from: 'empty', projectRef: 'disposable' };
  const options = { receipt, creatorContract: 'dev' };
  const upgrade = { ...options, throughVersion: boundary, release: { ...release, from: expand } };
  const reverify = { ...upgrade, release: { ...release, from: boundary } };
  const keyHash = 'a'.repeat(64);
  const fingerprint = 'b'.repeat(64);

  try {
    await admin.unsafe('ALTER ROLE postgres NOBYPASSRLS');
    await assert.rejects(runStaged(cluster, { ...options, throughVersion: expand, release }),
      /lacks full visibility.*No migration SQL ran/);
    const [ledger] = await cluster.sql`SELECT to_regclass('supabase_migrations.schema_migrations') AS ledger`;
    assert.equal(ledger.ledger, null);
    assert.equal(existsSync(receipt), false);

    await admin.unsafe('ALTER ROLE postgres BYPASSRLS');
    await runStaged(cluster, { ...options, throughVersion: expand, release });
    // Model a row committed by the old writer after the first receipt backfill.
    await cluster.sql`INSERT INTO private.demo_requests
      (full_name, email, phone, gym_name, idempotency_key_hash, request_fingerprint)
      VALUES ('Fixture applicant', 'fixture@example.invalid', '+212600000000', 'Fixture gym', ${keyHash}, ${fingerprint})`;

    await admin.unsafe('ALTER ROLE postgres NOBYPASSRLS');
    await assert.rejects(runStaged(cluster, upgrade), /lacks full visibility.*No migration SQL ran/);
    assert.equal(existsSync(receipt), false);
    const history = await cluster.sql.unsafe(`${MIGRATION_HISTORY_SELECT} ORDER BY version`);
    assert.equal(history.at(-1).version, expand);
    await assert.rejects(verifyCutoverBoundary({ boundary: expand, connection: cluster.sql, environment: 'prod' }),
      /would be affected by row-level security/);
    const [settings] = await cluster.sql`SELECT current_setting('row_security') AS row_security`;
    assert.equal(settings.row_security, 'on');

    await admin.unsafe('ALTER ROLE postgres BYPASSRLS');
    assert.deepEqual(await runStaged(cluster, upgrade), [boundary]);
    const [backfilled] = await cluster.sql`SELECT request_fingerprint FROM private.demo_request_receipts
      WHERE idempotency_key_hash = ${keyHash}`;
    assert.equal(backfilled.request_fingerprint, fingerprint);
    assert.equal(existsSync(receipt), true);

    await cluster.sql`DELETE FROM private.demo_request_receipts WHERE idempotency_key_hash = ${keyHash}`;
    await assert.rejects(runStaged(cluster, reverify), (error) => {
      assert.equal(error.phase, 'post-verification');
      assert.match(error.cause.message, /no technical receipt/);
      return true;
    });
    assert.equal(existsSync(receipt), false);
  } finally {
    await admin.end();
    await cluster.stop();
  }
});

test('the earlier supported prefix applies only its missing stages', { skip }, async () => {
  const cluster = await startExpandedCluster({ startingPrefix: '20261019140000' });
  try {
    assert.deepEqual(await runStaged(cluster), ['20261019150000', '20261019160000', expand, boundary]);
    assert.deepEqual(await runStaged(cluster), []);
  } finally { await cluster.stop(); }
});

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
      /post-verification/,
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

for (const environment of ['dev', 'prod']) {
  test(`a history row that cannot be written leaves ${environment.toUpperCase()} committed and fail-closed`, { skip }, async () => {
    const cluster = await startExpandedCluster();
    const release = environment === 'prod'
      ? { tag: 'prod-v1.0.0', sha: 'a'.repeat(40), from: expand, projectRef: 'disposable' }
      : undefined;
    function assertRecovery(error) {
      assert.match(error.operatorMessage, /history recording uncertain/);
      if (release) {
        assert.match(error.operatorMessage, /Stop PROD writes/);
        assert.match(error.operatorMessage, /docs\/production\/database-release\.md/);
        assert.doesNotMatch(error.operatorMessage, /migration repair/);
      } else {
        assert.match(error.operatorMessage, new RegExp(`migration repair ${boundary} --status applied`));
      }
      return true;
    }

    try {
      await assert.rejects(
        runStaged(cluster, {
          release,
          recordVersion: async () => {
            throw new Error('the history row could not be written');
          },
        }),
        assertRecovery,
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
      await assert.rejects(runStaged(cluster, { release }), assertRecovery);
      const after = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
      assert.equal(after.some((entry) => entry.version === boundary), false);
    } finally {
      await cluster.stop();
    }
  });
}

async function assertPendingEffectsAbsent(cluster) {
  const [policy] = await cluster.sql`SELECT count(*)::int AS n FROM pg_policies
    WHERE schemaname = 'private' AND tablename = 'demo_requests'
    AND policyname = 'demo_requests_idempotency_select'`;
  assert.equal(policy.n, 1, 'pending migration effects must be absent');
  assert.equal(existsSync('.cache/cutover-receipt.json'), false);
}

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
    await assertPendingEffectsAbsent(cluster);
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
    await assertPendingEffectsAbsent(cluster);
  } finally {
    await cluster.stop();
  }
});

test('an incompatible history is refused before the target changes', { skip }, async () => {
  const cluster = await startExpandedCluster();
  try {
    await cluster.sql`DELETE FROM supabase_migrations.schema_migrations WHERE version = ${expand}`;
    const before = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    // A private catalog resembling the next migration only diagnoses recovery.
    await assert.rejects(runStaged(cluster), /history recording uncertain.*20261019170000/);
    assert.deepEqual(await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT), before);
    await assertPendingEffectsAbsent(cluster);
  } finally {
    await cluster.stop();
  }
});

for (const [label, drift] of [
  ['private grant', 'GRANT SELECT ON private.demo_requests TO anon'],
  ['runtime attribute', 'ALTER ROLE gymtrack_runtime BYPASSRLS'],
  ['runtime membership', 'GRANT anon TO gymtrack_runtime'],
  ['business FORCE RLS', 'ALTER TABLE app.organizations NO FORCE ROW LEVEL SECURITY'],
  ['business policy', 'CREATE POLICY drift_probe ON app.organizations FOR SELECT USING (true)'],
]) {
  test(`full pre-write verification rejects ${label}`, { skip }, async () => {
    const cluster = await startExpandedCluster();
    try {
      await cluster.sql.unsafe(drift);
      const before = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
      await assert.rejects(runStaged(cluster), /pre-write verification.*No migration SQL ran/);
      assert.deepEqual(await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT), before);
      await assertPendingEffectsAbsent(cluster);
    } finally { await cluster.stop(); }
  });
}

test('production default resolves the named DEV contract on the real pre-write path', { skip }, async () => {
  const cluster = await startExpandedCluster({ bootstrapUser: 'supabase_admin' });
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres').default ?? require('postgres');
  const bootstrap = postgres({ host: '127.0.0.1', port: cluster.port, database: 'postgres', user: 'supabase_admin', onnotice: () => {} });
  try {
    await bootstrap.unsafe(`REVOKE gymtrack_runtime FROM postgres;
      GRANT gymtrack_runtime TO postgres WITH ADMIN OPTION, INHERIT FALSE, SET FALSE;
      ALTER ROLE postgres NOSUPERUSER CREATEROLE;`);
    const history = (await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT)).map(row => row.version).sort();
    await verifyLivePreconditions({ connection: cluster.sql, plan: { pending: [] }, appliedHistory: history });
    await assert.rejects(verifyLivePreconditions({ connection: cluster.sql, plan: { pending: [] }, appliedHistory: history,
      creatorContract: 'unknown' }), error => /Unknown migration-creator contract/.test(error.cause?.message));
    const before = await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT);
    await assert.rejects(runStaged(cluster, { creatorContract: 'unknown' }), /pre-write verification/);
    await bootstrap.unsafe('ALTER ROLE postgres SUPERUSER');
    await assert.rejects(runStaged(cluster, { creatorContract: 'dev' }), /pre-write verification/);
    assert.deepEqual(await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT), before);
    assert.equal(existsSync('.cache/cutover-receipt.json'), false);
    await bootstrap.unsafe('ALTER ROLE postgres NOSUPERUSER');
    await runStaged(cluster, { creatorContract: 'dev' });
  } finally {
    await bootstrap.end();
    await cluster.stop();
  }
});

function operatorCommand(cluster, extra = '') {
  // main's real error renderer and actual staged executor are used. Only the
  // hosted URL/write-authorization adapter is replaced for this owned loopback
  // cluster; no lock, recorder, precheck or verifier is replaced.
  return spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { createRequire } from 'node:module';
    import { main, applyCutoverPrefix } from './scripts/db/apply-cutover-prefix.mjs';
    const driver = createRequire(new URL('./apps/api/package.json', import.meta.url))('postgres');
    const postgres = driver.default ?? driver;
    await main({ argv: ['node', 'apply', 'dev', '${boundary}'], authorize() {}, verifyTarget() {},
      execute: options => applyCutoverPrefix({ ...options,
        openSql: () => postgres({ host: '127.0.0.1', port: ${cluster.port}, database: 'postgres', user: 'postgres', onnotice() {} }),
        creatorContract: ${JSON.stringify(localCreatorContract)},
        readCandidate: () => ({ sha: 'a'.repeat(40), branch: 'fixture', porcelain: '' }),
        receipt: '.cache/cutover-receipt.json',
        ${extra}
      }) });
  `], { cwd: process.cwd(), encoding: 'utf8', timeout: 60_000 });
}

for (const mode of ['pre-write', 'migration-execution', 'history-write', 'history-readback', 'post-verification', 'unknown']) {
  test(`operator main safely renders ${mode} failure`, { skip }, async () => {
    const cluster = await startExpandedCluster();
    const secret = 'SECRET_MARKER_do_not_print';
    try {
      let extra = '';
      if (mode === 'pre-write') await cluster.sql.unsafe('GRANT SELECT ON private.demo_requests TO anon');
      if (mode === 'migration-execution') {
        await cluster.sql.unsafe(`CREATE FUNCTION public.reject_ddl() RETURNS event_trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION '${secret}'; END $$;
          CREATE EVENT TRIGGER reject_ddl ON ddl_command_start EXECUTE FUNCTION public.reject_ddl();`);
      }
      if (mode === 'history-write') {
        await cluster.sql.unsafe(`CREATE FUNCTION public.reject_history() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION '${secret}'; END $$;
          CREATE TRIGGER reject_history BEFORE INSERT ON supabase_migrations.schema_migrations
          FOR EACH ROW EXECUTE FUNCTION public.reject_history();`);
      }
      if (mode === 'history-readback') {
        // The INSERT succeeds, but the driver's history read-back fails.
        extra = `recordVersion: async (connection, entry) => {
          const { recordAppliedVersion } = await import('./scripts/db/apply-cutover-prefix.mjs');
          await recordAppliedVersion(connection, entry);
          throw new Error('${secret}');
        },`;
      }
      if (mode === 'post-verification') {
        // Corrupt a receipt during actual migration backfill; the real boundary
        // verifier must catch it after history recording.
        await cluster.sql.unsafe(`INSERT INTO private.demo_requests
          (full_name, email, phone, gym_name, idempotency_key_hash, request_fingerprint)
          VALUES ('Synthetic', 'test@example.invalid', '+212600000000', 'Synthetic', repeat('a',64), repeat('b',64));
          CREATE FUNCTION public.corrupt_receipt() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN NEW.request_fingerprint := repeat('c',64); RETURN NEW; END $$;
          CREATE TRIGGER corrupt_receipt BEFORE INSERT ON private.demo_request_receipts
          FOR EACH ROW EXECUTE FUNCTION public.corrupt_receipt();`);
      }
      if (mode === 'unknown') extra = `readCandidate: () => { throw new Error('${secret}'); },`;
      const result = operatorCommand(cluster, extra);
      assert.equal(result.status, 1, result.stderr);
      assert.equal(result.stdout.includes(secret) || result.stderr.includes(secret), false);
      if (mode.startsWith('history')) {
        assert.match(result.stderr, new RegExp(boundary));
        assert.match(result.stderr, /Do not replay migration SQL/);
        assert.match(result.stderr, /reviewed operator authorization.*migration repair/);
        assert.match(result.stderr, /history recording uncertain/);
        if (mode === 'history-readback') {
          assert.match(result.stderr, /If already recorded, do not repair/);
          const rows = await cluster.sql`SELECT version FROM supabase_migrations.schema_migrations WHERE version = ${boundary}`;
          assert.equal(rows.length, 1, 'history really is recorded');
        }
      } else if (mode === 'migration-execution') {
        assert.match(result.stderr, /migration execution uncertain/);
        assert.match(result.stderr, new RegExp(boundary));
        assert.match(result.stderr, /confirmed rolled back/);
        assert.equal((await cluster.sql.unsafe(MIGRATION_HISTORY_SELECT)).some(row => row.version === boundary), false);
      } else if (mode === 'post-verification') {
        assert.match(result.stderr, /post-verification/);
        assert.match(result.stderr, /same boundary.*re-verification/);
      } else if (mode === 'pre-write') assert.match(result.stderr, /No migration SQL ran/);
      else assert.match(result.stderr, /credential details suppressed/);
      assert.equal(existsSync('.cache/cutover-receipt.json'), false);
    } finally { await cluster.stop(); }
  });
}
