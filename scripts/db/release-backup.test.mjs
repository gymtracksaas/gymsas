import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';

import { readReadiness } from '../delivery/release-readiness.mjs';
import { applyCutoverPrefix } from './apply-cutover-prefix.mjs';
import { backUpProduction, compareContents, githubStore, restoredExceptVault, startCopy } from './release-backup.mjs';
import { manifestVersions, readReleasedManifest } from './release-migrations.mjs';
import { registeredMigrationVersions } from './verify-state.mjs';

const binaries = process.env.GYMTRACK_BACKUP_TEST_PG_BIN;
const skip = binaries ? false : 'PostgreSQL 17 binaries are not available.';
const release = { tag: 'prod-v1.8.0', sha: 'a'.repeat(40) };
const readCandidate = () => ({ sha: release.sha, branch: 'fixture', porcelain: '' });
const postgres = () => {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  return require('postgres').default ?? require('postgres');
};

async function startProduction(t, head = manifestVersions(readReleasedManifest()).at(-1)) {
  const cluster = await startCopy(binaries);
  t.after(() => cluster.stop());
  const admin = postgres()({ host: cluster.directory, port: 5432, database: 'postgres', user: 'supabase_admin', max: 1, onnotice: () => {} });
  t.after(() => admin.end());
  await admin.unsafe(`
    CREATE ROLE postgres LOGIN CREATEROLE BYPASSRLS;
    GRANT pg_read_all_data TO postgres;
    ALTER DATABASE postgres OWNER TO postgres;
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    GRANT USAGE ON SCHEMA auth TO postgres;
    GRANT REFERENCES ON auth.users TO postgres;
  `);
  await applyCutoverPrefix({
    environment: 'prod', creatorContract: 'dev', throughVersion: head, readCandidate, openSql: cluster.openSql,
    release: { ...release, from: 'empty', projectRef: 'fixture' }, receipt: join(cluster.directory, 'receipt.json'),
  });
  await admin.unsafe(`INSERT INTO app.organizations(name, slug, status)
    VALUES ('Private gym name', 'private-gym-name', 'active'), ('Second gym', 'second-gym', 'active')`);
  return { admin, head, source: { openSql: cluster.openSql, env: { PGHOST: cluster.directory, PGPORT: '5432', PGUSER: 'postgres', PGDATABASE: 'postgres' } } };
}

function memoryStore({ corrupt = false } = {}) {
  const files = new Map();
  return {
    files,
    assertPrivate: async () => {},
    upload: async ({ name, content }) => { files.set(name, Buffer.from(content)); return { id: name }; },
    download: async ({ id }) => {
      const content = Buffer.from(files.get(id));
      if (corrupt) content[content.length - 1] ^= 1;
      return content;
    },
  };
}

