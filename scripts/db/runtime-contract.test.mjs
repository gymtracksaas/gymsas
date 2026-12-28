import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { latestRegisteredCatalog, loadCatalog } from './verify-state.mjs';
import {
  latestRuntimeCatalogVersion,
  reviewedSelectColumnsFor,
  verifyRuntimeProof,
} from './runtime-contract.mjs';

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
  // GYM-93's 20261019220000 grants nothing: it recreates five policies on the
  // financial tables. The reviewed column-scoped SELECT grants are therefore
  // the ones 20261019180000 introduced.
  '20261019220000': {
    'private.demo_requests': [
      'id', 'full_name', 'email', 'phone', 'gym_name', 'status', 'decision_version',
      'submitted_at', 'decided_at', 'decided_by_auth_user_id', 'updated_at',
      'idempotency_key_hash', 'request_fingerprint',
    ],
    'private.demo_request_receipts': ['idempotency_key_hash', 'request_fingerprint'],
  },
  // GYM-78's 20261019230000 adds the private provisioning operation ledger.
  // The reviewed column-scoped SELECT grant is written out here, independently
  // of the implementation's pin map.
  '20261019230000': {
    'private.demo_requests': [
      'id', 'full_name', 'email', 'phone', 'gym_name', 'status', 'decision_version',
      'submitted_at', 'decided_at', 'decided_by_auth_user_id', 'updated_at',
      'idempotency_key_hash', 'request_fingerprint',
    ],
    'private.demo_request_receipts': ['idempotency_key_hash', 'request_fingerprint'],
    'private.provisioning_operations': [
      'id', 'application_id', 'claimed_decision_version', 'organization_id',
      'reserved_principal_id', 'auth_user_id', 'membership_id', 'status', 'stage',
      'attempt', 'fence', 'lease_expires_at', 'held_at', 'failure_code',
      'credential_intent_status', 'credential_intent_generation',
      'credential_intent_at', 'created_at', 'updated_at',
    ],
  },
  // GYM-79 adds two narrow private ledgers. Its catalog must keep the previous
  // demo and provisioning columns and pin only the reviewed gate/intent reads.
  '20261020000000': {
    'private.demo_requests': [
      'id', 'full_name', 'email', 'phone', 'gym_name', 'status', 'decision_version',
      'submitted_at', 'decided_at', 'decided_by_auth_user_id', 'updated_at',
      'idempotency_key_hash', 'request_fingerprint',
    ],
    'private.demo_request_receipts': ['idempotency_key_hash', 'request_fingerprint'],
    'private.provisioning_operations': [
      'id', 'application_id', 'claimed_decision_version', 'organization_id',
      'reserved_principal_id', 'auth_user_id', 'membership_id', 'status', 'stage',
      'attempt', 'fence', 'lease_expires_at', 'held_at', 'failure_code',
      'credential_intent_status', 'credential_intent_generation',
      'credential_intent_at', 'created_at', 'updated_at',
    ],
    'private.credential_gates': [
      'auth_user_id', 'generation', 'state', 'organization_id', 'operation_id',
      'issued_at', 'expires_at', 'invalid_before', 'completed_at', 'revoked_at',
      'mutation_id', 'mutation_kind', 'mutation_status', 'mutation_generation',
      'created_at', 'updated_at',
    ],
    'private.credential_delivery_intents': [
      'id', 'auth_user_id', 'generation', 'organization_id', 'operation_id',
      'status', 'attempt', 'fence', 'lease_expires_at', 'failure_code',
      'credentials_issued_at', 'sent_at', 'created_at', 'updated_at',
    ],
  },
};
// Explicitly reviewed unchanged grants; unknown versions still have no pin.
selectedColumns['20261020010000'] = selectedColumns['20261020000000'];
selectedColumns['20261020020000'] = selectedColumns['20261020010000'];
selectedColumns['20261023010000'] = selectedColumns['20261020020000'];
selectedColumns['20261023020000'] = selectedColumns['20261023010000'];
selectedColumns['20261023020001'] = {
  ...selectedColumns['20261023010000'],
  'private.credential_gates': [
    ...selectedColumns['20261023010000']['private.credential_gates'],
    'staff_operation_id',
  ],
  'private.credential_delivery_intents': [
    ...selectedColumns['20261023010000']['private.credential_delivery_intents'],
    'staff_operation_id',
  ],
};
selectedColumns['20261023030000'] = {
  ...selectedColumns['20261023020001'],
  'private.staff_assignment_edit_intents': [
    'id', 'organization_id', 'staff_membership_id', 'actor_auth_user_id',
    'source_revision', 'custom_role_id', 'site_ids', 'role_permission_fingerprint',
    'expires_at', 'consumed_at', 'created_at',
  ],
};
selectedColumns['20261023040000'] = selectedColumns['20261023030000'];
// GYM-96 changes functions only; its reviewed SELECT columns stay identical.
selectedColumns['20261024000000'] = selectedColumns['20261023040000'];
// First-site approval correction changes no runtime grants.
selectedColumns['20261029080543'] = selectedColumns['20261024000000'];
selectedColumns['20261122141115'] = selectedColumns['20261029080543'];
selectedColumns['20261122185855'] = selectedColumns['20261122141115'];
selectedColumns['20261122221037'] = selectedColumns['20261122185855'];
selectedColumns['20261122230156'] = selectedColumns['20261122221037'];
selectedColumns['20261123201503'] = selectedColumns['20261122230156'];
selectedColumns['20261128221426'] = selectedColumns['20261123201503'];
selectedColumns['20261129023853'] = selectedColumns['20261128221426'];
selectedColumns['20261205011137'] = selectedColumns['20261129023853'];
selectedColumns['20261207144412'] = selectedColumns['20261205011137'];
selectedColumns['20261212095226'] = selectedColumns['20261207144412'];
selectedColumns['20261212174312'] = selectedColumns['20261212095226'];
selectedColumns['20261212203752'] = selectedColumns['20261212174312'];
selectedColumns['20261212203753'] = selectedColumns['20261212203752'];
selectedColumns['20261213133832'] = {
  ...selectedColumns['20261212203753'],
  'private.provisioning_operations': [
    ...selectedColumns['20261212203753']['private.provisioning_operations'],
    'manual_owner_name', 'manual_owner_email',
  ],
};
selectedColumns['20261213211634'] = selectedColumns['20261213133832'];
selectedColumns['20261214085834'] = {
  ...selectedColumns['20261213211634'],
  'app.announcements': ['id', 'organization_id', 'title', 'body', 'published_at', 'withdrawn_at'],
};
selectedColumns['20261214102223'] = {
  ...selectedColumns['20261214085834'],
  'app.announcements': [...selectedColumns['20261214085834']['app.announcements'], 'created_by', 'publication_key'],
};
selectedColumns['20261216013713'] = selectedColumns['20261214102223'];
selectedColumns['20261216174345'] = selectedColumns['20261216013713'];
selectedColumns['20261217105023'] = {
  ...selectedColumns['20261216174345'],
  'app.announcements': [...selectedColumns['20261216174345']['app.announcements'], 'targeted', 'expires_at'],
  'app.announcement_sites': ['organization_id', 'announcement_id', 'site_id'],
};
selectedColumns['20261217113958'] = {
  ...selectedColumns['20261217105023'],
  'app.announcements': [...selectedColumns['20261217105023']['app.announcements'], 'priority'],
};
selectedColumns['20261217140000'] = selectedColumns['20261217113958'];
selectedColumns['20261217150000'] = selectedColumns['20261217140000'];
selectedColumns['20261218193644'] = selectedColumns['20261217150000'];
selectedColumns['20261219090000'] = selectedColumns['20261218193644'];
selectedColumns['20261219115146'] = selectedColumns['20261219090000'];
selectedColumns['20261220182648'] = selectedColumns['20261219115146'];
selectedColumns['20261220182652'] = selectedColumns['20261220182648'];
selectedColumns['20261221225005'] = selectedColumns['20261220182652'];
selectedColumns['20261221225010'] = selectedColumns['20261221225005'];
selectedColumns['20261222105715'] = selectedColumns['20261221225010'];
selectedColumns['20261222105720'] = selectedColumns['20261222105715'];
selectedColumns['20261222215217'] = selectedColumns['20261222105720'];
selectedColumns['20261223014500'] = selectedColumns['20261222215217'];
selectedColumns['20261223014539'] = selectedColumns['20261223014500'];
selectedColumns['20261223235800'] = {
  ...selectedColumns['20261223014539'],
  'app.announcements': [...selectedColumns['20261223014539']['app.announcements'], 'audience_kind'],
  'app.announcement_people': ['organization_id', 'announcement_id', 'staff_membership_id'],
  'app.announcement_roles': ['organization_id', 'announcement_id', 'role_id'],
};
selectedColumns['20261224072227'] = {
  ...selectedColumns['20261223235800'],
  'app.announcements': [...selectedColumns['20261223235800']['app.announcements'], 'reads_tracked'],
  'app.announcement_reads': ['organization_id', 'announcement_id', 'staff_membership_id', 'read_at'],
};
selectedColumns['20261225100557'] = selectedColumns['20261224072227'];
selectedColumns['20261226113119'] = selectedColumns['20261225100557'];
selectedColumns['20261227112300'] = selectedColumns['20261226113119'];
selectedColumns['20261227133956'] = selectedColumns['20261227112300'];
selectedColumns['20261227230805'] = selectedColumns['20261227133956'];
selectedColumns['20261228005500'] = {
  ...selectedColumns['20261227230805'],
  'private.audit_events': [
    'id', 'event_type', 'actor_auth_user_id', 'organization_id', 'resource_type', 'resource_id',
    'metadata', 'created_at', 'history_category', 'site_id', 'member_id', 'member_code',
  ],
  'private.audit_event_personal_values': ['event_id', 'organization_id', 'member_id', 'personal_values'],
};
selectedColumns['20261228014000'] = selectedColumns['20261228005500'];
selectedColumns['20261228024000'] = selectedColumns['20261228014000'];
selectedColumns['20261228064000'] = {
  ...selectedColumns['20261228024000'],
  'app.member_reminders': [
    'id', 'organization_id', 'customer_id', 'kind', 'language', 'subject_date', 'sent_at', 'sent_by_name',
  ],
};
selectedColumns['20261228073000'] = {
  ...selectedColumns['20261228064000'],
  'app.organization_message_texts': ['organization_id', 'message', 'language', 'body', 'closing'],
};
selectedColumns['20261228113000'] = selectedColumns['20261228073000'];
selectedColumns['20261228123118'] = {
  ...selectedColumns['20261228113000'],
  'app.staff_notifications': [
    'id', 'organization_id', 'staff_membership_id', 'site_id', 'message', 'link', 'created_at', 'read_at',
  ],
  'private.platform_notifications': ['id', 'auth_user_id', 'message', 'link', 'created_at', 'read_at'],
};
selectedColumns['20261228125125'] = {
  ...selectedColumns['20261228123118'],
  'app.gym_subscriptions': [
    'id', 'organization_id', 'plan_id', 'plan_name', 'price_minor', 'duration_months', 'member_limit', 'is_trial',
    'starts_at', 'ends_at', 'cancelled_at', 'created_by_auth_user_id', 'created_at',
  ],
  'private.gymtrack_plans': [
    'id', 'name', 'price_minor', 'duration_months', 'member_limit', 'is_active', 'created_at', 'updated_at',
  ],
};
selectedColumns['20261228131059'] = selectedColumns['20261228125125'];
selectedColumns['20261228140000'] = {
  ...selectedColumns['20261228131059'],
  'app.gym_subscriptions': [
    ...selectedColumns['20261228125125']['app.gym_subscriptions'],
    'base_ends_at',
  ],
  'private.gym_subscription_payments': [
    'id', 'organization_id', 'subscription_id', 'amount_minor', 'paid_on', 'method_note',
    'period_starts_on', 'new_ends_on', 'duration_months', 'duration_days', 'started_from',
    'recorded_by_auth_user_id', 'recorded_by_label', 'recorded_at',
    'cancelled_at', 'cancelled_by_auth_user_id', 'cancelled_by_label', 'cancellation_reason',
  ],
  'private.gym_subscription_extensions': [
    'id', 'organization_id', 'subscription_id', 'days', 'reason',
    'created_by_auth_user_id', 'created_by_label', 'created_at',
  ],
};

