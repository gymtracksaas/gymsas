import { createRequire } from 'node:module';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createAcceptanceStack, startOwnedPostgres } from '../qa/acceptance-stack.mjs';
import { runTrustedProcess } from '../ci/trusted-process.mjs';
import { frozenCatalogVersions, writableCatalogVersions } from './catalog-guard.mjs';
import { inspectCatalog, pg17CreatorFixture, verifyLocalMigrations, verifySnapshot } from './verify-state.mjs';
import { execFileSync } from 'node:child_process';

// Explicit candidate versions only: frozen develop/main catalogs are never rewritten.
const candidates = new Set(['20261019140000', '20261019150000', '20261019160000', '20261019170000', '20261019180000', '20261019200000', '20261019210000', '20261019220000', '20261019230000', '20261020000000', '20261020010000', '20261020020000', '20261023020000', '20261023020001', '20261023010000', '20261023030000', '20261023040000', '20261024000000', '20261029080543']);
// Catalog versions that already exist on develop or main. They are frozen: the
// run never writes them, it only skips them.
const frozenCandidates = new Set();
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const postgres = require('postgres');
const stack = createAcceptanceStack();
let sql, inspector;

/**
 * Refuse to write a catalog whose bytes are frozen on develop or main.
 *
 * The write site enforces the same invariant as the planning step, so a bug in
 * the writable-set derivation cannot silently rewrite a released catalog.
 */
function assertWritableCatalog(version) {
  if (frozenCandidates.has(version)) throw new Error(`Refusing to write frozen catalog ${version}`);
}
try {
  verifyLocalMigrations();
  // A candidate whose catalog already exists on develop or main is frozen: its
  // bytes are the released ones and are never rewritten. Such a candidate is
  // skipped, not written, and the run continues with the candidates that are
  // still writable. The write itself refuses a frozen version as well, so the
  // invariant holds at the point of write and not only at the point of
  // planning.
  const catalogPathsByRef = {};
  for (const ref of ['origin/develop', 'origin/main']) {
    // The Git executable is the repository's pinned absolute path, not one
    // discovered through PATH, and the arguments stay an array with no shell.
    catalogPathsByRef[ref] = runTrustedProcess(
      'git',
      ['ls-tree', '-r', '--name-only', ref, 'scripts/db/catalogs'],
      { encoding: 'utf8' },
    ).trim().split('\n');
  }
  const frozen = frozenCatalogVersions(candidates, catalogPathsByRef);
  for (const version of frozen) frozenCandidates.add(version);
  const writable = writableCatalogVersions(candidates, frozen);
  for (const version of frozen) {
    const refs = Object.entries(catalogPathsByRef)
      .filter(([, paths]) => paths.includes(`scripts/db/catalogs/${version}.json`))
      .map(([ref]) => ref);
    console.log(`Skipping frozen candidate catalog ${version}: it is already registered on ${refs.join(' and ')} and is never rewritten.`);
  }
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  const pgBin = process.env.GYMTRACK_TEST_PG_BIN ?? '/usr/lib/postgresql/17/bin';
  if (!execFileSync(`${pgBin}/postgres`, ['--version'], { encoding: 'utf8' }).includes(' 17.')) throw new Error('PostgreSQL 17 required');
  startOwnedPostgres(stack, { pgBin, port });
  sql = postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, onnotice: () => {} });
  await sql.unsafe(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);`);
  await sql.unsafe(`CREATE ROLE gymtrack_migrator LOGIN NOSUPERUSER CREATEROLE NOCREATEDB NOBYPASSRLS;
    GRANT USAGE ON SCHEMA supabase_migrations TO gymtrack_migrator;
    GRANT SELECT ON supabase_migrations.schema_migrations TO gymtrack_migrator;`);
  inspector = postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'gymtrack_migrator', max: 1, onnotice: () => {} });
  const versions = [];
  for (const name of readdirSync('supabase/migrations').filter(name => name.endsWith('.sql')).sort()) {
    const version = name.slice(0, 14);
    await sql.unsafe(readFileSync(`supabase/migrations/${name}`, 'utf8'));
    await sql`INSERT INTO supabase_migrations.schema_migrations VALUES (${version})`;
    versions.push(version);
    for (const schema of ['app', 'app_private', 'private']) {
      const [row] = await sql`SELECT EXISTS(SELECT FROM pg_namespace WHERE nspname=${schema}) AS present`;
      if (row.present) await sql.unsafe(`GRANT USAGE ON SCHEMA ${schema} TO gymtrack_migrator`);
    }
    if (version === '20261001100914') await sql.unsafe('GRANT gymtrack_runtime TO gymtrack_migrator WITH ADMIN TRUE, INHERIT FALSE, SET FALSE');
    const state = await inspector.begin('read only', tx => inspectCatalog(tx, pg17CreatorFixture));
    if (writable.has(version)) {
      assertWritableCatalog(version);
      const catalog = { businessCatalog: state.businessCatalog, adminCatalog: state.adminCatalog, policies: state.policies,
        runtime: { grants: state.runtimePrivileges, privatePrivileges: state.runtimePrivatePrivileges,
          privateSchemaUsage: state.runtimePrivateSchemaUsage, privateSchemaCreate: state.runtimePrivateSchemaCreate } };
      writeFileSync(`scripts/db/catalogs/${version}.json`, JSON.stringify(catalog, null, 2) + '\n');
      console.log(`Captured cumulative catalog ${version}`);
    }
    if (version >= '20260930120000') verifySnapshot('after', state, pg17CreatorFixture, versions);
  }
} finally {
  try { await inspector?.end({ timeout: 5 }); await sql?.end({ timeout: 5 }); } finally { await stack.teardown(); }
}
