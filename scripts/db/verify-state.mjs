import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyMigrationTarget } from './assert-target.mjs';
import { describeError } from './redact.mjs';

const migrations = new URL('../../supabase/migrations/', import.meta.url);
export const businessTables = ['organizations', 'site_assignments', 'sites', 'staff_memberships'];
export const inspectedBusinessTables = ['organization_schedule_settings', 'staff_schedule_shifts', 'staff_schedule_exceptions', 'staff_schedule_requests', 'member_answers', 'announcement_people', 'announcement_reads', 'announcement_roles', 'announcement_sites', 'announcements', 'cash_handover_events', 'cash_movements', 'cash_return_authorizations', 'cash_session_adjustments', 'cash_session_movements', 'cash_session_openings', 'cash_sessions', 'customers', 'dashboard_cash_collectors', 'dashboard_cash_daily', 'dashboard_cash_site_state', 'gym_subscriptions', 'member_archive_events', 'member_import_drafts', 'member_import_rows', 'member_fee_payments', 'member_insurance_periods', 'member_reminders', 'member_site_moves', 'membership_periods', 'membership_plans', 'memberships', 'offer_plans', 'offers', 'organization_cash_settings', 'organization_fees', 'organization_insurance_settings', 'organization_message_texts', 'organization_setup_checklists', 'payment_lines', 'payment_receipts', 'payment_replacements', 'payment_reversals', 'payments', 'period_settlements', 'site_closure_extension_days', 'site_closure_extension_periods', 'site_closure_extensions', 'site_closures', 'staff_notifications', 'staff_roles', 'staff_role_permissions', ...businessTables].sort((a, b) => a.localeCompare(b));
export const expectedPolicies = JSON.parse(readFileSync(new URL('./context-policies.json', import.meta.url), 'utf8'));
export const expectedBusinessCatalog = JSON.parse(readFileSync(new URL('./business-catalog.json', import.meta.url), 'utf8'));
// Operator-supplied authorized read-only DEV audit captured 2026-10-01.
// The expected automatic runtime-role membership remains a post-apply check.
export const migrationCreatorContracts = {
  dev: { verified: true, name: 'postgres', kind: 'createrole16', grantor: 'supabase_admin', serverMajor: 17 },
  prod: JSON.parse(readFileSync(new URL('./prod-creator.json', import.meta.url), 'utf8')),
};
export const pg17CreatorFixture = Object.freeze({ verified: true, name: 'gymtrack_migrator', kind: 'createrole16',
  grantor: 'postgres', serverMajor: 17 });

export function resolveCreatorContract(contract = 'dev') {
  if (typeof contract !== 'string') return contract;
  const resolved = migrationCreatorContracts[contract];
  assert.ok(Object.hasOwn(migrationCreatorContracts, contract) && resolved,
    `Unknown migration-creator contract: ${contract}`);
  return resolved;
}

export function verifyCreatorPrerequisites(state, contract) {
  assert.ok(contract?.verified, 'Migration creator contract unverified');
  assert.equal(contract.kind, 'createrole16');
  assert.equal(state.migrationCreator.currentUser, contract.name, 'Unexpected migration current_user');
  assert.equal(state.migrationCreator.sessionUser, contract.name, 'Unexpected migration session_user');
  assert.equal(state.migrationCreator.rolname, contract.name);
  // The DEV creator is a role administrator, never a superuser. A disposable
  // cluster whose bootstrap role is a superuser declares that in its contract.
  assert.equal(
    state.migrationCreator.rolsuper,
    contract.superuser === true,
    'Migration creator superuser attribute does not match the reviewed contract',
  );
  assert.equal(state.migrationCreator.rolcreaterole, true, 'Migration creator requires CREATEROLE');
  assert.equal(state.migrationCreator.serverMajor, contract.serverMajor, 'Unsupported PostgreSQL version');
  assert.ok(state.migrationCreator.serverMajor >= 16, 'PostgreSQL 16+ is required for this creator contract');
  assert.equal(typeof contract.grantor, 'string');
}

/**
 * Whether the live private schema is the reviewed schema of a catalog.
 *
 * The comparison is on the private schema, because that is where the staged
 * cutover changes things. The application schema does not change between two
 * registered versions, so it cannot tell two candidates apart.
 */
export function adminCatalogMatches(expected, state) {
  if (!expected?.adminCatalog) return false;
  return (
    JSON.stringify(normalizeAdminCatalog(state.adminCatalog)) ===
    JSON.stringify(normalizeAdminCatalog(expected.adminCatalog))
  );
}
const approved = JSON.parse(readFileSync(new URL('../../supabase/migrations/manifest.json', import.meta.url), 'utf8'));
const versions = Object.keys(approved).map(name => name.slice(0, 14));
export function registeredMigrationVersions() { return [...versions]; }

export function migrationVersionsThrough(boundary) {
  if (boundary === undefined) return [...versions];
  if (typeof boundary !== 'string' || !/^\d{14}$/.test(boundary) || !versions.includes(boundary)) {
    throw new Error('Unknown migration boundary.');
  }
  return versions.slice(0, versions.indexOf(boundary) + 1);
}

export function verifyLocalMigrations() {
  assert.deepEqual(readdirSync(migrations).filter(name => name.endsWith('.sql')).sort((a, b) => a.localeCompare(b)), Object.keys(approved));
  for (const [name, hash] of Object.entries(approved)) {
    assert.equal(createHash('sha256').update(readFileSync(new URL(name, migrations))).digest('hex'), hash);
  }
}

export function expectedCatalogAt(history, load = version => JSON.parse(readFileSync(new URL(`./catalogs/${version}.json`, import.meta.url), 'utf8'))) {
  const version = history.at(-1);
  if (!/^\d{14}$/.test(version ?? '')) throw new Error('Invalid catalog history version.');
  return load(version);
}

// pg_policies.qual is NULL for INSERT/UPDATE policies (their predicate lives in
// with_check). Normalize whitespace only for present expressions; preserve NULL
// so unexpected policies still compare unequal to the reviewed catalog.
export function normalizePolicies(policies) {
  return policies.map(policy => ({
    ...policy,
    qual: policy.qual == null ? policy.qual : asReprinted(policy.qual.replace(/\s+/g, ' ').trim()),
    with_check: policy.with_check == null ? policy.with_check : asReprinted(policy.with_check.replace(/\s+/g, ' ').trim()),
  }));
}

const reprintedRules = new Map(JSON.parse(readFileSync(new URL('./reprinted-rules.json', import.meta.url), 'utf8'))
  .map(({ reviewed, reprinted }) => [reviewed, reprinted]));

function asReprinted(rule) {
  return reprintedRules.get(rule) ?? rule;
}

function normalizeConstraints(constraints) {
  return constraints?.map(row => ({ ...row, definition: asReprinted(row.definition) }));
}

function normalizeColumnOrder(columns) {
  const positions = new Map();
  for (const { name, position } of columns ?? []) positions.set(name, [...(positions.get(name) ?? []), position]);
  for (const taken of positions.values()) taken.sort((a, b) => a - b);
  return columns?.map(row => ({ ...row, position: positions.get(row.name).indexOf(row.position) + 1 }));
}

function normalizeBusinessCatalog(catalog) {
  return { ...catalog, columns: normalizeColumnOrder(catalog.columns), constraints: normalizeConstraints(catalog.constraints) };
}

export function loadCatalog(version) {
  if (!/^\d{14}$/.test(version ?? '')) throw new Error('Invalid catalog version.');
  return JSON.parse(readFileSync(new URL(`./catalogs/${version}.json`, import.meta.url), 'utf8'));
}

export function latestRegisteredCatalog() {
  const version = versions.at(-1);
  if (!/^\d{14}$/.test(version ?? '')) throw new Error('No registered migration catalog.');
  return loadCatalog(version);
}

export function normalizeAdminCatalog(catalog) {
  return {
    tables: catalog?.tables ?? [],
    columns: normalizeColumnOrder(catalog?.columns) ?? [],
    constraints: normalizeConstraints(catalog?.constraints) ?? [],
    indexes: catalog?.indexes ?? [],
    functions: catalog?.functions ?? [],
    triggers: catalog?.triggers ?? [],
    policies: normalizePolicies(catalog?.policies ?? []),
  };
}

function normalizeRuntimePrivatePrivileges(rows) {
  return rows.map(row => ({ ...row, updateColumns: row.updateColumns ?? [] }));
}

function normalizeRuntimeInsertColumns(rows, catalog) {
  const columns = new Map();
  for (const column of catalog?.columns ?? []) {
    const names = columns.get(column.name) ?? [];
    names.push(column.column);
    columns.set(column.name, names);
  }
  return rows.map(row => ({
    ...row,
    insertColumns: row.insertColumns ?? (row.insert ? (columns.get(row.name) ?? []) : []),
  }));
}

// The reconciliation migration adopts the documented DEV transitional state.
// That state is the full canonical catalog except the six admin_* app policies,
// which were removed during diagnosis. This is a one-migration exception:
// once the reconciliation version is in history, the normal catalog applies.
function matchesTransitionalState(state, canonical) {
  try {
    assert.deepEqual(normalizePolicies(state.policies),
      normalizePolicies(canonical.policies.filter(policy => policy.policyname.startsWith('context_'))));
    assert.deepEqual(normalizeBusinessCatalog(state.businessCatalog), normalizeBusinessCatalog(canonical.businessCatalog));
    assert.deepEqual(normalizeAdminCatalog(state.adminCatalog), normalizeAdminCatalog(canonical.adminCatalog));
    assert.deepEqual(normalizeRuntimeInsertColumns(state.runtimePrivileges, state.businessCatalog),
      normalizeRuntimeInsertColumns(canonical.runtime.grants, canonical.businessCatalog));
    assert.deepEqual(
      normalizeRuntimePrivatePrivileges(normalizeRuntimeInsertColumns(state.runtimePrivatePrivileges, state.adminCatalog)),
      normalizeRuntimePrivatePrivileges(normalizeRuntimeInsertColumns(canonical.runtime.privatePrivileges, canonical.adminCatalog)),
    );
    assert.equal(state.runtimePrivateSchemaUsage, canonical.runtime.privateSchemaUsage);
    assert.equal(state.runtimePrivateSchemaCreate, canonical.runtime.privateSchemaCreate);
    return true;
  } catch {
    return false;
  }
}