test('financial indexes and policy changes retain all reviewed column grants', () => {
  const before = reviewedSelectColumnsFor('20261212095226');
  assert.ok(before['private.credential_gates'].length > 0);
  for (const version of ['20261212174312', '20261212203752', '20261212203753']) {
    assert.deepEqual(reviewedSelectColumnsFor(version), before);
  }
  assert.ok(reviewedSelectColumnsFor(latestRuntimeCatalogVersion));
});

// The reviewed column-scoped SELECT grants of the financial boundary, written
// out here INDEPENDENTLY of the implementation's pin map.
//
// The fixture above mirrors the implementation, so a fixture built from it
// cannot detect a missing pin: the fixture and the verifier would both expect
// zero SELECT columns and the test would pass against a verifier that rejects
// the real runtime. These lists are the reviewed grants themselves, so a proof
// built from them is what the live restricted runtime actually produces.
const financialVersion = '20261019220000';
const reviewedDemoRequestSelectColumns = [
  'id', 'full_name', 'email', 'phone', 'gym_name', 'status', 'decision_version',
  'submitted_at', 'decided_at', 'decided_by_auth_user_id', 'updated_at',
  'idempotency_key_hash', 'request_fingerprint',
];
const reviewedDemoRequestReceiptSelectColumns = ['idempotency_key_hash', 'request_fingerprint'];
const independentFinancialColumns = {
  'private.demo_requests': reviewedDemoRequestSelectColumns,
  'private.demo_request_receipts': reviewedDemoRequestReceiptSelectColumns,
};
const proof = (catalogVersion = latestVersion, restricted = selectedColumns) => {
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
    const restrictedList = restricted[catalogVersion]?.[`${row.schema}.${row.name}`];
    return {
      schema: row.schema, name: row.name, owner: 'approved_migration_owner', rls: true,
      forceRls: true, effectiveRls: true, ownsTable: false,
      select: row.select, insert: row.insert, update: row.update, delete: row.delete,
      truncate: false, references: false, trigger: false,
      selectColumns: restrictedList ? columns.filter(column => restrictedList.includes(column)) : row.select ? columns : [],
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