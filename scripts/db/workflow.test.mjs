import test from 'node:test';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { verifyLocalMigrations, verifySnapshot, expectedCatalogAt, loadCatalog, latestRegisteredCatalog, normalizePolicies, pg17CreatorFixture, migrationCreatorContracts, businessTables, expectedPolicies, expectedBusinessCatalog } from './verify-state.mjs';
import { redactOutput } from './run-cli.mjs';
import { assertWriteContext } from './write-context.mjs';
import { verifyMigrationTarget } from './assert-target.mjs';
import { bashPath } from './bash-path.mjs';

const root = new URL('../../', import.meta.url);
const script = readFileSync(new URL('./migrate.sh', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const pipeline = readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const url = 'postgresql://postgres.hlycqcypnlycidpgkkyb:synthetic-password@aws-1-eu-west-1.pooler.supabase.com:5432/postgres';
const registry = { dev: { verified: true, projectRef: 'hlycqcypnlycidpgkkyb', apiUrl: 'https://hlycqcypnlycidpgkkyb.supabase.co' } };
const context = { CI: 'true', CI_PIPELINE_SOURCE: 'push', CI_COMMIT_BRANCH: 'develop', CI_COMMIT_REF_PROTECTED: 'true', CI_JOB_NAME: 'migrate_dev', MIGRATION_DATABASE_URL: url };
const fixtureCreator = { currentUser: 'gymtrack_migrator', sessionUser: 'gymtrack_migrator', rolname: 'gymtrack_migrator',
  rolsuper: false, rolcreaterole: true, serverMajor: 17 };
const devCreator = { currentUser: 'postgres', sessionUser: 'postgres', rolname: 'postgres',
  rolsuper: false, rolcreaterole: true, serverMajor: 17 };
const verifyFixtureSnapshot = (phase, state, contract = pg17CreatorFixture) =>
  verifySnapshot(phase, { migrationCreator: fixtureCreator, ...state }, contract);

function run(overrides = {}, failAt = '', failOccurrence = 1) {
  const dir = mkdtempSync(join(tmpdir(), 'migration-test-'));
  try {
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin/node'), `#!/bin/bash
printf "%s\\n" "$*" >> "$CALLS"
if [[ "$*" == "$FAIL_AT" ]]; then
  count=0
  while IFS= read -r line; do
    if [[ "$line" == "$FAIL_AT" ]]; then count=$((count + 1)); fi
  done < "$CALLS"
  if [[ "$count" -ge "$FAIL_OCCURRENCE" ]]; then exit 1; fi
fi
`, { mode: 0o755 });
    const posixDir = process.platform === 'win32' ? dir.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`) : dir;
    const env = { ...process.env, PATH: `${dir}/bin${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`, CALLS: `${posixDir}/calls`, FAIL_AT: failAt,
      FAIL_OCCURRENCE: String(failOccurrence), ...context, ...overrides };
    const result = spawnSync(bashPath(), ['-c', script, '--', 'apply', 'dev'], { cwd: root, env, encoding: 'utf8' });
    let calls = '';
    try { calls = readFileSync(join(dir, 'calls'), 'utf8'); } catch {}
    assert.ok(!result.stdout.includes(url) && !result.stderr.includes(url));
    return { status: result.status, calls };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('real context guard rejects unauthorized writers and shell rejects debug/missing secret', () => {
  for (const patch of [{CI_PIPELINE_SOURCE:'merge_request_event'}, {CI_COMMIT_BRANCH:'main'}, {CI_COMMIT_BRANCH:'feature'}, {CI_COMMIT_TAG:'v1'}, {CI_PIPELINE_SOURCE:'schedule'}, {CI_PIPELINE_SOURCE:'web'}, {CI_COMMIT_REF_PROTECTED:'false'}, {CI:'false'}, {CI_JOB_NAME:'other'}]) assert.throws(() => assertWriteContext('dev', {...context,...patch}));
  for(const patch of [{CI_DEBUG_TRACE:'true'},{CI_DEBUG_SERVICES:'true'},{MIGRATION_DATABASE_URL:''}]) { const result=run(patch); assert.notEqual(result.status,0); assert.equal(result.calls,''); }
});

test('unverified explicit creator contract is rejected before apply', () => {
  assert.throws(() => verifySnapshot('before', { migrationCreator: devCreator,
    history: [{ version: '20260928225500' }], tables: [{ schema: 'public', owner: 'postgres', rls: true, force_rls: false }],
    privateSchema: false, policies: [], broadGrants: [], effectiveGrants: [], runtimeRoles: [] },
  { verified: false }), /Migration creator contract unverified/);
  const result = run({}, 'scripts/db/apply-migrations.mjs dev');
  assert.notEqual(result.status, 0);
  assert.deepEqual(result.calls.trim().split('\n'), [
    'scripts/db/write-context.mjs dev', 'scripts/ci/assert-current-head.mjs', 'scripts/db/assert-target.mjs dev',
    'scripts/db/apply-migrations.mjs dev',
  ]);
  assert.ok(!result.calls.includes('--yes'));
  for (const command of ['scripts/db/assert-target.mjs dev', 'scripts/db/apply-migrations.mjs dev', 'scripts/ci/assert-current-head.mjs']) {
    const failed = run({}, command); assert.notEqual(failed.status, 0); assert.ok(!failed.calls.includes('--yes'));
  }
});

test('protected shell delegates application to the database-lock runner after authorization', () => {
  const result = run();
  assert.equal(result.status, 0);
  assert.deepEqual(result.calls.trim().split('\n'), [
    'scripts/db/write-context.mjs dev', 'scripts/ci/assert-current-head.mjs', 'scripts/db/assert-target.mjs dev',
    'scripts/db/apply-migrations.mjs dev',
  ]);
});

test('a stale initial develop head blocks entry into the application runner', () => {
  const result = run({}, 'scripts/ci/assert-current-head.mjs');
  assert.notEqual(result.status, 0);
  assert.ok(!result.calls.includes('apply-migrations'));
  assert.ok(!result.calls.includes('--yes'));
  assert.equal(result.calls.trim().split('\n').at(-1), 'scripts/ci/assert-current-head.mjs');
});

test('CI exposes no DEV migration job and keeps local guards intact', () => {
  assert.doesNotMatch(pipeline, /migrate_dev:|deliver_dev:|deliver_prod:|prepare_prod:/);
  const release = readFileSync(new URL('../delivery/release.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(pipeline + release, /migrate\.sh apply|db:apply:dev/);
  assert.match(release, /manual-prod\.mjs', \['--ci-apply'/);
  const cli = readFileSync(new URL('./run-cli.mjs', import.meta.url), 'utf8');
  assert.match(cli, /assertWriteContext\(target\)/);
  assert.doesNotMatch(cli, /CI_COMMIT_BRANCH === 'main'/);
  assert.doesNotMatch(script, /assert-current-main|--include-all|db reset|migration repair|set -x/);
});

test('target rejects changed DEV registry, wrong/PROD pooler identity, non-DEV marker, and missing secret', () => {
  for (const options of [
    { registry: { dev: { ...registry.dev, projectRef: 'jxidgoleefgdalfpjsji' } } },
    { migrationDatabaseUrl: url.replace('hlycqcypnlycidpgkkyb', 'wrongref') },
    { migrationDatabaseUrl: url.replace('hlycqcypnlycidpgkkyb', 'jxidgoleefgdalfpjsji') },
    { migrationDatabaseUrl: url.replace('aws-1-eu-west-1.pooler.supabase.com', 'db.hlycqcypnlycidpgkkyb.supabase.co') },
    { targetEnv: 'prod' },
    { migrationDatabaseUrl: `${url}?host=unexpected` }, { migrationDatabaseUrl: `${url}?sslmode=disable` },
    { migrationDatabaseUrl: `${url}?sslmode=verify-full` },
  ]) assert.throws(() => verifyMigrationTarget('dev', { registry, targetEnv: 'dev', migrationDatabaseUrl: url, ...options }));

  // DEV migration transport contract: encryption mandatory via
  // sslmode=require (wrapper injects it when absent); verify-full and
  // disable are both rejected by the exact-match rule.
  assert.equal(verifyMigrationTarget('dev', { registry, targetEnv: 'dev', migrationDatabaseUrl: url }), 'hlycqcypnlycidpgkkyb');
  assert.equal(verifyMigrationTarget('dev', { registry, targetEnv: 'dev', migrationDatabaseUrl: `${url}?sslmode=require` }), 'hlycqcypnlycidpgkkyb');

  const previousMigration = process.env.MIGRATION_DATABASE_URL;
  try {
    delete process.env.MIGRATION_DATABASE_URL;
    assert.throws(() => verifyMigrationTarget('dev', { registry, targetEnv: 'dev', migrationDatabaseUrl: undefined }));
  } finally {
    if (previousMigration === undefined) delete process.env.MIGRATION_DATABASE_URL;
    else process.env.MIGRATION_DATABASE_URL = previousMigration;
  }

  const previous = process.env.DATABASE_URL;
  try { process.env.DATABASE_URL = url; assert.throws(() => verifyMigrationTarget('dev', { registry, migrationDatabaseUrl: url }), /Distinct/); }
  finally { if (previous === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previous; }
});

test('CLI output redacts connection strings and encoded/decoded passwords', () => {
  const encoded = url.replace('synthetic-password', 'synthetic%21pass');
  const output = redactOutput(`${encoded} synthetic%21pass synthetic!pass postgresql://other:secret@host/db`, encoded);
  assert.ok(!output.includes('synthetic')); assert.ok(!output.includes('other:secret'));
});

const reconciliationCatalog = loadCatalog('20261002114404');
const canonicalCatalog = latestRegisteredCatalog();
const canonicalTables = [...new Set(canonicalCatalog.businessCatalog.columns.map(column => column.name))].sort();
const registeredHistory = Object.keys(JSON.parse(readFileSync(new URL('../../supabase/migrations/manifest.json', import.meta.url)))).map(name => ({ version: name.slice(0,14) }));
const before = { history: [{ version: '20260928225500' }], tables: [{ schema: 'public', owner: 'postgres', rls: true, force_rls: false }], privateSchema: false, adminSchema: false, adminCatalog: { tables: [], columns: [], constraints: [], indexes: [], policies: [] }, policies: [], broadGrants: [], effectiveGrants: [], runtimeRoles: [], migrationCreator: fixtureCreator };
// Intermediate security-only state: organizations still live in app_private.
// The app_private schema itself persists after Wave 1 (the migration moves
// the table out but never drops the schema), so privateSchema stays true
// in the final fixture too — only the table row decides canonical location.
const securityOnly = { ...before, history: [...before.history, { version: '20260929120000' }], tables: [{ ...before.tables[0], schema: 'app_private', force_rls: true }], privateSchema: true, effectiveGrants: ['anon', 'authenticated', 'service_role'].map(rolname => ({ rolname, allowed: false })) };
const foundation = { ...before, history: [...before.history, { version: '20260929120000' }, { version: '20260930120000' }], tables: [{ ...before.tables[0], schema: 'app', force_rls: true }], privateSchema: true, effectiveGrants: ['anon', 'authenticated', 'service_role'].map(rolname => ({ rolname, allowed: false })), businessTables: businessTables.map(name => ({ name, schema: 'app', owner: 'postgres', rls: name === 'organizations', force_rls: name === 'organizations' })), invalidConstraints: [], invalidIndexes: [], businessCatalog: expectedBusinessCatalog };
const after = { ...foundation, history: registeredHistory,
  policies: canonicalCatalog.policies, businessCatalog: canonicalCatalog.businessCatalog,
  adminSchema: true, adminCatalog: canonicalCatalog.adminCatalog,
  realtimeAuthSchema: true, realtimeAuthCatalog: canonicalCatalog.realtimeAuthCatalog,
  businessTables: canonicalTables.map(name => ({ name, schema: 'app', owner: 'postgres', rls: true, force_rls: true })),
  runtimeRoles: [{ rolname: 'gymtrack_runtime', rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolinherit: false }],
  archiveRole: {
    rolname: 'gymtrack_archive', rolsuper: false, rolbypassrls: false, rolcreatedb: false,
    rolcreaterole: false, rolreplication: false, rolinherit: false, private_usage: true,
    private_create: false, app_usage: false, lease_select: true, lease_insert: true,
    lease_update: true, lease_delete: false, work_select: false, digests_select: false,
    customers_select: false, platform_notifications_select: false, memberships: false,
  },
  migrationCreator: fixtureCreator,
  roleMemberships: [{ role: 'gymtrack_runtime', member: 'gymtrack_migrator', grantor: 'postgres',
    admin_option: true, inherit_option: false, set_option: false }], runtimeSchemaUsage: true, runtimeSchemaCreate: false, runtimePrivateUsage: false, runtimePrivateCreate: false,
  runtimePrivileges: canonicalCatalog.runtime.grants, runtimePrivatePrivileges: canonicalCatalog.runtime.privatePrivileges,
  runtimePrivateSchemaUsage: canonicalCatalog.runtime.privateSchemaUsage,
  runtimePrivateSchemaCreate: canonicalCatalog.runtime.privateSchemaCreate,
  adminSchemaBroadGrants: [], adminTableBroadGrants: [], adminFunctionBroadGrants: [], adminUnexpectedObjects: [],
  extraRuntimeGrants: [], privateGrants: [], dataApiExposure: [], broadBusinessGrants: [], dangerousBusinessGrants: [],
  businessEffectiveGrants: ['anon', 'authenticated', 'service_role'].flatMap(rolname => canonicalTables.map(name => ({ rolname, name, allowed: false }))),
};

test('organization location follows the three-state migration history', () => {
  const state1 = verifyFixtureSnapshot('before', before);
  assert.equal(state1.location, 'public.organizations');
  assert.equal(state1.securityApplied, false);
  assert.equal(state1.authFoundationApplied, false);
  const state2 = verifyFixtureSnapshot('before', securityOnly);
  assert.equal(state2.location, 'app_private.organizations');
  assert.equal(state2.securityApplied, true);
  assert.equal(state2.authFoundationApplied, false);
  assert.equal(verifyFixtureSnapshot('before', foundation).runtimeApplied, false);
  assert.throws(() => verifyFixtureSnapshot('after', foundation));
  const state3 = verifyFixtureSnapshot('after', after);
  assert.equal(state3.location, 'app.organizations');
  assert.equal(state3.securityApplied, true);
  assert.equal(state3.authFoundationApplied, true);
  assert.equal(state3.owner, 'postgres');
  assert.equal(state3.rls, true);
  assert.equal(state3.forceRls, true);
  // Invalid combinations fail closed: wrong phase, history/location
  // mismatch, duplicate tables, or a missing table.
  assert.throws(() => verifyFixtureSnapshot('after', securityOnly));
  assert.throws(() => verifyFixtureSnapshot('after', before));
  assert.throws(() => verifyFixtureSnapshot('before', { ...securityOnly, tables: [{ ...securityOnly.tables[0], schema: 'app' }] }));
  assert.throws(() => verifyFixtureSnapshot('after', { ...after, tables: [...after.tables, after.tables[0]] }));
  assert.throws(() => verifyFixtureSnapshot('after', { ...after, tables: [] }));
  assert.throws(() => verifyFixtureSnapshot('before', { ...before, history: [...before.history, { version: '20260930120000' }] }));
});

test('the prior eight-migration catalog remains valid before the customer migration', () => {
  const prior = loadCatalog('20261002182000');
  const state = { ...after, history: after.history.slice(0, 8),
    policies: prior.policies, businessCatalog: prior.businessCatalog,
    adminCatalog: prior.adminCatalog,
    realtimeAuthSchema: false, realtimeAuthCatalog: undefined,
    businessTables: after.businessTables.filter(row => businessTables.includes(row.name)),
    businessEffectiveGrants: after.businessEffectiveGrants.filter(row => businessTables.includes(row.name)),
    runtimePrivileges: prior.runtime.grants,
    runtimePrivatePrivileges: prior.runtime.privatePrivileges,
  };
  assert.equal(verifyFixtureSnapshot('before', state).runtimeApplied, true);
  assert.throws(() => verifyFixtureSnapshot('after', state));
  assert.throws(() => verifyFixtureSnapshot('before', { ...state, businessTables: after.businessTables }));
});

test('runtime membership directions and PostgreSQL 17 creator grant are explicit contracts', () => {
  const creatorGrant = {
    role: 'gymtrack_runtime', member: 'gymtrack_migrator', grantor: 'postgres',
    admin_option: true, inherit_option: false, set_option: false,
  };
  const pg17Creator = fixtureCreator;
  assert.equal(verifyFixtureSnapshot('after', { ...after, migrationCreator: pg17Creator,
    roleMemberships: [creatorGrant] }).runtimeApplied, true);
  for (const membership of [
    { ...creatorGrant, member: 'authenticated', grantor: 'postgres' },
    { ...creatorGrant, grantor: 'authenticated' },
    { ...creatorGrant, admin_option: false },
    { ...creatorGrant, inherit_option: true },
    { ...creatorGrant, set_option: true },
  ]) assert.throws(() => verifyFixtureSnapshot('after', { ...after, migrationCreator: pg17Creator,
    roleMemberships: [membership] }));
  assert.throws(() => verifyFixtureSnapshot('after', { ...after,
    roleMemberships: [{ role: 'service_role', member: 'gymtrack_runtime', grantor: 'postgres',
      admin_option: false, inherit_option: false, set_option: false }] }));
  assert.throws(() => verifySnapshot('after', { ...after, migrationCreator: pg17Creator,
    roleMemberships: [creatorGrant] }));
  assert.throws(() => verifyFixtureSnapshot('after', { ...after, migrationCreator: { ...pg17Creator, serverMajor: 15 },
    roleMemberships: [creatorGrant] }));
});

test('the Owner lifecycle trigger function and binding are pinned in the catalog', () => {
  const fn = after.adminCatalog.functions.find(f => f.name === 'require_provisioning_owner_organization');
  const trigger = after.adminCatalog.triggers.find(t => t.name === 'require_provisioning_owner_organization');
  assert.equal(fn.name, 'require_provisioning_owner_organization');
  assert.equal(fn.security_definer, false);
  assert.deepEqual(fn.configuration, ['search_path=pg_catalog']);
  assert.equal(fn.runtime_owned, false);
  assert.equal(fn.runtime_execute, false);
  assert.equal(trigger.enabled, 'O');

  const drifted = [
    { adminCatalog: { ...after.adminCatalog, functions: after.adminCatalog.functions.map(f => f.name === fn.name ? { ...f, source: `${f.source}\n-- altered` } : f) } },
    { adminCatalog: { ...after.adminCatalog, functions: after.adminCatalog.functions.map(f => f.name === fn.name ? { ...f, security_definer: true } : f) } },
    { adminCatalog: { ...after.adminCatalog, functions: after.adminCatalog.functions.map(f => f.name === fn.name ? { ...f, runtime_execute: true } : f) } },
    { adminCatalog: { ...after.adminCatalog, triggers: after.adminCatalog.triggers.map(t => t.name === trigger.name ? { ...t, enabled: 'D' } : t) } },
    { adminCatalog: { ...after.adminCatalog, triggers: after.adminCatalog.triggers.filter(t => t.name !== trigger.name) } },
    { adminFunctionBroadGrants: [{ proname: fn.name }] },
  ];
  for (const patch of drifted) assert.throws(() => verifyFixtureSnapshot('after', { ...after, ...patch }));
});

test('the first-site command definition, signature and privileges are pinned at its boundary', () => {
  const fn = after.adminCatalog.functions.find(row => row.name === 'owner_first_site');
  assert.equal(fn.arguments, 'p_generation integer, p_issued_at bigint, p_name text, p_timezone text');
  assert.equal(fn.returns, 'jsonb');
  assert.equal(fn.language, 'plpgsql');
  assert.equal(fn.security_definer, true);
  assert.equal(fn.runtime_execute, true);
  assert.equal(fn.runtime_owned, false);
  assert.deepEqual(fn.configuration, ['search_path=pg_catalog']);
  assert.equal(loadCatalog('20261020000000').adminCatalog.functions.some(row => row.name === fn.name), false);
  for (const patch of [
    { source: `${fn.source}\n-- altered` }, { arguments: 'p_name text' },
    { returns: 'text' }, { language: 'sql' }, { security_definer: false },
    { runtime_execute: false }, { runtime_owned: true }, { configuration: [] },
  ]) {
    const functions = after.adminCatalog.functions.map(row => row.name === fn.name ? { ...row, ...patch } : row);
    assert.throws(() => verifyFixtureSnapshot('after', {
      ...after, adminCatalog: { ...after.adminCatalog, functions },
    }));
  }
  for (const patch of [
    { adminFunctionBroadGrants: [{ proname: fn.name }] },
    { adminUnexpectedObjects: [{ relname: fn.name, relkind: 'f' }] },
  ]) assert.throws(() => verifyFixtureSnapshot('after', { ...after, ...patch }));
});

test('operator-approved DEV creator contract validates exact identity, version, and future grant', () => {
  assert.deepEqual(migrationCreatorContracts.dev, { verified: true, name: 'postgres', kind: 'createrole16',
    grantor: 'supabase_admin', serverMajor: 17 });
  const contractBefore = { ...before, migrationCreator: devCreator };
  assert.equal(verifySnapshot('before', contractBefore).runtimeApplied, false);
  const contractGrant = { role: 'gymtrack_runtime', member: 'postgres', grantor: 'supabase_admin',
    admin_option: true, inherit_option: false, set_option: false };
  assert.equal(verifySnapshot('after', { ...after, migrationCreator: devCreator,
    roleMemberships: [contractGrant] }).runtimeApplied, true);
  for (const patch of [
    { currentUser: 'other' }, { sessionUser: 'other' }, { rolsuper: true },
    { rolcreaterole: false }, { serverMajor: 16 },
  ]) assert.throws(() => verifySnapshot('before', { ...contractBefore,
    migrationCreator: { ...devCreator, ...patch } }));
  for (const patch of [{ grantor: 'postgres' }, { admin_option: false },
    { inherit_option: true }, { set_option: true }]) {
    assert.throws(() => verifySnapshot('after', { ...after, migrationCreator: devCreator,
      roleMemberships: [{ ...contractGrant, ...patch }] }));
  }
  assert.throws(() => verifySnapshot('after', { ...after, migrationCreator: devCreator,
    roleMemberships: [{ ...contractGrant, member: 'authenticated' }] }));
  assert.throws(() => verifySnapshot('after', { ...after, migrationCreator: devCreator,
    roleMemberships: [{ role: 'service_role', member: 'gymtrack_runtime', grantor: 'supabase_admin',
      admin_option: false, inherit_option: false, set_option: false }] }));
});

test('creator prerequisites apply at every historical prefix and fail closed on identity or privilege drift', () => {
  assert.throws(() => verifySnapshot('before', before), /Unexpected migration current_user/);
  for (const state of [before, securityOnly, foundation]) {
    assert.equal(verifyFixtureSnapshot('before', state).runtimeApplied, false);
    for (const patch of [
      { currentUser: 'wrong' }, { sessionUser: 'wrong' }, { rolsuper: true },
      { rolcreaterole: false }, { serverMajor: 15 },
    ]) assert.throws(() => verifyFixtureSnapshot('before', { ...state,
      migrationCreator: { ...fixtureCreator, ...patch } }));
  }
  assert.throws(() => verifyFixtureSnapshot('before', before,
    { ...pg17CreatorFixture, grantor: undefined }));
});

test('reviewed migration bytes/order and live before/after proofs fail closed on drift', () => {
  verifyLocalMigrations();
  assert.equal(verifyFixtureSnapshot('before', before).securityApplied, false);
  assert.equal(verifyFixtureSnapshot('after', after).securityApplied, true);
  assert.equal(verifyFixtureSnapshot('before', after).securityApplied, true);
  for (const state of [before, { ...after, broadGrants: [{}] }, { ...after, effectiveGrants: [{ allowed: true }] },
    { ...after, policies: [{}] }, { ...after, history: [...after.history, { version: 'unexpected' }] },
    { ...after, tables: [{ ...after.tables[0], force_rls: false }] }]) assert.throws(() => verifyFixtureSnapshot('after', state));
});


test('runtime catalog rejects role, grants, policy, RLS, Data API and integrity drift', () => {
  for (const patch of [
    { runtimeRoles: [{ ...after.runtimeRoles[0], rolsuper: true }] },
    { runtimeRoles: [{ ...after.runtimeRoles[0], rolbypassrls: true }] },
    { roleMemberships: [{}] }, { runtimeSchemaCreate: true }, { runtimePrivateUsage: true },
    { runtimePrivileges: after.runtimePrivileges.map(row => ({ ...row, delete: true })) },
    { runtimePrivatePrivileges: after.runtimePrivatePrivileges.map(row => ({ ...row, delete: true })) },
    { runtimePrivateSchemaUsage: false }, { adminSchema: false },
    { adminCatalog: { ...after.adminCatalog, tables: [] } },
    { realtimeAuthSchema: false },
    { realtimeAuthCatalog: { ...after.realtimeAuthCatalog, tables: after.realtimeAuthCatalog.tables.map(t => ({ ...t, force_rls: false })) } },
    { realtimeAuthCatalog: { ...after.realtimeAuthCatalog, policies: [] } },
    { realtimeAuthCatalog: { ...after.realtimeAuthCatalog, publicGrants: [{ kind: 'table', name: 'announcement_channels', privilege_type: 'SELECT' }] } },
    { realtimeAuthCatalog: { ...after.realtimeAuthCatalog, deniedTableAccess: after.realtimeAuthCatalog.deniedTableAccess.map(row => row.role === 'anon' ? { ...row, allowed: true } : row) } },
    { extraRuntimeGrants: [{}] }, { privateGrants: [{}] }, { dataApiExposure: [{}] },
    { dangerousBusinessGrants: [{}] },
    { broadBusinessGrants: [{}] }, { businessEffectiveGrants: [] },
    { policies: after.policies.map(row => ({ ...row, qual: 'true' })) },
    { policies: after.policies.map(row => ({ ...row, roles: ['public'] })) },
    { policies: after.policies.map(row => ({ ...row, cmd: 'ALL' })) },
    { businessTables: after.businessTables.map(row => ({ ...row, rls: false })) },
    { invalidConstraints: [{}] }, { invalidIndexes: [{}] },
    { businessCatalog: { ...canonicalCatalog.businessCatalog, constraints: [] } },
    { businessCatalog: { ...canonicalCatalog.businessCatalog, indexes: [] } },
    { businessCatalog: { ...canonicalCatalog.businessCatalog, columns: [] } },
  ]) assert.throws(() => verifyFixtureSnapshot('after', { ...after, ...patch }));
});


test('a reviewed rule is accepted as PostgreSQL reprints it after an upgrade, and no other text is', () => {
  const rules = JSON.parse(readFileSync(new URL('./reprinted-rules.json', import.meta.url), 'utf8'));
  const reprint = value => rules.find(({ reviewed }) => reviewed === value)?.reprinted ?? value;
  const upgraded = change => ({
    ...after,
    businessCatalog: { ...canonicalCatalog.businessCatalog,
      constraints: canonicalCatalog.businessCatalog.constraints.map(row => ({ ...row, definition: change(row.definition) })) },
    adminCatalog: { ...after.adminCatalog,
      constraints: after.adminCatalog.constraints.map(row => ({ ...row, definition: change(row.definition) })) },
  });
  const definitions = snapshot => [...snapshot.businessCatalog.constraints, ...snapshot.adminCatalog.constraints].map(row => row.definition);
  const changed = definitions(upgraded(reprint)).filter((value, index) => value !== definitions(after)[index]);
  assert.equal(changed.length, 4);
  verifyFixtureSnapshot('after', upgraded(reprint));
  for (const definition of changed) {
    const weaker = value => reprint(value) === definition ? definition.replace(/'active'|120|150|255/, "'x'") : reprint(value);
    assert.throws(() => verifyFixtureSnapshot('after', upgraded(weaker)), { code: 'ERR_ASSERTION' });
  }
});

test('NULL policy qualifiers normalize without crashing yet stay rejected as drift', () => {
  // INSERT policies carry qual = NULL (their predicate lives in with_check),
  // which previously crashed policy.qual.replace(...). Normalization must keep
  // the NULL value and still compare unequal to any reviewed SELECT catalog.
  const insertPolicies = [
    { tablename: 'organizations', policyname: 'admin_organizations_insert', permissive: 'PERMISSIVE',
      roles: ['gymtrack_runtime'], cmd: 'INSERT', qual: null, with_check: 'true' },
    { tablename: 'sites', policyname: 'admin_sites_insert', permissive: 'PERMISSIVE',
      roles: ['gymtrack_runtime'], cmd: 'INSERT', qual: null, with_check: 'true' },
  ];
  assert.deepEqual(normalizePolicies(insertPolicies), insertPolicies);
  assert.deepEqual(normalizePolicies([{ qual: '  a   b  ' }]), [{ qual: 'a b', with_check: undefined }]);
  assert.throws(() => verifyFixtureSnapshot('after',
    { ...after, policies: [...after.policies, ...insertPolicies] }),
  error => error.code === 'ERR_ASSERTION' && !(error instanceof TypeError));
  assert.throws(() => verifyFixtureSnapshot('after', { ...after, policies: insertPolicies }),
    error => error.code === 'ERR_ASSERTION' && !(error instanceof TypeError));
  assert.throws(() => verifyFixtureSnapshot('after',
    { ...after, policies: after.policies.map(row => ({ ...row, qual: null })) }),
  error => error.code === 'ERR_ASSERTION' && !(error instanceof TypeError));
  assert.throws(() => verifyFixtureSnapshot('after',
    { ...after, policies: after.policies.filter(row => row.policyname !== 'context_sites_select') }),
  error => error.code === 'ERR_ASSERTION' && !(error instanceof TypeError));
});

test('the one-migration transitional Admin Lite state is accepted only before reconciliation', () => {
  // The transitional footprint is the canonical Admin Lite catalog minus the
  // six admin_* app policies that were removed during diagnosis. It is the
  // only accepted drift, and only while the reconciliation migration is next.
  const transitional = {
    ...after,
    history: after.history.slice(0, 4),
    realtimeAuthSchema: false, realtimeAuthCatalog: undefined,
    businessTables: after.businessTables.filter(row => businessTables.includes(row.name)),
    businessEffectiveGrants: after.businessEffectiveGrants.filter(row => businessTables.includes(row.name)),
    policies: reconciliationCatalog.policies.filter(policy => policy.policyname.startsWith('context_')),
    businessCatalog: reconciliationCatalog.businessCatalog,
    adminCatalog: reconciliationCatalog.adminCatalog,
    runtimePrivileges: reconciliationCatalog.runtime.grants,
    runtimePrivatePrivileges: reconciliationCatalog.runtime.privatePrivileges,
    runtimePrivateSchemaUsage: reconciliationCatalog.runtime.privateSchemaUsage,
    runtimePrivateSchemaCreate: reconciliationCatalog.runtime.privateSchemaCreate,
  };
  const state = verifyFixtureSnapshot('before', transitional);
  assert.equal(state.runtimeApplied, true);
  assert.equal(state.transitional, true);
  // Once the reconciliation version is recorded, the transitional footprint
  // must fail: post-apply requires the full canonical catalog.
  assert.throws(() => verifyFixtureSnapshot('after', transitional));
  assert.throws(() => verifyFixtureSnapshot('after',
    { ...transitional, history: [...transitional.history, { version: '20261002114404' }] }));
  // Any drift beyond the six removed policies fails closed pre-apply too.
  for (const patch of [
    { policies: transitional.policies.slice(1) },
    { policies: [...transitional.policies, { tablename: 'organizations', policyname: 'unexpected',
      permissive: 'PERMISSIVE', roles: ['gymtrack_runtime'], cmd: 'SELECT', qual: 'true', with_check: null }] },
    { adminCatalog: { ...transitional.adminCatalog, tables: transitional.adminCatalog.tables.slice(1) } },
    { adminCatalog: { ...transitional.adminCatalog, policies: transitional.adminCatalog.policies.slice(1) } },
    { runtimePrivileges: transitional.runtimePrivileges.map(row => ({ ...row, delete: true })) },
    { runtimePrivatePrivileges: transitional.runtimePrivatePrivileges.map(row => ({ ...row, delete: true })) },
    { runtimePrivateSchemaUsage: false },
    { adminSchema: false },
    { adminSchemaBroadGrants: [{}] },
    { adminTableBroadGrants: [{}] },
    { adminFunctionBroadGrants: [{}] },
    { adminUnexpectedObjects: [{}] },
    { businessCatalog: { ...transitional.businessCatalog, columns: transitional.businessCatalog.columns.slice(1) } },
  ]) assert.throws(() => verifyFixtureSnapshot('before', { ...transitional, ...patch }));
  // The exact-history rule rejects any unreviewed version, including the old
  // unmerged !41 and pre-merge !43 versions.
  for (const version of ['20261001134401', '20261002111219', '20261002120000']) {
    assert.throws(() => verifyFixtureSnapshot('before',
      { ...after, history: [...after.history.slice(0, -1), { version }] }));
  }
});

test('catalog expectations follow the live history prefix for an added column', () => {
  const oldVersion='20261001100914', newVersion='20261002120000';
  const changed=structuredClone(expectedBusinessCatalog);
  changed.columns.push({name:'organizations',position:99,column:'fixture_note',type:'text',required:false,default:null});
  const snapshots={[oldVersion]:{businessCatalog:expectedBusinessCatalog,policies:expectedPolicies},[newVersion]:{businessCatalog:changed,policies:expectedPolicies}};
  const load=version=>snapshots[version];
  assert.deepEqual(expectedCatalogAt([oldVersion],load).businessCatalog,expectedBusinessCatalog);
  assert.deepEqual(expectedCatalogAt([oldVersion,newVersion],load).businessCatalog,changed);
  assert.notDeepEqual(expectedCatalogAt([oldVersion],load).businessCatalog,changed);
});

test('a gap left by a dropped column passes while missing, extra or reordered columns fail', () => {
  const changedTable=columns=>columns.find(row=>row.position===3).name;
  const live=(key,change)=>{
    const catalog=structuredClone(after[key]);
    const table=changedTable(catalog.columns);
    return {...after,[key]:{...catalog,columns:change(catalog.columns,catalog.columns.filter(row=>row.name===table))}};
  };
  for(const key of ['businessCatalog','adminCatalog']) {
    assert.ok(after[key].columns.filter(row=>row.name===changedTable(after[key].columns)).length>2);
    const last=table=>table.at(-1);
    assert.equal(verifyFixtureSnapshot('after',live(key,(columns,table)=>
      columns.map(row=>row===last(table)?{...row,position:row.position+1}:row))).runtimeApplied,true);
    for(const change of [
      (columns,table)=>columns.filter(row=>row!==last(table)),
      (columns,table)=>columns.toSpliced(table.length,0,{...last(table),position:last(table).position+1,column:'fixture_note'}),
      (columns,table)=>columns.map(row=>row===last(table)?{...row,position:table[0].position}:row===table[0]?{...row,position:last(table).position}:row),
      (columns,table)=>columns.map(row=>row===last(table)?{...row,position:table[0].position}:row),
      (columns,table)=>columns.toSpliced(table.length-2,2,{...last(table),position:table.at(-2).position},{...table.at(-2),position:last(table).position}),
    ]) assert.throws(()=>verifyFixtureSnapshot('after',live(key,change)));
  }
});

test('empty bootstrap requires no application schema, tables, policies or runtime role', () => {
  const empty={history:[],tables:[],businessTables:[],policies:[],runtimeRoles:[],privateSchema:false,appSchema:false,migrationCreator:fixtureCreator};
  assert.equal(verifyFixtureSnapshot('before',empty).bootstrap,true);
  for(const patch of [{appSchema:true},{privateSchema:true},{businessTables:[{}]},{runtimeRoles:[{}]},{policies:[{}]}]) assert.throws(()=>verifyFixtureSnapshot('before',{...empty,...patch}));
  assert.throws(()=>verifyFixtureSnapshot('after',empty));
});


test('a registered follow-up migration accepts the prior catalog before and new catalog after', async () => {
  const directory=mkdtempSync(join(tmpdir(),'gymtrack-migration-prefix-'));
  try {
    cpSync(new URL('./',import.meta.url),join(directory,'scripts/db'),{recursive:true});
    cpSync(new URL('../../supabase/migrations/',import.meta.url),join(directory,'supabase/migrations'),{recursive:true});
    const filename='99991231235959_add_fixture_note.sql';
    const sql='ALTER TABLE app.organizations ADD COLUMN fixture_note text;\n';
    const manifestPath=join(directory,'supabase/migrations/manifest.json');
    const manifest=JSON.parse(readFileSync(manifestPath,'utf8'));
    manifest[filename]=createHash('sha256').update(sql).digest('hex');
    writeFileSync(manifestPath,JSON.stringify(manifest));
    writeFileSync(join(directory,'supabase/migrations',filename),sql);
    const catalog=structuredClone(canonicalCatalog.businessCatalog);
    const columns=catalog.columns.filter(row=>row.name==='organizations');
    catalog.columns.push({name:'organizations',position:Math.max(...columns.map(row=>row.position))+1,column:'fixture_note',type:'text',required:false,default:null});
    catalog.columns.sort((a,b)=>a.name.localeCompare(b.name)||a.position-b.position);
    writeFileSync(join(directory,'scripts/db/catalogs/99991231235959.json'),JSON.stringify({...canonicalCatalog,businessCatalog:catalog}));
    const verifier=await import(pathToFileURL(join(directory,'scripts/db/verify-state.mjs')));
    verifier.verifyLocalMigrations();
    assert.equal(verifier.verifySnapshot('before',after,pg17CreatorFixture).runtimeApplied,true);
    const updated={...after,history:[...after.history,{version:'99991231235959'}],businessCatalog:catalog};
    assert.equal(verifier.verifySnapshot('after',updated,pg17CreatorFixture).runtimeApplied,true);
    assert.throws(()=>verifier.verifySnapshot('after',{...updated,history:updated.history.slice(0,-1)},pg17CreatorFixture));
    const reordered={...updated,history:[...updated.history.slice(0,-2),updated.history.at(-1),updated.history.at(-2)]};
    assert.throws(()=>verifier.verifySnapshot('after',reordered,pg17CreatorFixture));
    assert.throws(()=>verifier.verifySnapshot('after',{...updated,businessCatalog:canonicalCatalog.businessCatalog},pg17CreatorFixture));
    // The one-migration exception is pinned to the reconciliation version and
    // must not migrate to a later migration. At the reconciliation-applied
    // prefix, a canonical-minus-admin policy set is plain drift, not the
    // transitional state.
    const reconciliationPrefix={...after,history:after.history,
      policies:reconciliationCatalog.policies.filter(policy=>policy.policyname.startsWith('context_'))};
    assert.throws(()=>verifier.verifySnapshot('before',reconciliationPrefix,pg17CreatorFixture));
  } finally {rmSync(directory,{recursive:true,force:true});}
});
