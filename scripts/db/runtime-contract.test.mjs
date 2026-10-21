import test from 'node:test';
import assert from 'node:assert/strict';
import { latestRegisteredCatalog, loadCatalog } from './verify-state.mjs';
import { latestRuntimeCatalogVersion, verifyRuntimeProof } from './runtime-contract.mjs';

const catalog = latestRegisteredCatalog();
const runtime = catalog.runtime;
// The canonical matrix is the one of the latest REGISTERED catalog version,
// which is what verifyRuntimeProof compares against by default. Pinning it to
// a hardcoded version would compare a live proof of one version against the
// expectations of another as soon as a new migration is registered.
const latestVersion = latestRuntimeCatalogVersion;
const restrictedVersion = '20261019170000';
const selectedColumns = {
  '20261019170000': {
    'private.demo_requests': [
      'id', 'status', 'decision_version', 'decided_at', 'decided_by_auth_user_id',
      'idempotency_key_hash', 'request_fingerprint',
    ],
    'private.demo_request_receipts': ['idempotency_key_hash', 'request_fingerprint'],
  },
  '20261019180000': {
    'private.demo_requests': [
      'id', 'full_name', 'email', 'phone', 'gym_name', 'status', 'decision_version',
      'submitted_at', 'decided_at', 'decided_by_auth_user_id', 'updated_at',
      'idempotency_key_hash', 'request_fingerprint',
    ],
    'private.demo_request_receipts': ['idempotency_key_hash', 'request_fingerprint'],
  },
  // GYM-92's 20261019200000 grants nothing, so the reviewed column-scoped
  // SELECT grants are the ones 20261019180000 introduced.
  '20261019200000': {
    'private.demo_requests': [
      'id', 'full_name', 'email', 'phone', 'gym_name', 'status', 'decision_version',
      'submitted_at', 'decided_at', 'decided_by_auth_user_id', 'updated_at',
      'idempotency_key_hash', 'request_fingerprint',
    ],
    'private.demo_request_receipts': ['idempotency_key_hash', 'request_fingerprint'],
  },
  // GYM-82's 20261019210000 grants no SELECT, so the reviewed column-scoped
  // SELECT grants are the ones 20261019180000 introduced.
  '20261019210000': {
    'private.demo_requests': [
      'id', 'full_name', 'email', 'phone', 'gym_name', 'status', 'decision_version',
      'submitted_at', 'decided_at', 'decided_by_auth_user_id', 'updated_at',
      'idempotency_key_hash', 'request_fingerprint',
    ],
    'private.demo_request_receipts': ['idempotency_key_hash', 'request_fingerprint'],
  },
};
const proof = (catalogVersion = latestVersion) => {
  const reviewedCatalog = loadCatalog(catalogVersion);
  const runtime = reviewedCatalog.runtime;
  return ({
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
    const sourceColumns = row.schema === 'app' ? reviewedCatalog.businessCatalog.columns : reviewedCatalog.adminCatalog.columns;
    const columns = sourceColumns.filter(column => column.name === row.name).map(column => column.column);
    const restricted = selectedColumns[catalogVersion]?.[`${row.schema}.${row.name}`];
    return {
      schema: row.schema, name: row.name, owner: 'approved_migration_owner', rls: true,
      forceRls: true, effectiveRls: true, ownsTable: false,
      select: row.select, insert: row.insert, update: row.update, delete: row.delete,
      truncate: false, references: false, trigger: false,
      selectColumns: restricted ? columns.filter(column => restricted.includes(column)) : row.select ? columns : [],
      insertColumns: row.insert ? (row.insertColumns ?? columns) : (row.insertColumns ?? []),
      updateColumns: row.update ? columns : row.updateColumns, referenceColumns: [],
    };
  }).sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`)),
  });
};

function mutateTable(state, schema, name, patch) {
  const table = state.tables.find(row => row.schema === schema && row.name === name);
  Object.assign(table, patch);
}

test('accepts the exact canonical Admin Lite runtime privilege matrix', () => {
  assert.equal(verifyRuntimeProof(proof()), true);
});

test('accepts only the reviewed column-scoped SELECT grants at 170000', () => {
  assert.equal(verifyRuntimeProof(proof(restrictedVersion), restrictedVersion), true);
});

test('rejects additional SELECT columns on the restricted demo-request tables', () => {
  for (const [name, column] of [['demo_requests', 'full_name'], ['demo_request_receipts', 'created_at']]) {
    const state = proof(restrictedVersion);
    const table = state.tables.find(row => row.schema === 'private' && row.name === name);
    table.selectColumns.push(column);
    assert.throws(() => verifyRuntimeProof(state, restrictedVersion),
      `unexpected SELECT column ${column} on private.${name}`);
  }
});

test('rejects table-wide SELECT on restricted demo-request tables', () => {
  for (const name of ['demo_requests', 'demo_request_receipts']) {
    const state = proof(restrictedVersion);
    const table = state.tables.find(row => row.schema === 'private' && row.name === name);
    table.select = true;
    assert.throws(() => verifyRuntimeProof(state, restrictedVersion),
      `table-wide SELECT on private.${name}`);
  }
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
