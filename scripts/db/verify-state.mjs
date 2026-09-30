import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyMigrationTarget } from './assert-target.mjs';

const migrations = new URL('../../supabase/migrations/', import.meta.url);
const approved = {
  '20260928225500_create_organizations.sql': 'aa35c76a2ceb0fcfc2ed5bd09aaed62213811664ffcf4d7df9416404983e095b',
  '20260929120000_secure_organizations_runtime.sql': '51c9b3ce46f05a3c153503cd065d79ddf6cdc99cf0dcd6b471a4f121dfca1a8a',
  // Wave 1 auth access foundation (MR !37, reviewed): reconciles
  // organizations into app plus sites/staff_memberships/site_assignments.
  // Registered here so the catalog still fails closed on any other drift.
  '20260930120000_auth_access_foundation.sql': 'db17971535a750e0a1afb7502dfea2b36701dda52101a0e034d449ce15eb5069',
};
const versions = Object.keys(approved).map(name => name.slice(0, 14));

export function verifyLocalMigrations() {
  assert.deepEqual(readdirSync(migrations).filter(name => name.endsWith('.sql')).sort(), Object.keys(approved));
  for (const [name, hash] of Object.entries(approved)) {
    assert.equal(createHash('sha256').update(readFileSync(new URL(name, migrations))).digest('hex'), hash);
  }
}

export function verifySnapshot(phase, state) {
  assert.ok(['before', 'after'].includes(phase));
  const history = state.history.map(row => row.version);
  if (phase === 'after') {
    // Post-apply proof requires the full reviewed catalog, in order.
    assert.deepEqual(history, versions);
  } else {
    // Pre-apply proof accepts DEV at any reviewed prefix of the catalog
    // (pre-security, security-only, or already fully migrated); the exact
    // expected table location below is still driven by that history.
    assert.ok(history.length >= 1 && history.length <= versions.length);
    assert.deepEqual(history, versions.slice(0, history.length));
  }
  const securityApplied = history.includes(versions[1]);
  const authFoundationApplied = history.includes(versions[2]);
  const expectedSchema = authFoundationApplied
    ? 'app'
    : securityApplied
      ? 'app_private'
      : 'public';
  // Exactly one organizations table may exist: duplicates across schemas
  // (incomplete move) or a missing table both fail here.
  assert.equal(state.tables.length, 1);
  const table = state.tables[0];
  // Canonical location comes from the organizations table row itself, never
  // from mere schema existence: app_private may persist after Wave 1 moves
  // the table out of it.
  assert.equal(table.schema, expectedSchema);
  assert.equal(table.owner, 'postgres');
  assert.equal(table.rls, true);
  assert.equal(table.force_rls, securityApplied);
  // privateSchema is historical evidence that the security migration ran,
  // not the location source of truth.
  assert.equal(state.privateSchema, securityApplied);
  assert.equal(state.policies.length, 0);
  if (securityApplied) {
    assert.equal(state.broadGrants.length, 0);
    assert.deepEqual(state.effectiveGrants.map(row => row.rolname).sort(), ['anon', 'authenticated', 'service_role']);
    assert.equal(state.effectiveGrants.some(row => row.allowed), false);
  }
  return { history, location: `${table.schema}.organizations`, rls: table.rls, forceRls: table.force_rls,
    owner: table.owner, policies: 'NO POLICIES', securityApplied, authFoundationApplied };
}

async function inspect() {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres');
  const sql = postgres(process.env.MIGRATION_DATABASE_URL, {
    ssl: 'verify-full', prepare: false, max: 1, connect_timeout: 15, idle_timeout: 5,
    onnotice: () => {},
  });
  try {
    return await sql.begin('read only', async tx => {
      const history = await tx`SELECT version FROM supabase_migrations.schema_migrations ORDER BY version`;
      const tables = await tx`SELECT n.nspname AS schema, pg_get_userbyid(c.relowner) AS owner,
        c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relname = 'organizations' AND c.relkind IN ('r','p')`;
      const [schema] = await tx`SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='app_private') AS present`;
      const policies = await tx`SELECT schemaname, policyname FROM pg_policies WHERE tablename='organizations'`;
      // Grant checks follow the canonical table location derived from live
      // migration history (public -> app_private -> app). The schema and
      // qualified relation names below are bound values chosen from internal
      // constants, never external input.
      const historyVersions = history.map(row => row.version);
      const securityApplied = historyVersions.includes(versions[1]);
      const organizationSchema = historyVersions.includes(versions[2])
        ? 'app'
        : securityApplied
          ? 'app_private'
          : 'public';
      const organizationRelation = `${organizationSchema}.organizations`;
      const broadGrants = await tx`SELECT 'schema' AS object, a.privilege_type
        FROM pg_namespace n CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a
        WHERE n.nspname=${organizationSchema} AND (a.grantee=0 OR a.grantee IN
          (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')))
        UNION ALL SELECT 'table',a.privilege_type FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
        WHERE n.nspname=${organizationSchema} AND c.relname='organizations' AND (a.grantee=0 OR a.grantee IN
          (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')))
        UNION ALL SELECT 'column',a.privilege_type FROM pg_attribute at JOIN pg_class c ON c.oid=at.attrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL aclexplode(at.attacl) a
        WHERE n.nspname=${organizationSchema} AND c.relname='organizations' AND (a.grantee=0 OR a.grantee IN
          (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')))`;
      const effectiveGrants = securityApplied ? await tx`SELECT r.rolname,
        (has_schema_privilege(r.oid,${organizationSchema},'USAGE') OR has_schema_privilege(r.oid,${organizationSchema},'CREATE') OR
         has_table_privilege(r.oid,${organizationRelation},'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN') OR
         has_any_column_privilege(r.oid,${organizationRelation},'SELECT,INSERT,UPDATE,REFERENCES')) AS allowed
        FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role')` : [];
      return { history, tables, privateSchema: schema.present, policies, broadGrants, effectiveGrants };
      return { history, tables, privateSchema: schema.present, policies, broadGrants, effectiveGrants };
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    verifyMigrationTarget('dev');
    verifyLocalMigrations();
    const proof = verifySnapshot(process.argv[2], await inspect());
    process.stdout.write(`DEV catalog verification: ${JSON.stringify(proof)}\n`);
  } catch {
    process.stderr.write('DEV migration/catalog verification failed; no credential details logged. Inspect DEV read-only before proceeding.\n');
    process.exitCode = 1;
  }
}