export function verifySnapshot(phase, state, creatorContract = 'dev', expectedVersions = versions) {
  // postgres-js Result arrays carry a custom prototype; compare catalog data.
  state = JSON.parse(JSON.stringify(state));
  assert.ok(['before', 'after'].includes(phase));
  const history = state.history.map(row => row.version);
  if (phase === 'after') {
    // Post-apply proof requires the full reviewed catalog, in order. A staged
    // cutover proves the prefix it installed, so the expected history is the
    // one the operator asked for.
    assert.deepEqual(history, expectedVersions);
  } else {
    // Pre-apply proof accepts DEV at any reviewed prefix of the catalog
    // (pre-security, security-only, or already fully migrated); the exact
    // expected table location below is still driven by that history.
    assert.ok(history.length >= 0 && history.length <= versions.length);
    assert.deepEqual(history, versions.slice(0, history.length));
  }
  const securityApplied = history.includes(versions[1]);
  const authFoundationApplied = history.includes(versions[2]);
  const runtimeApplied = history.includes(versions[3]);
  const creator = resolveCreatorContract(creatorContract);
  verifyCreatorPrerequisites(state, creator);
  if (history.length === 0) {
    assert.equal(phase, 'before');
    for (const key of ['tables','businessTables','policies','runtimeRoles']) assert.deepEqual(state[key], [], `Dirty bootstrap: ${key}`);
    assert.equal(state.privateSchema, false);
    assert.equal(state.appSchema, false);
    assert.ok(!state.adminSchema, 'Dirty bootstrap: private schema');
    return {history: [], bootstrap: true, runtimeApplied: false};
  }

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
  // The one-migration Admin Lite exception is permanently pinned to the
  // reconciliation migration. It is accepted only at the exact four-version
  // prefix before that migration, never at a later prefix once it is applied.
  const reconciliationVersion = '20261002114404';
  const reconciliationNext = phase === 'before'
    && history.length === versions.indexOf(reconciliationVersion)
    && versions[history.length] === reconciliationVersion;
  let expected = authFoundationApplied ? expectedCatalogAt(history) : null;
  let transitional = false;
  if (reconciliationNext) {
    const canonical = loadCatalog(reconciliationVersion);
    if (matchesTransitionalState(state, canonical)) {
      expected = {
        ...canonical,
        policies: canonical.policies.filter(policy => policy.policyname.startsWith('context_')),
      };
      transitional = true;
    }
  }
  const adminCatalog = normalizeAdminCatalog(state.adminCatalog);
  const expectedTables = expected ? [...new Set(expected.businessCatalog.columns.map(column => column.name))].sort((a, b) => a.localeCompare(b)) : businessTables;
  if (runtimeApplied) {
    assert.deepEqual(normalizePolicies(state.policies), normalizePolicies(expected.policies));
  } else {
    assert.equal(state.policies.length, 0);
  }
  if (authFoundationApplied) {
    assert.deepEqual(state.businessTables, expectedTables.map(name => ({
      name, schema: 'app', owner: 'postgres', rls: name === 'organizations' || runtimeApplied,
      force_rls: name === 'organizations' || runtimeApplied,
    })));
    assert.deepEqual(normalizeBusinessCatalog(state.businessCatalog), normalizeBusinessCatalog(expected.businessCatalog));
    assert.equal(state.invalidConstraints.length, 0);
    assert.equal(state.invalidIndexes.length, 0);
  }
  if (expected?.adminCatalog) {
    assert.equal(state.adminSchema, true, 'Missing private schema');
    assert.deepEqual(adminCatalog, normalizeAdminCatalog(expected.adminCatalog));
  } else {
    assert.ok(!state.adminSchema, 'Unexpected private schema');
    assert.deepEqual(adminCatalog.tables, [], 'Unexpected private tables');
    assert.deepEqual(adminCatalog.policies, [], 'Unexpected private policies');
  }
  if (expected?.realtimeAuthCatalog) {
    assert.equal(state.realtimeAuthSchema, true, 'Missing realtime_auth schema');
    assert.deepEqual(state.realtimeAuthCatalog, expected.realtimeAuthCatalog);
    assert.equal(state.realtimeAuthCatalog.authenticatedSchema.usage, true);
    assert.equal(state.realtimeAuthCatalog.authenticatedSchema.create, false);
    assert.deepEqual(state.realtimeAuthCatalog.publicGrants, [], 'Unexpected PUBLIC grants on realtime_auth');
    assert.deepEqual(state.realtimeAuthCatalog.unexpectedObjects, [], 'Unexpected objects in realtime_auth');
    for (const row of state.realtimeAuthCatalog.tables) {
      assert.notEqual(row.owner, 'gymtrack_runtime', `Runtime owns realtime_auth.${row.name}`);
      assert.equal(row.rls, true, `RLS disabled on realtime_auth.${row.name}`);
      assert.equal(row.force_rls, true, `FORCE RLS disabled on realtime_auth.${row.name}`);
    }
    for (const row of state.realtimeAuthCatalog.deniedSchemaAccess) {
      assert.equal(row.usage, false, `Unexpected realtime_auth USAGE for ${row.role}`);
      assert.equal(row.create, false, `Unexpected realtime_auth CREATE for ${row.role}`);
    }
    for (const row of state.realtimeAuthCatalog.deniedTableAccess) {
      assert.equal(row.allowed, false, `Unexpected realtime_auth.${row.name} privilege for ${row.role}`);
    }
  } else {
    assert.ok(!state.realtimeAuthSchema, 'Unexpected realtime_auth schema');
  }
  if (runtimeApplied) {
    assert.deepEqual(state.runtimeRoles, [{ rolname: 'gymtrack_runtime', rolsuper: false,
      rolbypassrls: false, rolcreatedb: false, rolcreaterole: false,
      rolreplication: false, rolinherit: false }]);
    const memberships = state.roleMemberships;
    for (const membership of memberships) {
      assert.deepEqual(Object.keys(membership).sort((a, b) => a.localeCompare(b)),
        ['admin_option', 'grantor', 'inherit_option', 'member', 'role', 'set_option'].sort((a, b) => a.localeCompare(b)));
      assert.equal(typeof membership.admin_option, 'boolean');
      assert.equal(typeof membership.inherit_option, 'boolean');
      assert.equal(typeof membership.set_option, 'boolean');
    }
    // Runtime may never be a member of another role. That is the privileged
    // direction and is forbidden regardless of membership options.
    assert.deepEqual(memberships.filter(row => row.member === 'gymtrack_runtime'), []);
    const inbound = memberships.filter(row => row.role === 'gymtrack_runtime');
    assert.deepEqual(inbound, [{
        role: 'gymtrack_runtime', member: creator.name, grantor: creator.grantor,
        admin_option: true, inherit_option: false, set_option: false,
      }]);
    if (history.includes('20261229160000')) {
      assert.deepEqual(state.archiveRole, {
        rolname: 'gymtrack_archive',
        rolsuper: false,
        rolbypassrls: false,
        rolcreatedb: false,
        rolcreaterole: false,
        rolreplication: false,
        rolinherit: false,
        private_usage: true,
        private_create: false,
        app_usage: false,
        lease_select: true,
        lease_insert: true,
        lease_update: true,
        lease_delete: false,
        work_select: false,
        digests_select: false,
        customers_select: false,
        platform_notifications_select: false,
        memberships: false,
      });
    }
    assert.equal(state.runtimeSchemaUsage, true);
    assert.equal(state.runtimeSchemaCreate, false);
    assert.equal(state.runtimePrivateUsage, false);
    assert.equal(state.runtimePrivateCreate, false);
    assert.deepEqual(state.adminSchemaBroadGrants, [], 'Broad grants on private schema');
    assert.deepEqual(state.adminTableBroadGrants, [], 'Broad grants on private tables');
    assert.deepEqual(state.adminFunctionBroadGrants, [], 'Broad execute on private functions');
    assert.deepEqual(state.adminUnexpectedObjects, [], 'Unexpected private objects');
    if (expected?.runtime) {
      assert.equal(state.runtimePrivateSchemaUsage, expected.runtime.privateSchemaUsage);
      assert.equal(state.runtimePrivateSchemaCreate, expected.runtime.privateSchemaCreate);
      assert.deepEqual(normalizeRuntimeInsertColumns(state.runtimePrivileges, state.businessCatalog),
        normalizeRuntimeInsertColumns(expected.runtime.grants, expected.businessCatalog));
      assert.deepEqual(
        normalizeRuntimePrivatePrivileges(normalizeRuntimeInsertColumns(state.runtimePrivatePrivileges, state.adminCatalog)),
        normalizeRuntimePrivatePrivileges(normalizeRuntimeInsertColumns(expected.runtime.privatePrivileges, expected.adminCatalog)),
      );
    } else {
      assert.equal(state.runtimePrivateSchemaUsage, false);
      assert.equal(state.runtimePrivateSchemaCreate, false);
      assert.deepEqual(normalizeRuntimeInsertColumns(state.runtimePrivileges, state.businessCatalog),
        businessTables.map(name => ({
          name, select: true, insert: false, update: false, delete: false,
          updateColumns: [], insertColumns: [],
        })));
      assert.deepEqual(state.runtimePrivatePrivileges, []);
    }
    assert.deepEqual(state.extraRuntimeGrants, []);
    if (expectedTables.includes('customers')) assert.deepEqual(state.dangerousBusinessGrants, [], 'Dangerous runtime business privileges');
    assert.deepEqual(state.privateGrants, []);
    assert.deepEqual(state.dataApiExposure, []);
    assert.equal(state.broadBusinessGrants.length, 0);
    assert.deepEqual(state.businessEffectiveGrants, ['anon', 'authenticated', 'service_role'].flatMap(rolname =>
      expectedTables.map(name => ({ rolname, name, allowed: false }))));
  } else {
    assert.deepEqual(state.runtimeRoles, []);
  }
  if (securityApplied) {
    assert.equal(state.broadGrants.length, 0);
    assert.deepEqual(state.effectiveGrants.map(row => row.rolname).sort((a, b) => a.localeCompare(b)), ['anon', 'authenticated', 'service_role']);
    assert.equal(state.effectiveGrants.some(row => row.allowed), false);
  }
  return { history, location: `${table.schema}.organizations`, rls: table.rls, forceRls: table.force_rls,
    owner: table.owner, policies: state.policies.length, securityApplied, authFoundationApplied, runtimeApplied, transitional };
}