test('a backup is restored, upgraded with the waiting migrations, encrypted and read back', { skip }, async (t) => {
  const { admin, head, source } = await startProduction(t);
  const key = execFileSync('age-keygen', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const recipient = /age1[0-9a-z]+/.exec(key)[0];
  const versions = registeredMigrationVersions();
  const options = { source, recipient, release, binaries, creatorContract: 'dev', readCandidate };

  await t.test('the owner key opens what was stored and nothing readable is stored', async () => {
    const store = memoryStore();
    const backup = await backUpProduction({ ...options, store });
    assert.equal(backup.verified, true);
    assert.equal(backup.head, head);
    assert.equal(backup.rehearsed, versions.length - versions.indexOf(head) - 1);
    const [[name, content]] = store.files;
    assert.match(name, /^backup-prod-v1\.8\.0-\d{8}T\d{6}Z$/);
    assert.equal(content.includes('Private gym name'), false);
    const list = execFileSync('bash', ['-c', 'age -d -i <(printf %s "$KEY") | tar -t'], { input: content, env: { ...process.env, KEY: key }, encoding: 'utf8' });
    assert.deepEqual(list.trim().split('\n'), ['database.dump', 'roles.sql', 'contents.json']);
    const [{ version }] = await admin`SELECT max(version) AS version FROM supabase_migrations.schema_migrations`;
    assert.equal(version, head, 'the rehearsal must not touch the source');
  });

  await t.test('a damaged upload is refused', async () => {
    await assert.rejects(backUpProduction({ ...options, store: memoryStore({ corrupt: true }) }), /stored backup differs/);
  });

  const readDatabaseRows = async () => {
    const { prod } = JSON.parse(readFileSync(new URL('../../docs/environments.json', import.meta.url), 'utf8'));
    const { rows } = await readReadiness({
      env: {
        PROD_MIGRATION_DATABASE_URL: `postgresql://postgres.jxjdgoleefgdqlfpjsji:fixture@${prod.poolerHost}:5432/postgres`,
        PROD_MIGRATION_CA_PEM_B64: 'fixture', PROD_RUNTIME_DATABASE_URL: 'fixture',
      },
      openSql: source.openSql, creatorContract: 'dev', fetchImpl: async () => new Response('', { status: 503 }), run: async () => ({ code: 0 }),
    });
    return rows.filter(({ name }) => /database/i.test(name));
  };

  await t.test('the readiness check reads the waiting migrations and the schema', async () => {
    const rows = await readDatabaseRows();
    assert.deepEqual(rows.map(({ passed }) => passed), [true, true]);
    assert.match(rows[0].detail, new RegExp(`at ${head}, ${versions.length - versions.indexOf(head) - 1} migrations waiting`));
  });

  await t.test('a schema that drifted from the reviewed one stops before anything is stored', async () => {
    const store = memoryStore();
    await admin.unsafe('ALTER TABLE app.organizations DISABLE ROW LEVEL SECURITY');
    await assert.rejects(backUpProduction({ ...options, store }), /does not match the recorded migration history/);
    const rows = await readDatabaseRows();
    assert.deepEqual(rows.map(({ passed }) => passed), [false, false]);
    assert.match(rows[0].detail, /does not match the recorded migration history/);
    assert.equal(store.files.size, 0);
  });
});

test('PostgreSQL itself reprints every listed rule, and a restored newest schema still passes the strict check', { skip }, async (t) => {
  const { admin, head, source } = await startProduction(t, registeredMigrationVersions().at(-1));
  const rules = JSON.parse(readFileSync(new URL('./reprinted-rules.json', import.meta.url), 'utf8'));
  const oneLine = (text) => text.replace(/\s+/g, ' ').trim();
  for (const [index, { table, kind, reviewed, reprinted }] of rules.entries()) {
    const name = `reprint_${index}`;
    if (kind === 'policy') {
      await admin.unsafe(`CREATE POLICY ${name} ON ${table} USING (${reviewed})`);
      const [{ qual }] = await admin`SELECT qual FROM pg_policies WHERE policyname = ${name}`;
      assert.equal(oneLine(qual), reprinted);
      await admin.unsafe(`DROP POLICY ${name} ON ${table}`);
    } else {
      await admin.unsafe(`ALTER TABLE ${table} ADD CONSTRAINT ${name} ${reviewed}`);
      const [{ definition }] = await admin`SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conname = ${name}`;
      assert.equal(oneLine(definition), reprinted);
      await admin.unsafe(`ALTER TABLE ${table} DROP CONSTRAINT ${name}`);
    }
  }
  const recipient = /age1[0-9a-z]+/.exec(execFileSync('age-keygen', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))[0];
  const backup = await backUpProduction({ source, recipient, release, binaries, creatorContract: 'dev', readCandidate, store: memoryStore() });
  assert.equal(backup.head, head);
  assert.equal(backup.rehearsed, 0);
});

test('a public store or a wrong key stops before production is read', async () => {
  const source = { openSql: () => assert.fail('production must not be read') };
  const recipient = `age1${'q'.repeat(58)}`;
  const store = githubStore({ repository: 'owner/ops', token: 't', fetchImpl: async () => Response.json({ private: false }) });
  await assert.rejects(backUpProduction({ source, store, recipient, release }), /must be a private repository/);
  await assert.rejects(backUpProduction({ source, store, recipient: 'AGE-SECRET-KEY-1', release }), /must be one age public key/);
});

test('the restore check accepts only errors about the hosted vault', () => {
  const vault = 'pg_restore: error: could not execute query: ERROR:  extension "supabase_vault" is not available\nCommand was: CREATE EXTENSION';
  assert.equal(restoredExceptVault({ failed: false, stderr: '' }), true);
  assert.equal(restoredExceptVault({ failed: true, stderr: vault }), true);
  assert.equal(restoredExceptVault({ failed: true, stderr: `${vault}\npg_restore: error: ERROR:  relation "app.payments" does not exist` }), false);
  assert.equal(restoredExceptVault({ failed: true, stderr: 'pg_restore: error: could not read from input file' }), false);
});

test('a missing, shorter or changed table counts as a difference', () => {
  const expected = { 'app.a': { rows: 2, digest: '5' }, 'app.b': { rows: 1, digest: '7' }, 'app.c': { rows: 0, digest: '0' } };
  assert.deepEqual(compareContents(expected, structuredClone(expected)), []);
  assert.deepEqual(compareContents(expected, { 'app.a': { rows: 1, digest: '5' }, 'app.b': { rows: 1, digest: '8' } }), ['app.a', 'app.b', 'app.c']);
});
