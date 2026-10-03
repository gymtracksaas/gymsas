import test from 'node:test';
import assert from 'node:assert/strict';
import { latestRegisteredCatalog } from './verify-state.mjs';
import { verifyRuntimeProof } from './runtime-contract.mjs';

const catalog = latestRegisteredCatalog();
const runtime = catalog.runtime;
const proof = () => ({
  identity: {
    current_user: 'gymtrack_runtime', session_user: 'gymtrack_runtime',
    rolsuper: false, rolbypassrls: false, rolcreatedb: false,
    rolcreaterole: false, rolreplication: false,
  },
  schemas: [
    { name: 'app', usage: true, create: false },
    { name: 'private', usage: runtime.privateSchemaUsage, create: runtime.privateSchemaCreate },
  ],
  tables: [
    ...runtime.grants.map(row => ({ schema: 'app', ...row })),
    ...runtime.privatePrivileges.map(row => ({ schema: 'private', updateColumns: [], ...row })),
  ].map(row => {
    const sourceColumns = row.schema === 'app' ? catalog.businessCatalog.columns : catalog.adminCatalog.columns;
    const columns = sourceColumns.filter(column => column.name === row.name).map(column => column.column);
    return {
      schema: row.schema, name: row.name, owner: 'approved_migration_owner', rls: true,
      forceRls: true, effectiveRls: true, ownsTable: false,
      select: row.select, insert: row.insert, update: row.update, delete: row.delete,
      truncate: false, references: false, trigger: false,
      selectColumns: row.select ? columns : [], insertColumns: row.insert ? (row.insertColumns ?? columns) : (row.insertColumns ?? []),
      updateColumns: row.update ? columns : row.updateColumns, referenceColumns: [],
    };
  }).sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`)),
});

function mutateTable(state, schema, name, patch) {
  const table = state.tables.find(row => row.schema === schema && row.name === name);
  Object.assign(table, patch);
}

test('accepts the exact canonical Admin Lite runtime privilege matrix', () => {
  assert.equal(verifyRuntimeProof(proof()), true);
});

test('latest registered catalog adds only status-column update to organizations', () => {
  const organizations = runtime.grants.find((row) => row.name === 'organizations');
  assert.equal(organizations?.update, false);
  assert.deepEqual(organizations?.updateColumns, [
    'name', 'phone', 'email', 'currency', 'timezone', 'updated_at', 'status',
  ]);
  const state = proof();
  mutateTable(state, 'app', 'organizations', { update: true });
  assert.throws(() => verifyRuntimeProof(state));
  mutateTable(state, 'app', 'organizations', { update: false, updateColumns: ['name', 'phone', 'email', 'currency', 'timezone', 'updated_at'] });
  assert.throws(() => verifyRuntimeProof(state));
});

test('rejects privileged runtime role attributes', () => {
  for (const key of ['rolsuper', 'rolbypassrls', 'rolcreatedb', 'rolcreaterole', 'rolreplication']) {
    const state = proof();
    state.identity[key] = true;
    assert.throws(() => verifyRuntimeProof(state), new RegExp(key));
  }
});

test('rejects ownership, removed RLS enforcement, and schema CREATE', () => {
  for (const patch of [{ owner: 'gymtrack_runtime' }, { ownsTable: true }, { rls: false },
    { forceRls: false }, { effectiveRls: false }]) {
    const state = proof();
    mutateTable(state, 'app', 'organizations', patch);
    assert.throws(() => verifyRuntimeProof(state));
  }
  for (const name of ['app', 'private']) {
    const state = proof();
    state.schemas.find(row => row.name === name).create = true;
    assert.throws(() => verifyRuntimeProof(state));
  }
});

test('rejects every unreviewed table privilege and column privilege', () => {
  const cases = [
    ['app', 'organizations', { delete: true }],
    ['app', 'organizations', { truncate: true }],
    ['app', 'organizations', { references: true }],
    ['app', 'organizations', { trigger: true }],
    ['app', 'organizations', { update: true }],
    ['app', 'organizations', { updateColumns: ['name', 'unexpected'] }],
    ['app', 'staff_memberships', { insert: true }],
    ['app', 'staff_memberships', { updateColumns: ['role'] }],
    ['app', 'site_assignments', { insert: true }],
    ['app', 'site_assignments', { update: true }],
    ['private', 'staff_invitations', { update: true }],
    ['private', 'staff_invitations', { delete: true }],
    ['private', 'audit_events', { update: true }],
    ['private', 'audit_events', { delete: true }],
    ['private', 'audit_events', { truncate: true }],
    ['private', 'audit_events', { referenceColumns: ['event_type'] }],
  ];
  for (const [schema, name, patch] of cases) {
    const state = proof();
    mutateTable(state, schema, name, patch);
    assert.throws(() => verifyRuntimeProof(state), `${schema}.${name} ${JSON.stringify(patch)}`);
  }
});

test('accepts only the reviewed Owner invitation runtime surface', () => {
  const invitation = runtime.privatePrivileges.find(row => row.name === 'staff_invitations');
  assert.deepEqual(invitation, {
    name: 'staff_invitations',
    select: true,
    insert: true,
    update: false,
    delete: false,
    insertColumns: [
      'id', 'organization_id', 'target_email', 'target_role', 'token_hash',
      'issued_by_auth_user_id', 'expires_at', 'consumed_at', 'revoked_at',
      'created_at', 'updated_at',
    ],
    updateColumns: ['consumed_at', 'revoked_at', 'updated_at'],
  });
  const memberships = runtime.grants.find(row => row.name === 'staff_memberships');
  assert.deepEqual(memberships?.insertColumns, ['organization_id', 'auth_user_id', 'role']);
  const state = proof();
  mutateTable(state, 'private', 'staff_invitations', { updateColumns: ['token_hash'] });
  assert.throws(() => verifyRuntimeProof(state));
  mutateTable(state, 'private', 'staff_invitations', { updateColumns: ['revoked_at', 'updated_at'] });
  mutateTable(state, 'private', 'staff_invitations', { delete: true });
  assert.throws(() => verifyRuntimeProof(state));
});

test('rejects extra invitation or membership insert columns', () => {
  for (const [schema, name, insertColumns] of [
    ['app', 'staff_memberships', ['organization_id', 'auth_user_id', 'role', 'revoked_at']],
    ['private', 'staff_invitations', ['organization_id', 'target_email', 'target_role', 'token_hash']],
  ]) {
    const state = proof();
    mutateTable(state, schema, name, { insert: true, insertColumns });
    assert.throws(() => verifyRuntimeProof(state));
  }
});

test('rejects unexpected tables and missing canonical tables', () => {
  const extra = proof();
  extra.tables.push({ schema: 'app', name: 'unexpected' });
  assert.throws(() => verifyRuntimeProof(extra));
  const missing = proof();
  missing.tables.pop();
  assert.throws(() => verifyRuntimeProof(missing));
});