export async function inspectCatalog(tx, creatorContract = 'dev') {
      const creator = resolveCreatorContract(creatorContract);
      assert.ok(creator?.verified, 'Migration creator contract unverified');
      const [server] = await tx`SELECT current_setting('server_version_num')::int AS version`;
      const tablePrivileges = server.version >= 170000
        ? 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN'
        : 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER';

      const [historyTable] = await tx`SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS present`;
      const history = historyTable.present ? await tx`SELECT version FROM supabase_migrations.schema_migrations ORDER BY version` : [];
      const [appSchema] = await tx`SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='app') AS present`;
      const tables = await tx`SELECT n.nspname AS schema, pg_get_userbyid(c.relowner) AS owner,
        c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relname = 'organizations' AND c.relkind IN ('r','p')`;
      const [schema] = await tx`SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='app_private') AS present`;
      const [adminSchema] = await tx`SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='private') AS present`;
      const [realtimeAuthSchema] = await tx`SELECT EXISTS(SELECT 1 FROM pg_namespace WHERE nspname='realtime_auth') AS present`;
      const policies = await tx`SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
        FROM pg_policies WHERE schemaname IN ('public','app_private','app')
        AND tablename = ANY(${inspectedBusinessTables}::text[]) ORDER BY tablename, policyname`;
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
         has_table_privilege(r.oid,${organizationRelation},${tablePrivileges}) OR
         has_any_column_privilege(r.oid,${organizationRelation},'SELECT,INSERT,UPDATE,REFERENCES')) AS allowed
        FROM pg_roles r WHERE r.rolname IN ('anon','authenticated','service_role')` : [];
      const runtimeRoles = await tx`SELECT rolname, rolsuper, rolbypassrls, rolcreatedb,
        rolcreaterole, rolreplication, rolinherit FROM pg_roles WHERE rolname='gymtrack_runtime'`;
      const [migrationCreator] = await tx`SELECT current_user AS "currentUser", session_user AS "sessionUser",
        r.rolname, r.rolsuper, r.rolcreaterole, (${server.version} / 10000)::int AS "serverMajor"
        FROM pg_roles r WHERE r.rolname=current_user`;
      const businessTableRows = await tx`SELECT c.relname AS name, n.nspname AS schema,
        pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls
        FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname IN ('public','app','app_private') AND c.relname = ANY(${inspectedBusinessTables}::text[])
        AND c.relkind IN ('r','p') ORDER BY c.relname`;
      const invalidConstraints = await tx`SELECT conname FROM pg_constraint
        WHERE conrelid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='app' AND c.relname = ANY(${inspectedBusinessTables}::text[])) AND NOT convalidated`;
      const invalidIndexes = await tx`SELECT indexrelid FROM pg_index
        WHERE indrelid IN (SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='app' AND c.relname = ANY(${inspectedBusinessTables}::text[])) AND (NOT indisvalid OR NOT indisready)`;
      const businessCatalog = {
        columns: await tx`SELECT c.relname AS name, a.attnum AS position, a.attname AS column,
          format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull AS required,
          pg_get_expr(d.adbin,d.adrelid) AS default FROM pg_attribute a
          JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
          LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
          WHERE n.nspname='app' AND c.relname = ANY(${inspectedBusinessTables}::text[])
          AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum`,
        constraints: await tx`SELECT c.relname AS name, p.conname AS constraint_name,
          pg_get_constraintdef(p.oid) AS definition FROM pg_constraint p
          JOIN pg_class c ON c.oid=p.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='app' AND c.relname = ANY(${inspectedBusinessTables}::text[])
          ORDER BY c.relname,p.conname`,
        indexes: await tx`SELECT c.relname AS name, i.relname AS index_name,
          pg_get_indexdef(p.indexrelid) AS definition FROM pg_index p
          JOIN pg_class c ON c.oid=p.indrelid JOIN pg_class i ON i.oid=p.indexrelid
          JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='app' AND c.relname = ANY(${inspectedBusinessTables}::text[])
          ORDER BY c.relname,i.relname`,
      };
      const adminCatalog = {
        tables: await tx`SELECT c.relname AS name, n.nspname AS schema, pg_get_userbyid(c.relowner) AS owner,
          c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='private' AND c.relkind IN ('r','p') ORDER BY c.relname`,
        columns: await tx`SELECT c.relname AS name, a.attnum AS position, a.attname AS column,
          format_type(a.atttypid,a.atttypmod) AS type, a.attnotnull AS required,
          pg_get_expr(d.adbin,d.adrelid) AS default FROM pg_attribute a
          JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
          LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
          WHERE n.nspname='private' AND c.relkind IN ('r','p')
          AND a.attnum>0 AND NOT a.attisdropped ORDER BY c.relname,a.attnum`,
        constraints: await tx`SELECT c.relname AS name, p.conname AS constraint_name,
          pg_get_constraintdef(p.oid) AS definition FROM pg_constraint p
          JOIN pg_class c ON c.oid=p.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='private' ORDER BY c.relname,p.conname`,
        indexes: await tx`SELECT c.relname AS name, i.relname AS index_name,
          pg_get_indexdef(p.indexrelid) AS definition FROM pg_index p
          JOIN pg_class c ON c.oid=p.indrelid JOIN pg_class i ON i.oid=p.indexrelid
          JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='private' ORDER BY c.relname,i.relname`,
        functions: await tx`SELECT p.proname AS name,
          pg_get_function_identity_arguments(p.oid) AS arguments,
          pg_get_function_result(p.oid) AS returns,
          p.prosrc AS source,
          l.lanname AS language,
          p.prosecdef AS security_definer,
          p.proconfig AS configuration,
          (pg_get_userbyid(p.proowner) = 'gymtrack_runtime') AS runtime_owned,
          has_function_privilege('gymtrack_runtime',p.oid,'EXECUTE') AS runtime_execute
          FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          JOIN pg_language l ON l.oid=p.prolang
          WHERE n.nspname='private' ORDER BY p.proname, arguments`,
        triggers: await tx`SELECT n.nspname AS schema, c.relname AS table,
          t.tgname AS name, p.proname AS function,
          (t.tgtype & 2) <> 0 AS before,
          (t.tgtype & 1) <> 0 AS row_level,
          (t.tgtype & 4) <> 0 AS on_insert,
          t.tgenabled AS enabled,
          pg_get_triggerdef(t.oid) AS definition
          FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
          JOIN pg_namespace n ON n.oid=c.relnamespace
          JOIN pg_proc p ON p.oid=t.tgfoid
          WHERE n.nspname IN ('app', 'private')
          AND p.pronamespace = (SELECT oid FROM pg_namespace WHERE nspname='private')
          AND NOT t.tgisinternal
          ORDER BY t.tgname`,
        policies: await tx`SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
          FROM pg_policies WHERE schemaname='private' ORDER BY tablename, policyname`,
      };
      const extras = {};
      if (runtimeRoles.length) {
        if (history.some(row => row.version === '20261229160000')) {
          const [archiveRole] = await tx`SELECT r.rolname, r.rolsuper, r.rolbypassrls,
            r.rolcreatedb, r.rolcreaterole, r.rolreplication, r.rolinherit,
            has_schema_privilege(r.oid,'private','USAGE') AS private_usage,
            has_schema_privilege(r.oid,'private','CREATE') AS private_create,
            has_schema_privilege(r.oid,'app','USAGE') AS app_usage,
            has_table_privilege(r.oid,lease_table.oid,'SELECT') AS lease_select,
            has_table_privilege(r.oid,lease_table.oid,'INSERT') AS lease_insert,
            has_table_privilege(r.oid,lease_table.oid,'UPDATE') AS lease_update,
            has_table_privilege(r.oid,lease_table.oid,'DELETE') AS lease_delete,
            has_table_privilege(r.oid,work_table.oid,'SELECT') AS work_select,
            has_table_privilege(r.oid,digests_table.oid,'SELECT') AS digests_select,
            has_table_privilege(r.oid,customers_table.oid,'SELECT') AS customers_select,
            has_table_privilege(r.oid,platform_notifications_table.oid,'SELECT') AS platform_notifications_select,
            EXISTS (
              SELECT 1 FROM pg_auth_members am
              JOIN pg_roles granted ON granted.oid = am.roleid
              JOIN pg_roles member ON member.oid = am.member
              WHERE member.rolname = 'gymtrack_archive' OR (
                granted.rolname = 'gymtrack_archive' AND NOT (
                  member.rolname IN ('postgres', 'gymtrack_migrator')
                  AND (to_jsonb(am)->>'admin_option')::boolean
                  AND NOT (to_jsonb(am)->>'inherit_option')::boolean
                  AND NOT (to_jsonb(am)->>'set_option')::boolean
                )
              )
            ) AS memberships
            FROM pg_roles r
            LEFT JOIN pg_class lease_table ON lease_table.relname = 'member_auto_archive_lease'
              AND lease_table.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'private')
            LEFT JOIN pg_class work_table ON work_table.relname = 'member_auto_archive_work'
              AND work_table.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'private')
            LEFT JOIN pg_class digests_table ON digests_table.relname = 'member_auto_archive_digests'
              AND digests_table.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'private')
            LEFT JOIN pg_class customers_table ON customers_table.relname = 'customers'
              AND customers_table.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'app')
            LEFT JOIN pg_class platform_notifications_table ON platform_notifications_table.relname = 'platform_notifications'
              AND platform_notifications_table.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'private')
            WHERE r.rolname = 'gymtrack_archive'`;
          extras.archiveRole = archiveRole ?? null;
        }
        extras.roleMemberships = await tx`SELECT granted.rolname AS role,
          member.rolname AS member, grantor.rolname AS grantor,
          (to_jsonb(m)->>'admin_option')::boolean AS admin_option,
          (to_jsonb(m)->>'inherit_option')::boolean AS inherit_option,
          (to_jsonb(m)->>'set_option')::boolean AS set_option
          FROM pg_auth_members m
          JOIN pg_roles granted ON granted.oid=m.roleid
          JOIN pg_roles member ON member.oid=m.member
          JOIN pg_roles grantor ON grantor.oid=m.grantor
          WHERE granted.rolname='gymtrack_runtime' OR member.rolname='gymtrack_runtime'
          ORDER BY granted.rolname, member.rolname, grantor.rolname`;
        const [schemaPrivileges] = await tx`SELECT
          has_schema_privilege('gymtrack_runtime','app','USAGE') AS usage,
          has_schema_privilege('gymtrack_runtime','app','CREATE') AS create,
          has_schema_privilege('gymtrack_runtime','app_private','USAGE') AS private_usage,
          has_schema_privilege('gymtrack_runtime','app_private','CREATE') AS private_create`;
        extras.runtimeSchemaUsage = schemaPrivileges.usage;
        extras.runtimeSchemaCreate = schemaPrivileges.create;
        extras.runtimePrivateUsage = schemaPrivileges.private_usage;
        extras.runtimePrivateCreate = schemaPrivileges.private_create;
        const [adminSchemaPrivileges] = await tx`SELECT
          CASE WHEN EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='private')
            THEN has_schema_privilege('gymtrack_runtime','private','USAGE') ELSE false END AS private_schema_usage,
          CASE WHEN EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='private')
            THEN has_schema_privilege('gymtrack_runtime','private','CREATE') ELSE false END AS private_schema_create`;
        extras.runtimePrivateSchemaUsage = adminSchemaPrivileges.private_schema_usage;
        extras.runtimePrivateSchemaCreate = adminSchemaPrivileges.private_schema_create;
        extras.runtimePrivileges = await tx`SELECT c.relname AS name,
          has_table_privilege('gymtrack_runtime',c.oid,'SELECT') AS select,
          has_table_privilege('gymtrack_runtime',c.oid,'INSERT') AS insert,
          has_table_privilege('gymtrack_runtime',c.oid,'UPDATE') AS update,
          has_table_privilege('gymtrack_runtime',c.oid,'DELETE') AS delete,
          COALESCE((SELECT array_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a
            WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
            AND has_column_privilege('gymtrack_runtime',c.oid,a.attnum,'INSERT')), ARRAY[]::text[]) AS "insertColumns",
          COALESCE((SELECT array_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a
            WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
            AND has_column_privilege('gymtrack_runtime',c.oid,a.attnum,'UPDATE')), ARRAY[]::text[]) AS "updateColumns"
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='app' AND c.relname = ANY(${inspectedBusinessTables}::text[]) ORDER BY c.relname`;
        extras.runtimePrivatePrivileges = await tx`SELECT c.relname AS name,
          has_table_privilege('gymtrack_runtime',c.oid,'SELECT') AS select,
          has_table_privilege('gymtrack_runtime',c.oid,'INSERT') AS insert,
          has_table_privilege('gymtrack_runtime',c.oid,'UPDATE') AS update,
          has_table_privilege('gymtrack_runtime',c.oid,'DELETE') AS delete,
          COALESCE((SELECT array_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a
            WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
            AND has_column_privilege('gymtrack_runtime',c.oid,a.attnum,'INSERT')), ARRAY[]::text[]) AS "insertColumns",
          COALESCE((SELECT array_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a
            WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
            AND has_column_privilege('gymtrack_runtime',c.oid,a.attnum,'UPDATE')), ARRAY[]::text[]) AS "updateColumns"
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='private' AND c.relkind IN ('r','p') ORDER BY c.relname`;
        // Broad roles must have no direct access to the Admin Lite private
        // schema, tables, columns or functions. gymtrack_runtime's exact
        // private privileges are checked separately above.
        extras.adminSchemaBroadGrants = await tx`SELECT a.privilege_type FROM pg_namespace n
          CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a
          WHERE n.nspname='private' AND (a.grantee=0 OR a.grantee IN
            (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')))`;
        extras.adminTableBroadGrants = await tx`SELECT c.relname, a.privilege_type FROM pg_class c
          JOIN pg_namespace n ON n.oid=c.relnamespace
          CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
          WHERE n.nspname='private' AND (a.grantee=0 OR a.grantee IN
            (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')))
          UNION ALL SELECT c.relname, a.privilege_type FROM pg_attribute at JOIN pg_class c ON c.oid=at.attrelid
          JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL aclexplode(at.attacl) a
          WHERE n.nspname='private' AND (a.grantee=0 OR a.grantee IN
            (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')))`;
        extras.adminFunctionBroadGrants = await tx`SELECT p.proname FROM pg_proc p
          JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='private'
          AND (has_function_privilege('anon',p.oid,'EXECUTE')
            OR has_function_privilege('authenticated',p.oid,'EXECUTE')
            OR has_function_privilege('service_role',p.oid,'EXECUTE'))`;
        extras.adminUnexpectedObjects = await tx`SELECT c.relname, c.relkind FROM pg_class c
          JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='private'
          AND c.relkind IN ('S','v','m','f')
          UNION ALL SELECT p.proname, 'f' FROM pg_proc p
          JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='private'
          AND NOT (p.proname IN (
            'require_provisioning_owner_organization',
            'require_immutable_provisioning_anchor',
            'sync_membership_payment_snapshot',
            'validate_period_settlement',
            'apply_payment_reversal',
            'reject_financial_history_mutation',
            'validate_membership_period'
          )
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.prorettype = 'trigger'::regtype)
          AND NOT (p.proname = 'credential_gate_allows_business_access'
            AND p.pronargs = 0 AND p.prorettype = 'boolean'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261024000000')}
            AND p.proname = 'credential_onboarding_organization_status'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.pronargdefaults = 0
            AND p.prorettype = 'text'::regtype AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (p.proname = 'credential_owner_eligibility'
            AND p.pronargs = 2
            AND pg_get_function_identity_arguments(p.oid) = 'p_auth_user_id uuid, p_organization_id uuid'
            AND p.prorettype = 'text'::regtype AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261020010000')}
            AND p.proname = 'owner_first_site'
            AND pg_get_function_identity_arguments(p.oid) = 'p_generation integer, p_issued_at bigint, p_name text, p_timezone text'
            AND p.pronargs = 4 AND p.pronargdefaults = 2
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261122185855')}
            AND p.proname = 'owner_save_site'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_site_id uuid, p_name text, p_timezone text'
            AND p.pronargs = 4 AND p.pronargdefaults = 0
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261020020000')}
            AND p.proname = 'legacy_invitation_account_eligible'
            AND pg_get_function_identity_arguments(p.oid) = 'p_token_hash text, p_email text'
            AND p.pronargs = 2 AND p.pronargdefaults = 0
            AND p.prorettype = 'boolean'::regtype AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261023020000')}
            AND p.proname = 'credential_membership_eligibility'
            AND pg_get_function_identity_arguments(p.oid) = 'p_auth_user_id uuid, p_organization_id uuid'
            AND p.pronargs = 2 AND p.prorettype = 'text'::regtype AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261218193644')}
            AND p.proname IN (
              'sync_announcement_realtime_channels',
              'send_site_assignment_announcement_hint',
              'send_announcement_hint',
              'send_announcement_site_hints'
            )
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261223235800')}
            AND p.proname = 'send_announcement_target_hints'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261023020001')}
            AND p.proname = 'staff_email_has_membership'
            AND pg_get_function_identity_arguments(p.oid) = 'p_email text'
            AND p.pronargs = 1 AND p.prorettype = 'boolean'::regtype AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261213211634')}
            AND p.proname = 'can_insert_payment'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_membership_period_id uuid, p_collected_site_id uuid, p_recorded_by_auth_user_id uuid, p_received_at timestamp with time zone, p_backdate_reason text'
            AND p.pronargs = 6 AND p.pronargdefaults = 0
            AND p.prorettype = 'boolean'::regtype AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261213211634')}
            AND p.proname = 'can_insert_period_settlement'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_membership_period_id uuid'
            AND p.pronargs = 2 AND p.pronargdefaults = 0
            AND p.prorettype = 'boolean'::regtype AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261219115146')}
            AND p.proname = 'payment_ledger_first_page'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_limit integer'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND NOT p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog','plan_cache_mode=force_generic_plan'])
          AND NOT (${history.some(row => row.version === '20261221225005')}
            AND p.proname = 'actor_is_platform_admin'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND NOT p.proretset
            AND p.prorettype = 'boolean'::regtype AND NOT p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261222105715')}
            AND p.proname IN (
              'actor_member_organization_ids',
              'actor_operational_organization_ids',
              'actor_owner_organization_ids',
              'actor_manager_organization_ids',
              'actor_manager_site_ids',
              'actor_visible_organization_ids',
              'actor_visible_owner_organization_ids',
              'actor_visible_assigned_site_ids'
            )
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND NOT p.proretset
            AND p.prorettype = 'uuid[]'::regtype AND NOT p.prosecdef AND p.provolatile = 's'
            AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261223235800')}
            AND p.proname IN ('actor_custom_role_ids', 'actor_staff_membership_ids')
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND NOT p.proretset
            AND p.prorettype = 'uuid[]'::regtype AND NOT p.prosecdef AND p.provolatile = 's'
            AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261222105715')}
            AND p.proname IN ('actor_permission_organization_ids', 'actor_permission_site_ids')
            AND pg_get_function_identity_arguments(p.oid) = 'p_permissions text[]'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'uuid[]'::regtype AND NOT p.prosecdef AND p.provolatile = 's'
            AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog','plan_cache_mode=force_generic_plan'])
          AND NOT (${history.some(row => row.version === '20261217150000')}
            AND p.proname = 'bootstrap_identity_read'
            AND pg_get_function_identity_arguments(p.oid) = 'p_auth_user_id uuid, p_statement_timeout_ms integer, p_lock_timeout_ms integer'
            AND p.pronargs = 3 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND NOT p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261227112300')}
            AND p.proname = 'bootstrap_session_read'
            AND pg_get_function_identity_arguments(p.oid) = 'p_auth_user_id uuid, p_session_id uuid, p_statement_timeout_ms integer, p_lock_timeout_ms integer'
            AND p.pronargs = 4 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND NOT p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261227112300')}
            AND p.proname = 'session_is_active'
            AND pg_get_function_identity_arguments(p.oid) = 'p_session_id uuid'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'boolean'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261227133956')}
            AND p.proname = 'session_deadlines'
            AND pg_get_function_identity_arguments(p.oid) = 'p_session_id uuid'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261227112300')}
            AND p.proname = 'renew_session_activity'
            AND pg_get_function_identity_arguments(p.oid) = 'p_session_id uuid'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261218193644')}
            AND p.proname IN (
              'sync_announcement_realtime_channels',
              'send_site_assignment_announcement_hint',
              'send_announcement_hint',
              'send_announcement_site_hints'
            )
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261219090000')}
            AND p.proname IN (
              'dashboard_cash_apply_payment',
              'dashboard_cash_apply_reversal',
              'dashboard_cash_initialize_site',
              'dashboard_cash_rebuild_site_timezone'
            )
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261231093000')}
            AND p.proname = 'assign_organization_fee_slot'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261231133000')}
            AND ((p.proname IN ('assign_payment_receipts','attach_receipt_period') AND p.prosecdef)
              OR (p.proname = 'guard_payment_receipt' AND NOT p.prosecdef))
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND NOT has_function_privilege('gymtrack_runtime',p.oid,'EXECUTE')
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261231113000')}
            AND p.proname IN ('check_member_fee_payment', 'cancel_member_fee_payment')
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261231053000')}
            AND p.proname IN ('check_member_insurance_payment', 'cancel_member_insurance_payment')
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261227230805')}
            AND p.proname = 'assign_member_code'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261228005500')}
            AND p.proname = 'assign_audit_member_code'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228005500')}
            AND p.proname = 'erase_member_history_values'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_member_id uuid'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'integer'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228014000')}
            AND (p.proname, pg_get_function_identity_arguments(p.oid)) IN (
              ('search_words', 'value text'),
              ('search_key', 'words text'),
              ('member_search_words', 'first_name text, last_name text'),
              ('member_search_key', 'first_name text, last_name text')
            )
            AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'text'::regtype AND NOT p.prosecdef
            AND p.provolatile = 'i' AND p.proparallel = 's'
            AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228024000')}
            AND p.proname = 'move_member_site'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_member_id uuid, p_from_site_id uuid, p_to_site_id uuid'
            AND p.pronargs = 4 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20270101020500')}
            AND p.pronargdefaults=0 AND NOT p.proretset AND p.prosecdef
            AND COALESCE(p.proconfig,ARRAY[]::text[])=ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_archive',p.oid,'EXECUTE')
            AND (
              (p.provolatile='s' AND p.prorettype='jsonb'::regtype AND has_function_privilege('gymtrack_runtime',p.oid,'EXECUTE')
                AND (p.proname,pg_get_function_identity_arguments(p.oid)) IN (
                  ('list_staff_schedule_history','p_org uuid, p_site uuid, p_person uuid, p_series uuid, p_from date, p_until date'),
                  ('cash_shift_reminders','p_org uuid')))
              OR (p.proname='refresh_cash_shift_reminders' AND p.pronargs=0 AND p.provolatile='v' AND p.prorettype='trigger'::regtype
                AND NOT has_function_privilege('gymtrack_runtime',p.oid,'EXECUTE'))
            ))
          AND NOT (${history.some(row => row.version === '20270101015000')}
            AND p.pronargdefaults=0 AND NOT p.proretset
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_archive',p.oid,'EXECUTE')
            AND (
              (p.prosecdef AND has_function_privilege('gymtrack_runtime',p.oid,'EXECUTE') AND (
                (p.proname='list_staff_schedule_requests' AND p.provolatile='s' AND p.prorettype='jsonb'::regtype
                  AND pg_get_function_identity_arguments(p.oid)='p_org uuid')
                OR (p.provolatile='v' AND p.prorettype='text'::regtype AND (p.proname,pg_get_function_identity_arguments(p.oid)) IN (
                  ('propose_staff_schedule_request','p_org uuid, p_id uuid, p_kind text, p_site uuid, p_series uuid, p_day date, p_recipient uuid, p_start time without time zone, p_end time without time zone, p_target_site uuid, p_target_series uuid, p_target_day date, p_reason text'),
                  ('respond_staff_schedule_request','p_org uuid, p_id uuid, p_action text'),
                  ('change_own_staff_schedule_shift','p_org uuid, p_site uuid, p_series uuid, p_day date, p_start time without time zone, p_end time without time zone, p_future boolean, p_remove boolean')))
              ))
              OR (NOT has_function_privilege('gymtrack_runtime',p.oid,'EXECUTE') AND (
                (p.proname='bump_schedule_revision' AND NOT p.prosecdef AND p.provolatile='v' AND p.pronargs=0 AND p.prorettype='trigger'::regtype)
                OR (p.proname='may_change_own_schedule' AND p.prosecdef AND p.provolatile='s' AND p.prorettype='boolean'::regtype
                  AND pg_get_function_identity_arguments(p.oid)='p_org uuid, p_site uuid, p_staff uuid')
                OR (NOT p.prosecdef AND p.provolatile='s' AND p.prorettype='boolean'::regtype AND (p.proname,pg_get_function_identity_arguments(p.oid)) IN (
                  ('schedule_staff_at_site','p_org uuid, p_staff uuid, p_site uuid'),
                  ('schedule_slice_valid','p_from timestamp with time zone, p_until timestamp with time zone, p_zone text')))
                OR (p.proname='schedule_occurrence' AND NOT p.prosecdef AND p.provolatile='s' AND p.prorettype='jsonb'::regtype
                  AND pg_get_function_identity_arguments(p.oid)='p_org uuid, p_site uuid, p_series uuid, p_day date')
                OR (p.proname='schedule_add_slice' AND NOT p.prosecdef AND p.provolatile='v' AND p.prorettype='void'::regtype
                  AND pg_get_function_identity_arguments(p.oid)='p_org uuid, p_site uuid, p_staff uuid, p_from timestamp with time zone, p_until timestamp with time zone, p_zone text')
                OR (p.proname='schedule_notify_direct_change' AND NOT p.prosecdef AND p.provolatile='v' AND p.prorettype='integer'::regtype
                  AND pg_get_function_identity_arguments(p.oid)='p_org uuid, p_site uuid, p_staff uuid, p_day date, p_message text, p_key uuid')
              ))
            ))
          AND NOT (${history.some(row => row.version === '20261231205100')}
            AND p.proname = 'may_edit_staff_schedule'
            AND pg_get_function_identity_arguments(p.oid) = 'p_org uuid, p_site uuid'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'boolean'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231205100')}
            AND p.proname = 'change_staff_schedule_shift'
            AND pg_get_function_identity_arguments(p.oid) = 'p_org uuid, p_site uuid, p_series uuid, p_day date, p_start time without time zone, p_end time without time zone, p_future boolean, p_remove boolean'
            AND p.pronargs = 8 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'text'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231205100')}
            AND p.proname = 'copy_staff_schedule_week'
            AND pg_get_function_identity_arguments(p.oid) = 'p_org uuid, p_site uuid, p_monday date'
            AND p.pronargs = 3 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'integer'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231205100')}
            AND p.proname = 'set_schedule_enabled'
            AND pg_get_function_identity_arguments(p.oid) = 'p_org uuid, p_enabled boolean'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'boolean'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231205100')}
            AND p.proname = 'create_staff_schedule_shift'
            AND pg_get_function_identity_arguments(p.oid) = 'p_org uuid, p_site uuid, p_staff uuid, p_id uuid, p_day date, p_start time without time zone, p_end time without time zone, p_weekly boolean'
            AND p.pronargs = 8 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'text'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231205100')}
            AND p.proname = 'read_staff_schedule_week'
            AND pg_get_function_identity_arguments(p.oid) = 'p_org uuid, p_site uuid, p_monday date'
            AND p.pronargs = 3 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231232600')}
            AND p.proname = 'close_pending_member_answer'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261231232600')}
            AND p.proname = 'record_member_answer'
            AND pg_get_function_identity_arguments(p.oid) = 'p_org uuid, p_member uuid, p_id uuid, p_answer text, p_reason text, p_note text, p_confirm boolean, p_archive boolean'
            AND p.pronargs = 8 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'text'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231232600')}
            AND p.proname = 'resolve_member_answer'
            AND pg_get_function_identity_arguments(p.oid) = 'p_org uuid, p_member uuid, p_answer_id uuid, p_archive boolean, p_confirm boolean'
            AND p.pronargs = 5 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'text'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231153000')}
            AND p.proname = 'find_payment_receipts'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_number bigint, p_member_id uuid, p_before bigint, p_limit integer'
            AND p.pronargs = 5 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261228024000')}
            AND p.proname = 'payment_receipt_details'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_payment_ids uuid[]'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261228190000')}
            AND p.proname = 'enforce_owner_organization_update'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND NOT p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228131059')}
            AND p.proname = 'set_member_archived'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_member_id uuid, p_archived boolean, p_confirms_running_membership boolean'
            AND p.pronargs = 4 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'text'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261228125125')}
            AND p.proname = 'gym_subscription'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261228140000')}
            AND p.proname = 'admin_organization_usage_metrics'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_ids uuid[]'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261228150000')}
            AND p.proname = 'owner_gym_subscription'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261229231037')}
            AND p.proname IN ('owner_gym_subscription_payments', 'owner_gym_subscription_extensions')
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261228150000')}
            AND p.proname = 'sync_owner_subscription_reminder'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'integer'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261228160000')}
            AND p.proname = 'organization_member_limit'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'integer'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228160000')}
            AND p.proname = 'notify_owners_member_limit'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_event_key text, p_message text'
            AND p.pronargs = 3 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'integer'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228160000')}
            AND p.proname = 'sync_member_limit_after_change'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228160000')}
            AND p.proname = 'enforce_member_limit'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228160000')}
            AND p.proname = 'sync_member_limit_threshold'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'integer'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228160000')}
            AND p.proname = 'notify_owner_member_limit_reached'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_site_id uuid'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'text'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228160000')}
            AND p.proname = 'owner_archive_members_batch'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_member_ids uuid[]'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228170000')}
            AND p.proname = 'sync_customer_full_name'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND NOT p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228170000')}
            AND (p.proname, pg_get_function_identity_arguments(p.oid)) IN (
              ('member_search_words', 'full_name text, first_name text, last_name text'),
              ('member_search_key', 'full_name text, first_name text, last_name text')
            )
            AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'text'::regtype AND NOT p.prosecdef
            AND p.provolatile = 'i' AND p.proparallel = 's'
            AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229020000')}
            AND p.proname = 'member_duplicate_name_key'
            AND pg_get_function_identity_arguments(p.oid) = 'value text'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'text'::regtype AND NOT p.prosecdef
            AND p.provolatile = 'i' AND p.proparallel = 's'
            AND p.prolang = (SELECT oid FROM pg_language WHERE lanname = 'sql')
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229020000')}
            AND p.proname = 'purge_expired_member_import_drafts'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'integer'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229040000')}
            AND p.proname = 'purge_expired_member_import_rows'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'integer'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228123118')}
            AND p.proname = 'add_staff_notification'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_staff_membership_ids uuid[], p_site_id uuid, p_event_key text, p_message text, p_link text'
            AND p.pronargs = 6 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'integer'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261228123118')}
            AND p.proname = 'add_platform_notification'
            AND pg_get_function_identity_arguments(p.oid) = 'p_event_key text, p_message text, p_link text'
            AND p.pronargs = 3 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'integer'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261228113000')}
            AND p.proname = 'sync_membership_period_origin'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261228113000')}
            AND p.proname = 'cancel_unpaid_membership'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_membership_id uuid, p_cancel_reason text'
            AND p.pronargs = 3 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261219090000')}
            AND p.proname = 'rebuild_dashboard_cash_site'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_site_id uuid'
            AND p.pronargs = 2 AND p.prorettype = 'void'::regtype
            AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261023020001')}
            AND p.proname = 'lock_staff_credential_operation_reference'
            AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND NOT p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=pg_catalog'])
          AND NOT (${history.some(row => row.version === '20261229030000')}
            AND (p.proname, pg_get_function_identity_arguments(p.oid)) IN (
              ('closure_actor_allowed', 'p_organization_id uuid, p_site_id uuid'),
              ('closure_shifted_date', 'p_organization_id uuid, p_membership_id uuid, p_base_date date')
            )
            AND p.pronargs = CASE WHEN p.proname = 'closure_actor_allowed' THEN 2 ELSE 3 END
            AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229030000')}
            AND p.proname = 'membership_shifted_dates'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_membership_id uuid, p_start_months integer, p_end_months integer'
            AND p.pronargs = 4 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229030000')}
            AND p.proname = 'site_closure_chain_plan'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_closure_id uuid, p_site_id uuid, p_starts date, p_ends date, p_root_ids uuid[]'
            AND p.pronargs = 6 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog', 'enable_nestloop=on', 'jit=off']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229030000')}
            AND p.proname = 'site_closure_candidate_rows'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_site_id uuid, p_starts date, p_ends date, p_closure_id uuid, p_limit integer, p_offset integer'
            AND p.pronargs = 7 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog', 'enable_nestloop=off', 'jit=off']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229030000')}
            AND p.proname = 'site_closure_message_check'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_membership_id uuid'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229030000')}
            AND p.proname = 'site_closure_preview'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_site_id uuid, p_starts date, p_ends date, p_limit integer, p_offset integer'
            AND p.pronargs = 6 AND p.pronargdefaults = 2 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229030000')}
            AND p.proname = 'site_closure_detail'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_closure_id uuid, p_limit integer, p_offset integer'
            AND p.pronargs = 4 AND p.pronargdefaults = 2 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229030000')}
            AND (p.proname, pg_get_function_identity_arguments(p.oid)) IN (
              ('create_site_closure', 'p_organization_id uuid, p_site_id uuid, p_starts date, p_ends date, p_reason text'),
              ('extend_site_closure', 'p_organization_id uuid, p_closure_id uuid, p_membership_ids uuid[]'),
              ('undo_site_closure', 'p_organization_id uuid, p_closure_id uuid')
            )
            AND p.pronargdefaults = CASE WHEN p.proname = 'extend_site_closure' THEN 1 ELSE 0 END
            AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229210000')}
            AND p.prosecdef AND NOT p.proretset AND p.pronargdefaults = 0
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND (
              (p.proname IN ('activate_approval_trial', 'convert_approval_trial', 'schedule_trial_alerts')
                AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype AND p.provolatile = 'v'
                AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
                AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
              OR (p.proname = 'deliver_trial_alerts'
                AND p.pronargs = 0 AND p.prorettype = 'integer'::regtype AND p.provolatile = 'v'
                AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
                AND has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
              OR (p.proname = 'trial_conversion'
                AND pg_get_function_identity_arguments(p.oid) = 'p_id uuid'
                AND p.prorettype = 'date'::regtype AND p.provolatile = 's'
                AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
                AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))))
          AND NOT (${history.some(row => row.version === '20261229233000')}
            AND (p.proname, pg_get_function_identity_arguments(p.oid)) IN (
              ('record_imported_coverage', 'p_organization_id uuid, p_draft_id uuid, p_row_ids uuid[]'),
              ('correct_imported_coverage', 'p_organization_id uuid, p_membership_id uuid, p_expected_end_date date, p_end_date date')
            )
            AND p.pronargs = CASE WHEN p.proname = 'record_imported_coverage' THEN 3 ELSE 4 END
            AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = CASE WHEN p.proname = 'record_imported_coverage' THEN 'integer'::regtype ELSE 'jsonb'::regtype END
            AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229233000')}
            AND p.proname = 'guard_imported_membership'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.pronargdefaults = 0 AND p.prorettype = 'trigger'::regtype
            AND NOT p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229160000')}
            AND p.proname = 'reset_member_auto_archive_on_reactivation'
            AND pg_get_function_identity_arguments(p.oid) = ''
            AND p.pronargs = 0 AND p.pronargdefaults = 0 AND p.prorettype = 'trigger'::regtype
            AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229160000')}
            AND p.proname = 'claim_member_auto_archive_batch'
            AND pg_get_function_identity_arguments(p.oid) = 'p_limit integer'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229160000')}
            AND p.proname = 'write_member_auto_archive_notifications'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_ids uuid[], p_business_date date'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'integer'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229160000')}
            AND p.proname = 'apply_member_auto_archive_batch'
            AND pg_get_function_identity_arguments(p.oid) = 'p_decisions jsonb'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229160000')}
            AND p.proname = 'report_member_auto_archive_alert'
            AND pg_get_function_identity_arguments(p.oid) = 'p_kind text'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'integer'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229160000')}
            AND p.proname = 'requeue_member_auto_archive'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_customer_ids uuid[]'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND NOT p.proretset AND p.prorettype = 'integer'::regtype
            AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229160000')}
            AND p.proname = 'keep_member_from_auto_archive'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_customer_id uuid, p_kept_until date'
            AND p.pronargs = 3 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261229160000')}
            AND p.proname = 'member_auto_archive_upcoming'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_limit integer, p_after_at timestamp with time zone, p_after_id uuid'
            AND p.pronargs = 4 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230003000')}
            AND p.proname = 'import_undo_members'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_draft_id uuid, p_customer_ids uuid[]'
            AND p.pronargs = 3 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND NOT p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230003000')}
            AND p.proname = 'import_undo_preview'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_draft_id uuid, p_group text, p_after integer'
            AND p.pronargs = 4 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230003000')}
            AND p.proname = 'undo_member_import_group'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_draft_id uuid, p_after integer'
            AND p.pronargs = 3 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230013000')}
            AND p.proname = 'admin_gym_suspension'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid'
            AND p.pronargs = 1 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230023000')}
            AND p.proname = 'coverage_batch_members'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_member_ids uuid[]'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND NOT p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230023000')}
            AND p.proname = 'preview_coverage_batch'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_plan_id uuid, p_end_date date, p_member_ids uuid[]'
            AND p.pronargs = 4 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230023000')}
            AND p.proname = 'assign_coverage_batch'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_plan_id uuid, p_end_date date, p_member_ids uuid[]'
            AND p.pronargs = 4 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230033000')}
            AND p.proname = 'check_payment_lines'
            AND p.pronargs = 0 AND NOT p.proretset
            AND p.prorettype = 'trigger'::regtype AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230103000')}
            AND p.proname = 'record_payment_cash_movement'
            AND p.pronargs = 0 AND NOT p.proretset
            AND p.prorettype = 'trigger'::regtype AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230103000')}
            AND p.proname = 'record_payment_return'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_payment_id uuid, p_amount_minor bigint, p_staff_membership_id uuid, p_source text'
            AND p.pronargs = 5 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'jsonb'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230143000')}
            AND p.proname = 'payment_cash_position'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_payment_id uuid'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND NOT p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231183903')}
            AND p.pronargdefaults = 0 AND NOT p.proretset
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE')
            AND (
              (p.proname = 'link_cash_session_movement' AND p.pronargs = 0
                AND p.prorettype = 'trigger'::regtype AND p.prosecdef AND p.provolatile = 'v'
                AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
              OR (NOT p.prosecdef AND p.provolatile = 's'
                AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
                AND ((p.proname = 'cash_session_can_collect' AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_site_id uuid, p_actor uuid' AND p.prorettype = 'boolean'::regtype)
                  OR (p.proname = 'cash_session_result' AND pg_get_function_identity_arguments(p.oid) = 'p_session app.cash_sessions' AND p.prorettype = 'jsonb'::regtype)))
              OR (p.prosecdef AND p.provolatile = 'v' AND p.prorettype = 'jsonb'::regtype
                AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
                AND (p.proname, pg_get_function_identity_arguments(p.oid)) IN (
                  ('cash_session_current', 'p_organization_id uuid, p_site_id uuid'),
                  ('prepare_cash_opening', 'p_organization_id uuid, p_site_id uuid, p_amount_minor bigint'),
                  ('count_cash_session', 'p_organization_id uuid, p_session_id uuid, p_counted_minor bigint'),
                  ('note_cash_session_difference', 'p_organization_id uuid, p_session_id uuid, p_note text')))
            ))
          AND NOT (${history.some(row => row.version === '20261231184902')}
            AND p.pronargdefaults = 0 AND NOT p.proretset
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE')
            AND (
              (p.proname = 'invalidate_cash_return_authorizations' AND p.pronargs = 0
                AND p.prorettype = 'trigger'::regtype AND p.prosecdef AND p.provolatile = 'v'
                AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
              OR (NOT p.prosecdef AND p.provolatile = 's'
                AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
                AND ((p.proname = 'cash_session_is_owner' AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_actor uuid' AND p.prorettype = 'boolean'::regtype)
                  OR (p.proname = 'cash_session_balance' AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_session_id uuid' AND p.prorettype = 'bigint'::regtype)))
              OR (p.prosecdef AND p.provolatile = 'v' AND p.prorettype = 'jsonb'::regtype
                AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
                AND (p.proname, pg_get_function_identity_arguments(p.oid)) IN (
                  ('cash_session_adjustment', 'p_organization_id uuid, p_session_id uuid, p_request_id uuid, p_action text, p_giver_id uuid, p_amount_minor bigint, p_related_id uuid, p_reason text'),
                  ('cash_session_details', 'p_organization_id uuid, p_site_id uuid'),
                  ('authorize_cash_drawer_return', 'p_organization_id uuid, p_payment_id uuid, p_staff_id uuid, p_site_id uuid, p_amount_minor bigint, p_request_id uuid'),
                  ('confirm_cash_drawer_return', 'p_organization_id uuid, p_authorization_id uuid, p_opening_minor bigint'),
                  ('revoke_cash_drawer_return', 'p_organization_id uuid, p_authorization_id uuid'),
                  ('cash_drawer_return_list', 'p_organization_id uuid, p_site_id uuid')))
            ))
          AND NOT (${history.some(row => row.version === '20270101013700')}
            AND p.pronargdefaults = 0 AND NOT p.proretset
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE')
            AND (
              (p.proname = 'cash_closing_deadline' AND NOT p.prosecdef AND p.provolatile = 's'
                AND pg_get_function_identity_arguments(p.oid) = 'p_opened_at timestamp with time zone, p_zone text, p_time time without time zone'
                AND p.prorettype = 'timestamp with time zone'::regtype AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
              OR (p.proname IN ('revoke_ineligible_drawer_returns','cash_late_notice_on_payment') AND p.prosecdef AND p.provolatile = 'v' AND p.pronargs=0
                AND p.prorettype = 'trigger'::regtype AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
              OR (p.prosecdef AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE') AND (
                (p.proname = 'cash_late_notice_needed' AND p.provolatile = 's' AND p.prorettype = 'boolean'::regtype
                  AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid')
                OR (p.proname = 'payment_entered_late_cash' AND p.provolatile = 's' AND p.prorettype = 'boolean'::regtype
                  AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_payment_id uuid')
                OR (p.proname = 'sync_cash_late_notices' AND p.provolatile = 'v' AND p.prorettype = 'integer'::regtype
                  AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid')
                OR (p.proname = 'cash_late_overview' AND p.provolatile = 's' AND p.prorettype = 'jsonb'::regtype
                  AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_site_id uuid')
                OR (p.provolatile = 'v' AND p.prorettype = 'jsonb'::regtype
                  AND (p.proname,pg_get_function_identity_arguments(p.oid)) IN (
                    ('set_cash_closing_time','p_organization_id uuid, p_site_id uuid, p_time text'),
                    ('cash_exceptional_closing','p_organization_id uuid, p_session_id uuid, p_action text, p_amount bigint, p_reason text')))
              ))
            ))
          AND NOT (${history.some(row => row.version === '20270101012000')}
            AND p.pronargdefaults = 0 AND NOT p.proretset AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE')
            AND (
              (p.proname = 'cash_handover_difference_notice' AND p.pronargs = 0
                AND p.proretset = false AND p.prorettype = 'trigger'::regtype AND p.provolatile = 'v'
                AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
              OR (p.prorettype = 'jsonb'::regtype AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
                AND ((p.proname = 'cash_handover_list' AND p.provolatile = 's'
                  AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_site_id uuid, p_before uuid, p_status text, p_allow_other boolean')
                OR (p.proname = 'cash_handover_command' AND p.provolatile = 'v'
                  AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_session_id uuid, p_request_id uuid, p_round integer, p_action text, p_amount bigint, p_note text')))
            ))
          AND NOT (${history.some(row => row.version === '20270101050000')}
            AND p.proname = 'monthly_report_list'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_from date, p_until date, p_metrics text[], p_site_id uuid, p_item_id text, p_sources text[], p_offset integer, p_limit integer'
            AND p.pronargdefaults = 0 AND NOT p.proretset AND p.prosecdef AND p.provolatile = 's'
            AND p.prorettype = 'jsonb'::regtype
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20270101033000')}
            AND p.pronargdefaults = 0 AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE')
            AND (
              (p.proname = 'monthly_report' AND p.prosecdef AND NOT p.proretset AND p.prorettype = 'jsonb'::regtype
                AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_from date, p_until date'
                AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
              OR (NOT p.prosecdef AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE') AND (
                (p.proname = 'monthly_report_events' AND p.proretset AND p.prorettype = 'record'::regtype
                  AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_from date, p_until date, p_now timestamp with time zone')
                OR (p.proname = 'member_site_at' AND NOT p.proretset AND p.prorettype = 'uuid'::regtype
                  AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_customer_id uuid, p_current_site_id uuid, p_at timestamp with time zone')))
            ))
          AND NOT (${history.some(row => row.version === '20261231190617')}
            AND p.proname = 'lock_cash_session_organization' AND p.pronargs = 0
            AND p.prorettype = 'trigger'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230183000')}
            AND p.pronargdefaults = 0 AND NOT p.proretset AND p.provolatile = 'v'
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE')
            AND (
              (p.proname = 'track_prepared_member_import' AND p.pronargs = 0
                AND p.prorettype = 'trigger'::regtype AND p.prosecdef
                AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
                AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))
              OR (has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE') AND (
                ((p.proname, pg_get_function_identity_arguments(p.oid)) IN (
                    ('prepare_member_import', 'p_organization_id uuid, p_site_id uuid, p_rows jsonb, p_prepared_by_label text'),
                    ('prepared_member_import_page', 'p_organization_id uuid')
                  ) AND p.prorettype = 'jsonb'::regtype AND p.prosecdef
                  AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
                OR (p.proname = 'close_prepared_member_import'
                  AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_draft_id uuid, p_action text, p_actor_label text'
                  AND p.prorettype = 'text'::regtype AND p.prosecdef
                  AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
                OR (p.proname = 'insert_member_import_rows'
                  AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_draft_id uuid, p_rows jsonb'
                  AND p.prorettype = 'void'::regtype AND NOT p.prosecdef
                  AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog'])
                OR (p.proname = 'refresh_member_import_rows'
                  AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_draft_id uuid, p_row_ids uuid[]'
                  AND p.prorettype = 'void'::regtype AND NOT p.prosecdef
                  AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog','plan_cache_mode=force_custom_plan'])
              ))
            ))
          AND NOT (${history.some(row => row.version === '20261230163000')}
            AND p.proname = 'payment_corrections'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_payment_ids uuid[]'
            AND p.pronargs = 2 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND NOT p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog','plan_cache_mode=force_generic_plan']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230213000')}
            AND p.proname = 'record_changed_price_payment'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_payment_id uuid, p_period_id uuid, p_site_id uuid, p_original_minor bigint, p_changed_minor bigint, p_reason text'
            AND p.pronargs = 7 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'text'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231113000')}
            AND ((p.proname = 'record_fee_collection'
              AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_member_id uuid, p_site_id uuid, p_payment_id uuid, p_period_id uuid, p_pay_membership boolean, p_kind text, p_price_minor bigint, p_starts_on date, p_ends_on date, p_changed_minor bigint, p_reason text, p_fees jsonb, p_mode text'
              AND p.pronargs = 14 AND p.prorettype = 'text'::regtype AND p.provolatile = 'v')
              OR (p.proname = 'fee_candidates'
              AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_site_id uuid, p_member_id uuid, p_current_membership_id uuid'
              AND p.pronargs = 4 AND p.prorettype = 'jsonb'::regtype AND p.provolatile = 's'))
            AND p.pronargdefaults = 0 AND NOT p.proretset AND p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime',p.oid,'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive',p.oid,'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231073000')}
            AND p.proname = 'record_insurance_collection'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_member_id uuid, p_site_id uuid, p_payment_id uuid, p_period_id uuid, p_pay_membership boolean, p_kind text, p_price_minor bigint, p_starts_on date, p_ends_on date, p_changed_minor bigint, p_reason text'
            AND p.pronargs = 12 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'text'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231073100')}
            AND p.proname = 'can_read_standalone_payment'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_customer_id uuid, p_collected_site_id uuid'
            AND p.pronargs = 3 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'boolean'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261231013000')}
            AND p.proname = 'member_offers'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_site_id uuid, p_member_id uuid, p_new_membership_id uuid'
            AND p.pronargs = 4 AND p.pronargdefaults = 0 AND p.proretset
            AND p.prorettype = 'record'::regtype AND p.prosecdef AND p.provolatile = 's'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (${history.some(row => row.version === '20261230143000')}
            AND p.proname = 'link_payment_replacement'
            AND pg_get_function_identity_arguments(p.oid) = 'p_organization_id uuid, p_payment_id uuid, p_replacement_id uuid, p_held_minor bigint'
            AND p.pronargs = 4 AND p.pronargdefaults = 0 AND NOT p.proretset
            AND p.prorettype = 'text'::regtype AND p.prosecdef AND p.provolatile = 'v'
            AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
            AND has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE')
            AND NOT has_function_privilege('gymtrack_archive', p.oid, 'EXECUTE'))
          AND NOT (p.proname IN (
            'require_credential_gate_transition',
            'require_credential_intent_transition'
          ) AND p.pronargs = 0 AND p.prorettype = 'trigger'::regtype
            AND NOT p.prosecdef
            AND COALESCE(p.proconfig, ARRAY[]::text[]) @> ARRAY['search_path=pg_catalog'])`;
        const writePrivileges = tablePrivileges.replace('SELECT,', '');
        const dangerousPrivileges = tablePrivileges.replace('SELECT,INSERT,UPDATE,DELETE,', '');
        extras.dangerousBusinessGrants = await tx`SELECT c.relname FROM pg_class c
          JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='app' AND c.relname = ANY(${inspectedBusinessTables}::text[])
          AND (has_table_privilege('gymtrack_runtime',c.oid,${dangerousPrivileges})
            OR has_any_column_privilege('gymtrack_runtime',c.oid,'REFERENCES'))`;
        extras.runtimeGrants = await tx`SELECT c.relname AS name,
          has_table_privilege('gymtrack_runtime',c.oid,'SELECT') AS select,
          (has_table_privilege('gymtrack_runtime',c.oid,${writePrivileges}) OR
           has_any_column_privilege('gymtrack_runtime',c.oid,'INSERT,UPDATE,REFERENCES')) AS writes
          FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname='app' AND c.relname = ANY(${inspectedBusinessTables}::text[]) ORDER BY c.relname`;
        extras.extraRuntimeGrants = await tx`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE n.nspname IN ('app','app_private') AND c.relkind IN ('r','p','S','v','m')
          AND c.relname <> ALL(${inspectedBusinessTables}::text[]) AND
          CASE WHEN c.relkind='S' THEN has_sequence_privilege('gymtrack_runtime',c.oid,'USAGE,SELECT,UPDATE')
          ELSE has_table_privilege('gymtrack_runtime',c.oid,${tablePrivileges}) END
          UNION ALL SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
          WHERE n.nspname IN ('app','app_private') AND has_function_privilege('gymtrack_runtime',p.oid,'EXECUTE')`;
        extras.broadBusinessGrants = await tx`SELECT c.relname, a.privilege_type FROM pg_class c
          JOIN pg_namespace n ON n.oid=c.relnamespace
          CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
          WHERE n.nspname='app' AND c.relname = ANY(${inspectedBusinessTables}::text[]) AND (a.grantee=0 OR a.grantee IN
            (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')))
          UNION ALL SELECT c.relname, a.privilege_type FROM pg_attribute at JOIN pg_class c ON c.oid=at.attrelid
          JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL aclexplode(at.attacl) a
          WHERE n.nspname='app' AND c.relname = ANY(${inspectedBusinessTables}::text[]) AND (a.grantee=0 OR a.grantee IN
            (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role')))`;
        extras.businessEffectiveGrants = await tx`SELECT r.rolname, c.relname AS name,
          (has_table_privilege(r.oid,c.oid,${tablePrivileges}) OR
           has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')) AS allowed
          FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
          WHERE r.rolname IN ('anon','authenticated','service_role') AND n.nspname='app'
          AND c.relname = ANY(${inspectedBusinessTables}::text[]) ORDER BY r.rolname, c.relname`;
        extras.privateGrants = await tx`SELECT a.privilege_type FROM pg_namespace n
          CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a
          WHERE n.nspname='app_private' AND (a.grantee=0 OR a.grantee IN
            (SELECT oid FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','gymtrack_runtime')))`;
        // Per-role/database PostgREST overrides must not expose either schema.
        extras.dataApiExposure = await tx`SELECT config FROM pg_db_role_setting s,
          unnest(s.setconfig) config WHERE config LIKE 'pgrst.db_schemas=%'
          AND EXISTS (SELECT 1 FROM unnest(string_to_array(split_part(config,'=',2),',')) name
            WHERE trim(name) IN ('app','app_private','private','realtime_auth'))`;
        if (realtimeAuthSchema.present) {
          const [authenticatedSchema] = await tx`SELECT
            has_schema_privilege('authenticated','realtime_auth','USAGE') AS usage,
            has_schema_privilege('authenticated','realtime_auth','CREATE') AS create`;
          extras.realtimeAuthCatalog = {
            ...(history.some(row => row.version === '20261227133956') ? {
              sessionFunction: await tx`SELECT pg_get_functiondef(p.oid) AS definition
                FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname = 'realtime_auth' AND p.proname = 'current_session_active' AND p.pronargs = 0`,
              sessionPolicy: await tx`SELECT permissive, roles, cmd, qual, with_check FROM pg_policies
                WHERE schemaname='realtime' AND tablename='messages' AND policyname='session_expiry_authenticated_access'`,
            } : {}),
            tables: await tx`SELECT c.relname AS name, pg_get_userbyid(c.relowner) AS owner,
              c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls
              FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname='realtime_auth' AND c.relkind IN ('r','p') ORDER BY c.relname`,
            policies: await tx`SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
              FROM pg_policies WHERE schemaname='realtime_auth' ORDER BY tablename, policyname`,
            authenticatedSchema,
            authenticatedPrivileges: await tx`SELECT c.relname AS name,
              has_table_privilege('authenticated',c.oid,'SELECT') AS select,
              has_table_privilege('authenticated',c.oid,'INSERT') AS insert,
              has_table_privilege('authenticated',c.oid,'UPDATE') AS update,
              has_table_privilege('authenticated',c.oid,'DELETE') AS delete,
              COALESCE((SELECT array_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a
                WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
                AND has_column_privilege('authenticated',c.oid,a.attnum,'SELECT')), ARRAY[]::text[]) AS "selectColumns",
              COALESCE((SELECT array_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a
                WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
                AND has_column_privilege('authenticated',c.oid,a.attnum,'INSERT')), ARRAY[]::text[]) AS "insertColumns",
              COALESCE((SELECT array_agg(a.attname ORDER BY a.attnum) FROM pg_attribute a
                WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
                AND has_column_privilege('authenticated',c.oid,a.attnum,'UPDATE')), ARRAY[]::text[]) AS "updateColumns"
              FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname='realtime_auth' AND c.relkind IN ('r','p') ORDER BY c.relname`,
            deniedSchemaAccess: await tx`SELECT r.rolname AS role,
              has_schema_privilege(r.oid,'realtime_auth','USAGE') AS usage,
              has_schema_privilege(r.oid,'realtime_auth','CREATE') AS create
              FROM pg_roles r WHERE r.rolname IN ('anon','service_role','gymtrack_runtime') ORDER BY r.rolname`,
            deniedTableAccess: await tx`SELECT r.rolname AS role, c.relname AS name,
              (has_table_privilege(r.oid,c.oid,${tablePrivileges}) OR
               has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')) AS allowed
              FROM pg_roles r CROSS JOIN pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE r.rolname IN ('anon','service_role','gymtrack_runtime')
                AND n.nspname='realtime_auth' AND c.relkind IN ('r','p') ORDER BY r.rolname, c.relname`,
            publicGrants: await tx`SELECT 'schema' AS kind, 'realtime_auth' AS name, a.privilege_type
              FROM pg_namespace n CROSS JOIN LATERAL aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a
              WHERE n.nspname='realtime_auth' AND a.grantee=0
              UNION ALL SELECT 'table', c.relname, a.privilege_type
              FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
              CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
              WHERE n.nspname='realtime_auth' AND a.grantee=0
              UNION ALL SELECT 'column', c.relname, a.privilege_type
              FROM pg_attribute at JOIN pg_class c ON c.oid=at.attrelid
              JOIN pg_namespace n ON n.oid=c.relnamespace CROSS JOIN LATERAL aclexplode(at.attacl) a
              WHERE n.nspname='realtime_auth' AND a.grantee=0`,
            unexpectedObjects: await tx`SELECT c.relname AS name, c.relkind AS kind
              FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
              WHERE n.nspname='realtime_auth' AND c.relkind NOT IN ('r','p','i','I')
              UNION ALL SELECT p.proname, 'f' FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
              WHERE n.nspname='realtime_auth'
                AND NOT (${history.some(row => row.version === '20261227133956')}
                  AND p.proname = 'current_session_active' AND p.pronargs = 0 AND NOT p.proretset
                  AND p.prorettype = 'boolean'::regtype AND p.prosecdef AND p.provolatile = 's'
                  AND COALESCE(p.proconfig, ARRAY[]::text[]) = ARRAY['search_path=pg_catalog']
                  AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                  AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
                  AND NOT has_function_privilege('service_role', p.oid, 'EXECUTE')
                  AND NOT has_function_privilege('gymtrack_runtime', p.oid, 'EXECUTE'))`,
          };
        }
      }
      return { history, tables, appSchema: appSchema.present, privateSchema: schema.present,
        adminSchema: adminSchema.present, realtimeAuthSchema: realtimeAuthSchema.present, policies, broadGrants, effectiveGrants,
        businessTables: businessTableRows, invalidConstraints, invalidIndexes, runtimeRoles, migrationCreator,
        businessCatalog, adminCatalog, ...extras };
}

