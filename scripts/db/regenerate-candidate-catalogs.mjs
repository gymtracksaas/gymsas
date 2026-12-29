import { sessionPlatformFixture } from './session-platform-fixture.ts';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { createAcceptanceStack, startOwnedPostgres } from '../qa/acceptance-stack.mjs';
import { runTrustedProcess } from '../ci/trusted-process.mjs';
import {
  CATALOG_DIRECTORY,
  catalogPathFor,
  candidateVersionsFromMigrations,
  catalogPathsByRef,
  frozenCatalogVersions,
  writableCatalogVersions,
  latestCandidateVersion,
} from './catalog-guard.mjs';
import { catalogMatchesRegenerated } from './catalog-determinism.mjs';
import { inspectCatalog, pg17CreatorFixture, verifyLocalMigrations, verifySnapshot } from './verify-state.mjs';
import { execFileSync } from 'node:child_process';

const verifyDeterminism = process.argv.slice(2).includes('--verify-determinism');
const frozenCandidates = new Set();
const stack = createAcceptanceStack();
let sql, inspector;

function assertWritableCatalog(version) {
  if (frozenCandidates.has(version)) throw new Error(`Refusing to write frozen catalog ${version}`);
}

function listCatalogPaths(ref) {
  return runTrustedProcess('git', ['ls-tree', '-r', '--name-only', ref, CATALOG_DIRECTORY], { encoding: 'utf8' })
    .trim().split('\n').filter(Boolean);
}

function catalogBytes(state) {
  const catalog = {
    businessCatalog: state.businessCatalog,
    adminCatalog: state.adminCatalog,
    policies: state.policies,
    runtime: {
      grants: state.runtimePrivileges,
      privatePrivileges: state.runtimePrivatePrivileges,
      privateSchemaUsage: state.runtimePrivateSchemaUsage,
      privateSchemaCreate: state.runtimePrivateSchemaCreate,
    },
    ...(state.realtimeAuthCatalog ? { realtimeAuthCatalog: state.realtimeAuthCatalog } : {}),
  };
  return Buffer.from(JSON.stringify(catalog, null, 2) + '\n');
}

try {
  verifyLocalMigrations();
  const migrationNames = readdirSync('supabase/migrations').filter(name => name.endsWith('.sql')).sort();
  const candidates = candidateVersionsFromMigrations(migrationNames);
  const protectedRefs = ['origin/develop', 'origin/main'];
  const { paths: catalogPaths, missing } = catalogPathsByRef(protectedRefs, listCatalogPaths);
  if (missing.length > 0) {
    throw new Error(`Protected branch ref(s) unavailable (${missing.join(', ')}); fetch origin/develop and origin/main before generating catalogs so published catalogs cannot be overwritten.`);
  }
  const frozen = frozenCatalogVersions(candidates, catalogPaths);
  for (const version of frozen) frozenCandidates.add(version);
  const writable = writableCatalogVersions(candidates, frozen);
  for (const version of frozen) {
    const refs = protectedRefs.filter(ref => catalogPaths[ref].includes(catalogPathFor(version)));
    console.log(`Skipping frozen candidate catalog ${version}: it is already registered on ${refs.join(' and ')} and is never rewritten.`);
  }

  if (writable.size === 0 && !verifyDeterminism) {
    console.log(`No unpublished candidate catalogs to generate: all ${candidates.length} candidate versions are frozen on a protected branch. Nothing to write.`);
  } else {
    const determinismVersions = verifyDeterminism
      ? new Set(writable.size > 0 ? writable : [latestCandidateVersion(candidates)].filter(Boolean))
      : new Set();
    const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
    const postgres = require('postgres').default ?? require('postgres');
    const server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    await new Promise(resolve => server.close(resolve));
    const pgBin = process.env.GYMTRACK_TEST_PG_BIN ?? '/usr/lib/postgresql/17/bin';
    if (!execFileSync(`${pgBin}/postgres`, ['--version'], { encoding: 'utf8' }).includes(' 17.')) throw new Error('PostgreSQL 17 required');
    startOwnedPostgres(stack, { pgBin, port });
    sql = postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, onnotice: () => {} });
    await sql.unsafe(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY); ${sessionPlatformFixture}
      CREATE SCHEMA storage;
      CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text NOT NULL);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);`);
    await sql.unsafe(`CREATE ROLE gymtrack_migrator LOGIN NOSUPERUSER CREATEROLE NOCREATEDB NOBYPASSRLS;
      GRANT USAGE ON SCHEMA supabase_migrations TO gymtrack_migrator;
      GRANT SELECT ON supabase_migrations.schema_migrations TO gymtrack_migrator;`);
    inspector = postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'gymtrack_migrator', max: 1, onnotice: () => {} });
    const versions = [];
    for (const name of migrationNames) {
      const version = name.slice(0, 14);
      await sql.unsafe(readFileSync(`supabase/migrations/${name}`, 'utf8'));
      await sql`INSERT INTO supabase_migrations.schema_migrations VALUES (${version})`;
      versions.push(version);
      for (const schema of ['app', 'app_private', 'private', 'realtime_auth']) {
        const [row] = await sql`SELECT EXISTS(SELECT FROM pg_namespace WHERE nspname=${schema}) AS present`;
        if (row.present) await sql.unsafe(`GRANT USAGE ON SCHEMA ${schema} TO gymtrack_migrator`);
      }
      if (version === '20261001100914') await sql.unsafe('GRANT gymtrack_runtime TO gymtrack_migrator WITH ADMIN TRUE, INHERIT FALSE, SET FALSE');
      const state = await inspector.begin('read only', tx => inspectCatalog(tx, pg17CreatorFixture));
      if (writable.has(version) && !verifyDeterminism) {
        assertWritableCatalog(version);
        writeFileSync(catalogPathFor(version), catalogBytes(state));
        console.log(`Captured cumulative catalog ${version}`);
      }
      if (determinismVersions.has(version)) {
        const frozenCatalog = frozenCandidates.has(version);
        if (!catalogMatchesRegenerated(readFileSync(catalogPathFor(version)), catalogBytes(state), { frozen: frozenCatalog })) {
          throw new Error(frozenCatalog
            ? `Determinism check failed for frozen catalog ${version}: regenerated content differs from the committed catalog.`
            : `Determinism check failed for catalog ${version}: regenerated bytes differ from the committed catalog.`);
        }
        console.log(frozenCatalog
          ? `Determinism verified for frozen catalog ${version}: regenerated content matches the committed catalog.`
          : `Determinism verified for catalog ${version}: regenerated bytes match the committed catalog.`);
      }
      if (version >= '20260930120000') verifySnapshot('after', state, pg17CreatorFixture, versions);
    }
  }
} finally {
  try { await inspector?.end({ timeout: 5 }); await sql?.end({ timeout: 5 }); } finally { await stack.teardown(); }
}
