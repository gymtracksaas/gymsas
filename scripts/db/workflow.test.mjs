import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { verifyLocalMigrations, verifySnapshot, pg16CreatorFixture, migrationCreatorContracts, businessTables, expectedPolicies, expectedBusinessCatalog } from './verify-state.mjs';
import { redactOutput } from './run-cli.mjs';
import { verifyMigrationTarget } from './assert-target.mjs';

const root = new URL('../../', import.meta.url);
const script = readFileSync(new URL('./migrate.sh', import.meta.url), 'utf8');
const pipeline = readFileSync(new URL('../../.gitlab-ci.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const shellTest = process.platform === 'win32' ? test.skip : test;
const job = pipeline.slice(pipeline.indexOf('migrate_dev:'), pipeline.indexOf('promote_to_main:'));
const url = 'postgresql://postgres.hlycqcypnlycidpgkkyb:synthetic-password@aws-1-eu-west-1.pooler.supabase.com:5432/postgres';
const registry = { dev: { verified: true, projectRef: 'hlycqcypnlycidpgkkyb', apiUrl: 'https://hlycqcypnlycidpgkkyb.supabase.co' } };
const context = { CI: 'true', CI_PIPELINE_SOURCE: 'push', CI_COMMIT_BRANCH: 'develop', CI_COMMIT_REF_PROTECTED: 'true', CI_JOB_NAME: 'migrate_dev', MIGRATION_DATABASE_URL: url };
const fixtureCreator = { currentUser: 'gymtrack_migrator', sessionUser: 'gymtrack_migrator', rolname: 'gymtrack_migrator',
  rolsuper: false, rolcreaterole: true, serverMajor: 16 };
const devCreator = { currentUser: 'postgres', sessionUser: 'postgres', rolname: 'postgres',
  rolsuper: false, rolcreaterole: true, serverMajor: 17 };
const verifyFixtureSnapshot = (phase, state, contract = pg16CreatorFixture) =>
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
    const env = { PATH: `${dir}/bin:${process.env.PATH}`, CALLS: join(dir, 'calls'), FAIL_AT: failAt,
      FAIL_OCCURRENCE: String(failOccurrence), ...context, ...overrides };
    const result = spawnSync('bash', ['-c', script, '--', 'apply', 'dev'], { cwd: root, env, encoding: 'utf8' });
    let calls = '';
    try { calls = readFileSync(env.CALLS, 'utf8'); } catch {}
    assert.ok(!result.stdout.includes(url) && !result.stderr.includes(url));
    return { status: result.status, calls };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

shellTest('write context rejects MR/main/feature/tag/schedule/web/unprotected/debug/other job/missing secret', () => {
  for (const overrides of [
    { CI_PIPELINE_SOURCE: 'merge_request_event' }, { CI_COMMIT_BRANCH: 'main' }, { CI_COMMIT_BRANCH: 'feat/test' },
    { CI_COMMIT_TAG: 'v1.0.0' }, { CI_PIPELINE_SOURCE: 'schedule' }, { CI_PIPELINE_SOURCE: 'web' },
    { CI_COMMIT_REF_PROTECTED: 'false' }, { CI: 'false' }, { CI_DEBUG_TRACE: 'true' },
    { CI_DEBUG_SERVICES: 'true' }, { CI_JOB_NAME: 'other' }, { MIGRATION_DATABASE_URL: '' },
  ]) { const result = run(overrides); assert.notEqual(result.status, 0); assert.equal(result.calls, ''); }
});

shellTest('unverified explicit creator contract is rejected before apply', () => {
  assert.throws(() => verifySnapshot('before', { migrationCreator: devCreator,
    history: [{ version: '20260928225500' }], tables: [{ schema: 'public', owner: 'postgres', rls: true, force_rls: false }],
    privateSchema: false, policies: [], broadGrants: [], effectiveGrants: [], runtimeRoles: [] },
  { verified: false }), /DEV creator contract unverified/);
  const result = run({}, 'scripts/db/verify-state.mjs before');
  assert.notEqual(result.status, 0);
  assert.deepEqual(result.calls.trim().split('\n'), [
    'scripts/db/assert-current-develop.mjs', 'scripts/db/assert-target.mjs dev',
    'scripts/db/run-cli.mjs migration list', 'scripts/db/verify-state.mjs before',
  ]);
  assert.ok(!result.calls.includes('--yes'));
  for (const command of ['scripts/db/assert-target.mjs dev', 'scripts/db/verify-state.mjs before',
    'scripts/db/run-cli.mjs db push --dry-run --skip-vault', 'scripts/db/assert-current-develop.mjs']) {
    const failed = run({}, command); assert.notEqual(failed.status, 0); assert.ok(!failed.calls.includes('--yes'));
  }
});

shellTest('protected workflow retains successful dry-run, pre-apply, apply, and post-apply sequence', () => {
  const result = run();
  assert.equal(result.status, 0);
  assert.deepEqual(result.calls.trim().split('\n'), [
    'scripts/db/assert-current-develop.mjs', 'scripts/db/assert-target.mjs dev',
    'scripts/db/run-cli.mjs migration list', 'scripts/db/verify-state.mjs before',
    'scripts/db/run-cli.mjs db push --dry-run --skip-vault', 'scripts/db/verify-state.mjs before',
    'scripts/db/assert-current-develop.mjs', 'scripts/db/run-cli.mjs db push --yes --skip-vault',
    'scripts/db/run-cli.mjs migration list', 'scripts/db/verify-state.mjs after',
  ]);
});

shellTest('develop advancing after dry-run blocks the write at the second head check', () => {
  const result = run({}, 'scripts/db/assert-current-develop.mjs', 2);
  assert.notEqual(result.status, 0);
  assert.ok(result.calls.includes('--dry-run'));
  assert.ok(!result.calls.includes('--yes'));
  assert.equal(result.calls.trim().split('\n').at(-1), 'scripts/db/assert-current-develop.mjs');
});

test('CI rules permit only protected develop push and exclude main/MR/features/tags/schedules', () => {
  const rule = job.match(/- if: '([^']+)'/)[1];
  const allowed = variables => Function(`return (${rule.replace(/\$([A-Z_]+)/g,
    (_, key) => JSON.stringify(variables[key] ?? null))})`)();
  assert.equal(allowed(context), true);
  for (const change of [{ CI_COMMIT_BRANCH: 'main' }, { CI_COMMIT_BRANCH: 'feat/test' },
    { CI_PIPELINE_SOURCE: 'merge_request_event' }, { CI_PIPELINE_SOURCE: 'schedule' },
    { CI_PIPELINE_SOURCE: 'web' }, { CI_COMMIT_REF_PROTECTED: 'false' }, { CI_COMMIT_TAG: 'v1.0.0' }]) {
    assert.equal(allowed({ ...context, ...change }), false);
  }
  const cli = readFileSync(new URL('./run-cli.mjs', import.meta.url), 'utf8');
  assert.match(cli, /CI_COMMIT_BRANCH === 'develop'/);
  assert.doesNotMatch(cli, /CI_COMMIT_BRANCH === 'main'/);
  assert.doesNotMatch(script, /assert-current-main/);
});

test('CI job is serialized, protected develop push only, manual, validation gated and prints no credential', () => {
  assert.match(job, /resource_group: gymtrack-dev-db-migrations/);
  assert.match(job, /needs: \[validate_application\]/);
  assert.match(job, /interruptible: false/);
  assert.match(job, /GYMTRACK_TARGET_ENV: "dev"/);
  assert.match(job, /CI_PIPELINE_SOURCE == "push" && \$CI_COMMIT_BRANCH == "develop" && \$CI_COMMIT_REF_PROTECTED == "true" && \$CI_COMMIT_TAG == null/);
  assert.match(job, /when: manual\n      allow_failure: false\n    - when: never/);
  assert.match(job, /\.\/scripts\/db\/migrate.sh apply dev/);
  assert.doesNotMatch(job, /DATABASE_URL|SERVICE_ROLE|artifacts:|echo|printenv|env\s*$/m);
  assert.doesNotMatch(script, /--include-all|db reset|migration repair|set -x/);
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
  try { process.env.DATABASE_URL = url; assert.throws(() => verifyMigrationTarget('dev', { registry, migrationDatabaseUrl: url }), /distinct/); }
  finally { if (previous === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = previous; }
});

test('CLI output redacts connection strings and encoded/decoded passwords', () => {
  const encoded = url.replace('synthetic-password', 'synthetic%21pass');
  const output = redactOutput(`${encoded} synthetic%21pass synthetic!pass postgresql://other:secret@host/db`, encoded);
  assert.ok(!output.includes('synthetic')); assert.ok(!output.includes('other:secret'));
});

const before = { history: [{ version: '20260928225500' }], tables: [{ schema: 'public', owner: 'postgres', rls: true, force_rls: false }], privateSchema: false, policies: [], broadGrants: [], effectiveGrants: [], runtimeRoles: [], migrationCreator: fixtureCreator };
// Intermediate security-only state: organizations still live in app_private.
// The app_private schema itself persists after Wave 1 (the migration moves
// the table out but never drops the schema), so privateSchema stays true
// in the final fixture too — only the table row decides canonical location.
const securityOnly = { ...before, history: [...before.history, { version: '20260929120000' }], tables: [{ ...before.tables[0], schema: 'app_private', force_rls: true }], privateSchema: true, effectiveGrants: ['anon', 'authenticated', 'service_role'].map(rolname => ({ rolname, allowed: false })) };
const foundation = { ...before, history: [...before.history, { version: '20260929120000' }, { version: '20260930120000' }], tables: [{ ...before.tables[0], schema: 'app', force_rls: true }], privateSchema: true, effectiveGrants: ['anon', 'authenticated', 'service_role'].map(rolname => ({ rolname, allowed: false })), businessTables: businessTables.map(name => ({ name, schema: 'app', owner: 'postgres', rls: name === 'organizations', force_rls: name === 'organizations' })), invalidConstraints: [], invalidIndexes: [], businessCatalog: expectedBusinessCatalog };
const adminPolicies = [
  ['organizations', 'admin_organizations_insert', 'INSERT'],
  ['organizations', 'admin_organizations_select', 'SELECT'],
  ['organizations', 'admin_organizations_update', 'UPDATE'],
  ['platform_admins', 'platform_admins_self_select', 'SELECT'],
  ['sites', 'admin_sites_insert', 'INSERT'],
  ['sites', 'admin_sites_select', 'SELECT'],
  ['sites', 'admin_sites_update', 'UPDATE'],
].map(([tablename, policyname, cmd]) => ({ tablename, policyname, permissive: 'PERMISSIVE',
  roles: ['gymtrack_runtime'], cmd, qual: tablename === 'platform_admins'
    ? "current_setting('gymtrack.auth_user_id')" : 'EXISTS (SELECT 1 FROM private.platform_admins)',
  with_check: policyname === 'admin_organizations_insert' ? "status = 'provisioning'" : null }));
const adminBusinessCatalog = {
  ...expectedBusinessCatalog,
  columns: [...expectedBusinessCatalog.columns, { name: 'organizations', position: 10,
    column: 'status', type: 'character varying(20)', required: true,
    default: "'provisioning'::character varying" }].sort((a, b) => a.name.localeCompare(b.name) || a.position - b.position),
  constraints: [...expectedBusinessCatalog.constraints, { name: 'organizations',
    constraint_name: 'organizations_status_check', definition: 'CHECK provisioning active suspended' }]
    .sort((a, b) => a.name.localeCompare(b.name) || a.constraint_name.localeCompare(b.constraint_name)),
};
const after = { ...foundation, history: [...foundation.history, { version: '20261001100914' }, { version: '20261001134401' }],
  policies: [...expectedPolicies, ...adminPolicies].sort((a, b) => a.tablename.localeCompare(b.tablename) || a.policyname.localeCompare(b.policyname)),
  businessCatalog: adminBusinessCatalog,
  adminCatalog: { table: [{ schema: 'private', name: 'platform_admins', owner: 'gymtrack_migrator', rls: true, force_rls: true }],
    privateUsage: true, privateCreate: false, tableSelect: true, tableWrites: false,
    columns: [['auth_user_id', 'uuid', true], ['granted_at', 'timestamp with time zone', true],
      ['granted_by_auth_user_id', 'uuid', false], ['revoked_at', 'timestamp with time zone', false],
      ['revoked_by_auth_user_id', 'uuid', false]],
    constraints: ['platform_admins_auth_user_id_fkey', 'platform_admins_pkey',
      'platform_admins_granted_by_auth_user_id_fkey', 'platform_admins_revoked_by_auth_user_id_fkey'].sort(),
    organizationUpdateColumns: ['name', 'phone', 'email', 'currency', 'timezone', 'updated_at'].sort(),
    siteUpdateColumns: ['name', 'timezone', 'updated_at'].sort(),
    organizationInsert: true, siteInsert: true, organizationDelete: false, siteDelete: false,
    broadGrants: [], schemaBroadGrants: [] },
  businessTables: businessTables.map(name => ({ name, schema: 'app', owner: 'postgres', rls: true, force_rls: true })),
  runtimeRoles: [{ rolname: 'gymtrack_runtime', rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolinherit: false }],
  migrationCreator: fixtureCreator,
  roleMemberships: [{ role: 'gymtrack_runtime', member: 'gymtrack_migrator', grantor: 'postgres',
    admin_option: true, inherit_option: false, set_option: false }], runtimeSchemaUsage: true, runtimeSchemaCreate: false, runtimePrivateUsage: false, runtimePrivateCreate: false,
  runtimeGrants: businessTables.map(name => ({ name, select: true, writes: ['organizations', 'sites'].includes(name) })), extraRuntimeGrants: [], privateGrants: [], dataApiExposure: [], broadBusinessGrants: [],
  businessEffectiveGrants: ['anon', 'authenticated', 'service_role'].flatMap(rolname => businessTables.map(name => ({ rolname, name, allowed: false }))),
privateTables: [
  {
    name: 'audit_events',
    owner: 'gymtrack_migrator',
    rls: true,
    force_rls: true,
  },
  {
    name: 'platform_admins',
    owner: 'gymtrack_migrator',
    rls: true,
    force_rls: true,
  },
  {
    name: 'staff_invitations',
    owner: 'gymtrack_migrator',
    rls: true,
    force_rls: true,
  },
],
};
const withDevAdmin = state => ({
  ...state,

  adminCatalog: {
    ...state.adminCatalog,
    table:
      state.adminCatalog.table.map(
        row => ({
          ...row,
          owner: 'postgres',
        }),
      ),
  },

  privateTables:
    state.privateTables.map(
      row => ({
        ...row,
        owner: 'postgres',
      }),
    ),
});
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

test('runtime membership directions and PostgreSQL 16 creator grant are explicit contracts', () => {
  const creatorGrant = {
    role: 'gymtrack_runtime', member: 'gymtrack_migrator', grantor: 'postgres',
    admin_option: true, inherit_option: false, set_option: false,
  };
  const pg16Creator = fixtureCreator;
  assert.equal(verifyFixtureSnapshot('after', { ...after, migrationCreator: pg16Creator,
    roleMemberships: [creatorGrant] }).runtimeApplied, true);
  for (const membership of [
    { ...creatorGrant, member: 'authenticated', grantor: 'postgres' },
    { ...creatorGrant, grantor: 'authenticated' },
    { ...creatorGrant, admin_option: false },
    { ...creatorGrant, inherit_option: true },
    { ...creatorGrant, set_option: true },
  ]) assert.throws(() => verifyFixtureSnapshot('after', { ...after, migrationCreator: pg16Creator,
    roleMemberships: [membership] }));
  assert.throws(() => verifyFixtureSnapshot('after', { ...after,
    roleMemberships: [{ role: 'service_role', member: 'gymtrack_runtime', grantor: 'postgres',
      admin_option: false, inherit_option: false, set_option: false }] }));
  assert.throws(() => verifySnapshot('after', { ...after, migrationCreator: pg16Creator,
    roleMemberships: [creatorGrant] }));
  assert.throws(() => verifyFixtureSnapshot('after', { ...after, migrationCreator: { ...pg16Creator, serverMajor: 15 },
    roleMemberships: [creatorGrant] }));
});

test('operator-approved DEV creator contract validates exact identity, version, and future grant', () => {
  assert.deepEqual(migrationCreatorContracts.dev, { verified: true, name: 'postgres', kind: 'createrole16',
    grantor: 'supabase_admin', serverMajor: 17 });
  const contractBefore = { ...before, migrationCreator: devCreator };
  assert.equal(verifySnapshot('before', contractBefore).runtimeApplied, false);
  const contractGrant = { role: 'gymtrack_runtime', member: 'postgres', grantor: 'supabase_admin',
    admin_option: true, inherit_option: false, set_option: false };
  assert.equal(verifySnapshot('after', withDevAdmin({ ...after, migrationCreator: devCreator,
    roleMemberships: [contractGrant] })).runtimeApplied, true);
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
    { ...pg16CreatorFixture, grantor: undefined }));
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
    { runtimeGrants: after.runtimeGrants.map(row => ({ ...row, writes: true })) },
    { extraRuntimeGrants: [{}] }, { privateGrants: [{}] }, { dataApiExposure: [{}] },
    { broadBusinessGrants: [{}] }, { businessEffectiveGrants: [] },
    { policies: expectedPolicies.map(row => ({ ...row, qual: 'true' })) },
    { policies: expectedPolicies.map(row => ({ ...row, roles: ['public'] })) },
    { policies: expectedPolicies.map(row => ({ ...row, cmd: 'ALL' })) },
    { businessTables: after.businessTables.map(row => ({ ...row, rls: false })) },
    { invalidConstraints: [{}] }, { invalidIndexes: [{}] },
    { businessCatalog: { ...expectedBusinessCatalog, constraints: [] } },
    { businessCatalog: { ...expectedBusinessCatalog, indexes: [] } },
    { businessCatalog: { ...expectedBusinessCatalog, columns: [] } },
  ]) assert.throws(() => verifyFixtureSnapshot('after', { ...after, ...patch }));
});