async function inspect(target) {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  const postgres = require('postgres').default ?? require('postgres');
  const sql = postgres(process.env.MIGRATION_DATABASE_URL, {
    ssl: 'require', prepare: false, max: 1, connect_timeout: 15, idle_timeout: 5, onnotice: () => {},
  });
  try {
    return await sql.begin('read only', tx => inspectCatalog(tx, target));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    // A staged cutover proves the prefix it installed, so the expected history
    // stops at the requested boundary. Invalid explicit boundaries fail here,
    // before target validation or any database session.
    const expectedVersions = migrationVersionsThrough(process.argv[3]);
    verifyLocalMigrations();
    const target = process.env.GYMTRACK_TARGET_ENV ?? 'dev';
    const contract = migrationCreatorContracts[target];
    assert.ok(contract?.verified, 'Migration creator contract unverified');
    verifyMigrationTarget(target);
    const proof = verifySnapshot(process.argv[2], await inspect(target), target, expectedVersions);
    process.stdout.write(`DEV catalog verification: ${JSON.stringify(proof)}\n`);
  } catch (error) {
    if (error?.message === 'Migration creator contract unverified') {
      process.stderr.write('DEV creator contract unverified; schema writes are blocked until authorized read-only identity, role attributes, PostgreSQL version, and bootstrap grantor evidence are recorded.\n');
    } else {
      process.stderr.write(`DEV migration/catalog verification failed: ${describeError(error)}. Inspect DEV read-only before proceeding.\n`);
    }
    process.exitCode = 1;
  }
}
