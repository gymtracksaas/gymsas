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
    ...selectedColumns['20261228131059']['app.gym_subscriptions'],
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
selectedColumns['20261228150000'] = selectedColumns['20261228140000'];
selectedColumns['20261228160000'] = selectedColumns['20261228150000'];
selectedColumns['20261228170000'] = selectedColumns['20261228150000'];
selectedColumns['20261228190000'] = selectedColumns['20261228150000'];
selectedColumns['20261229020000'] = {
  ...selectedColumns['20261228190000'],
  'app.member_import_drafts': [
    'id', 'organization_id', 'site_id', 'created_by_auth_user_id', 'status', 'total_rows',
    'saved_on_purpose', 'expires_at', 'created_at', 'updated_at',
  ],
  'app.member_import_rows': [
    'id', 'organization_id', 'draft_id', 'row_number', 'full_name', 'phone', 'unreadable_phone',
    'email', 'unreadable_email', 'plan_name', 'end_date', 'unreadable_end_date', 'state',
    'error_codes', 'duplicate_matches', 'selected', 'was_corrected', 'name_key', 'created_at',
    'updated_at',
  ],
};
selectedColumns['20261229030000'] = selectedColumns['20261229020000'];
selectedColumns['20261229040000'] = {
  ...selectedColumns['20261229030000'],
  'app.member_import_drafts': [
    ...selectedColumns['20261229030000']['app.member_import_drafts'],
    'confirmed_at', 'preview_counts', 'run_token', 'run_lease_until', 'imported_count',
    'refused_count', 'skipped_count', 'waiting_count',
  ],
  'app.member_import_rows': [
    ...selectedColumns['20261229030000']['app.member_import_rows'],
    'outcome', 'refusal_reason', 'customer_id',
  ],
};
selectedColumns['20261229050000'] = {
  ...selectedColumns['20261229040000'],
  'app.organization_setup_checklists': ['organization_id', 'hidden', 'skipped_staff'],
};
selectedColumns['20261229102208'] = selectedColumns['20261229050000'];
selectedColumns['20261229160000'] = selectedColumns['20261229102208'];
selectedColumns['20261229210000'] = selectedColumns['20261229160000'];
selectedColumns['20261229223000'] = {
  ...selectedColumns['20261229210000'],
  'private.gym_subscription_extensions': [
    ...selectedColumns['20261229210000']['private.gym_subscription_extensions'], 'trial_previous', 'trial_deadline',
  ],
};
selectedColumns['20261229231037'] = selectedColumns['20261229223000'];
selectedColumns['20261229233000'] = selectedColumns['20261229231037'];
selectedColumns['20261230003000'] = {
  ...selectedColumns['20261229233000'],
  'app.member_import_drafts': [
    ...selectedColumns['20261229233000']['app.member_import_drafts'],
    'last_saved_at', 'undo_started_at', 'undone_at', 'undo_removed_count', 'undo_kept_count',
  ],
};
selectedColumns['20261230013000'] = selectedColumns['20261230003000'];
selectedColumns['20261230023000'] = selectedColumns['20261230013000'];
selectedColumns['20261230033000'] = selectedColumns['20261230023000'];
selectedColumns['20261230103000'] = selectedColumns['20261230033000'];
selectedColumns['20261230123000'] = selectedColumns['20261230103000'];
selectedColumns['20261230143000'] = selectedColumns['20261230123000'];
selectedColumns['20261230163000'] = selectedColumns['20261230143000'];
selectedColumns['20261230183000'] = {
  ...selectedColumns['20261230163000'],
  'app.member_import_drafts': [...selectedColumns['20261230163000']['app.member_import_drafts'], 'prepared'],
};
selectedColumns['20261230213000'] = selectedColumns['20261230183000'];
selectedColumns['20261230233000'] = {
  ...selectedColumns['20261230213000'],
  'app.offers': [
    'id', 'organization_id', 'name', 'audience', 'reduction', 'amount_minor', 'percent_off', 'starts_on', 'ends_on',
    'stopped_at', 'created_at',
  ],
  'app.offer_plans': ['organization_id', 'offer_id', 'membership_plan_id'],
  'app.organization_setup_checklists': [
    ...selectedColumns['20261230213000']['app.organization_setup_checklists'], 'skipped_offers',
  ],
};
selectedColumns['20261231013000'] = selectedColumns['20261230233000'];
selectedColumns['20261231033000'] = {
  ...selectedColumns['20261231013000'],
  'app.organization_insurance_settings': ['organization_id', 'enabled', 'kind', 'price_minor', 'required'],
  'app.organization_setup_checklists': [...selectedColumns['20261231013000']['app.organization_setup_checklists'], 'skipped_insurance'],
};
selectedColumns['20261231053000'] = {
  ...selectedColumns['20261231033000'],
  'app.member_insurance_periods': ['id', 'organization_id', 'customer_id', 'payment_id', 'payment_position', 'kind', 'price_minor', 'starts_on', 'ends_on', 'cancelled_at'],
};
selectedColumns['20261231073000'] = {
  ...selectedColumns['20261231053000'],
  'app.member_insurance_periods': [...selectedColumns['20261231053000']['app.member_insurance_periods'], 'source_period_id'],
};
selectedColumns['20261231073100'] = selectedColumns['20261231073000'];
selectedColumns['20261231093000'] = {
  ...selectedColumns['20261231073100'],
  'app.organization_fees': ['id', 'organization_id', 'name', 'price_minor', 'required', 'repeatable', 'active', 'created_at', 'updated_at'],
  'app.organization_setup_checklists': [...selectedColumns['20261231073100']['app.organization_setup_checklists'], 'skipped_fees'],
};
selectedColumns['20261231113000'] = {
  ...selectedColumns['20261231093000'],
  'app.member_fee_payments': ['id','organization_id','customer_id','fee_id','payment_id','payment_position','name','quantity','unit_minor','amount_minor','once_only','source_period_id','recorded_at','cancelled_at'],
};
selectedColumns['20261231133000'] = {
  ...selectedColumns['20261231113000'],
  'app.payment_receipts': ['organization_id','payment_id','receipt_number','member_id','member_name','member_first_name','member_last_name','member_code','gym_name','collected_site_id','site_name','collector_name','source_period_id','plan_name','period_start','period_end','membership_free','names_copied_on'],
};
selectedColumns['20261231133100'] = selectedColumns['20261231133000'];
selectedColumns['20261231153000'] = selectedColumns['20261231133100'];
selectedColumns['20261231183903'] = selectedColumns['20261231153000'];
selectedColumns['20261231184902'] = selectedColumns['20261231183903'];
selectedColumns['20261231190403'] = selectedColumns['20261231184902'];
selectedColumns['20261231190617'] = selectedColumns['20261231190403'];
selectedColumns['20261231205100'] = { ...selectedColumns['20261231190617'], 'app.organization_setup_checklists': [...selectedColumns['20261231190617']['app.organization_setup_checklists'],'skipped_schedule'] };
selectedColumns['20261231232600'] = selectedColumns['20261231205100'];
selectedColumns['20270101012000'] = selectedColumns['20261231232600'];
selectedColumns['20270101013700'] = selectedColumns['20270101012000'];
selectedColumns['20270101015000'] = selectedColumns['20270101013700'];
selectedColumns['20270101020500'] = selectedColumns['20270101015000'];
selectedColumns['20270101033000'] = selectedColumns['20270101020500'];
selectedColumns['20270101050000'] = selectedColumns['20270101033000'];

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

test('latest registered catalog keeps organizations update scoped to reviewed columns', () => {
  const organizations = runtime.grants.find((row) => row.name === 'organizations');
  assert.equal(organizations?.update, false);
  assert.deepEqual(organizations?.updateColumns, [
    'name', 'phone', 'email', 'currency', 'timezone', 'updated_at', 'status', 'address', 'logo_version',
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
  for (const [version, insert] of [['20261020010000', true], ['20261020020000', false]]) {
    const invitation = loadCatalog(version).runtime.privatePrivileges.find(row => row.name === 'staff_invitations');
    assert.deepEqual(invitation, {
      name: 'staff_invitations',
      select: true,
      insert,
      update: false,
      delete: false,
      insertColumns: insert ? [
        'id', 'organization_id', 'target_email', 'target_role', 'token_hash',
        'issued_by_auth_user_id', 'expires_at', 'consumed_at', 'revoked_at',
        'created_at', 'updated_at',
      ] : [],
      updateColumns: ['consumed_at', 'revoked_at', 'updated_at'],
    });
    assert.equal(verifyRuntimeProof(proof(version), version), true);
    const widened = proof(version);
    mutateTable(widened, 'private', 'staff_invitations', insert
      ? { insertColumns: [...invitation.insertColumns, 'unexpected'] }
      : { insert: true, insertColumns: ['organization_id'] });
    assert.throws(() => verifyRuntimeProof(widened, version));
  }
  const memberships = runtime.grants.find(row => row.name === 'staff_memberships');
  // GYM-83 extends the reviewed Owner staff-creer insert to the custom role
  // and the tenant profile snapshot; no identity or timestamp column is added.
  assert.deepEqual(memberships?.insertColumns, [
    'organization_id', 'auth_user_id', 'role', 'custom_role_id',
    'display_name', 'contact_email',
  ]);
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

// ---------------------------------------------------------------------------
// The financial boundary (GYM-93's 20261019220000).
//
// The migration changes policies only and grants nothing, so the runtime keeps
// the reviewed column-scoped SELECT grants. The verifier must KNOW that at this
// version: without an explicit pin it falls back to "no column-scoped SELECT
// at all" and rejects the real restricted runtime.
// ---------------------------------------------------------------------------

test('accepts a realistic financial-boundary runtime proof with the reviewed SELECT columns', () => {
  // Built from the reviewed grants, not from the implementation's pin map.
  const realistic = proof(financialVersion, { [financialVersion]: independentFinancialColumns });
  const requests = realistic.tables.find(row => row.schema === 'private' && row.name === 'demo_requests');
  const receipts = realistic.tables.find(row => row.schema === 'private' && row.name === 'demo_request_receipts');
  // The order is the catalog's column order; the SET is what is reviewed.
  assert.deepEqual([...requests.selectColumns].sort(), [...reviewedDemoRequestSelectColumns].sort());
  assert.deepEqual([...receipts.selectColumns].sort(), [...reviewedDemoRequestReceiptSelectColumns].sort());
  assert.equal(requests.select, false, 'private.demo_requests must not have table-wide SELECT');
  assert.equal(receipts.select, false, 'private.demo_request_receipts must not have table-wide SELECT');
  assert.equal(verifyRuntimeProof(realistic, financialVersion), true);
});

test('rejects additional SELECT columns and table-wide SELECT at the financial boundary', () => {
  for (const [name, column] of [['demo_requests', 'full_name'], ['demo_request_receipts', 'created_at']]) {
    const state = proof(financialVersion, { [financialVersion]: independentFinancialColumns });
    const table = state.tables.find(row => row.schema === 'private' && row.name === name);
    table.selectColumns.push(column);
    assert.throws(() => verifyRuntimeProof(state, financialVersion),
      `unexpected SELECT column ${column} on private.${name}`);
  }
  for (const name of ['demo_requests', 'demo_request_receipts']) {
    const state = proof(financialVersion, { [financialVersion]: independentFinancialColumns });
    const table = state.tables.find(row => row.schema === 'private' && row.name === name);
    table.select = true;
    assert.throws(() => verifyRuntimeProof(state, financialVersion),
      `table-wide SELECT on private.${name}`);
  }
});

test('rejects a financial-boundary proof that is missing an expected SELECT column', () => {
  for (const [name, column] of [['demo_requests', 'full_name'], ['demo_request_receipts', 'request_fingerprint']]) {
    const state = proof(financialVersion, { [financialVersion]: independentFinancialColumns });
    const table = state.tables.find(row => row.schema === 'private' && row.name === name);
    table.selectColumns = table.selectColumns.filter(entry => entry !== column);
    assert.throws(() => verifyRuntimeProof(state, financialVersion),
      `missing SELECT column ${column} on private.${name}`);
  }
});

test('preserves every explicit column-grant boundary including first-site onboarding', () => {
  for (const version of Object.keys(selectedColumns)) {
    assert.equal(verifyRuntimeProof(proof(version), version), true, version);
  }
  const state = proof('20261020010000');
  const receipt = state.tables.find(row => row.schema === 'private' && row.name === 'owner_first_sites');
  assert.deepEqual(receipt.selectColumns, []);
  assert.equal(receipt.select, false);
  receipt.selectColumns = ['organization_id'];
  assert.throws(() => verifyRuntimeProof(state, '20261020010000'));
});

test('does not silently inherit a pin for an unknown future version', () => {
  // The pin is explicit per version. A version that no reviewed migration
  // pinned has NO pin, so it must not inherit the previous version's columns:
  // an unknown version would silently widen or narrow the expectation.
  assert.equal(reviewedSelectColumnsFor(financialVersion)['private.demo_requests'].length, 13);
  assert.equal(reviewedSelectColumnsFor('20990101000000'), undefined);
  assert.throws(() => verifyRuntimeProof(proof(), '20990101000000'));
  // Every registered version that has a pin states the same reviewed columns.
  for (const version of ['20261019200000', '20261019210000', financialVersion, '20261019230000']) {
    const pin = reviewedSelectColumnsFor(version);
    assert.deepEqual([...pin['private.demo_requests']].sort(), [...reviewedDemoRequestSelectColumns].sort());
    assert.deepEqual([...pin['private.demo_request_receipts']].sort(), [...reviewedDemoRequestReceiptSelectColumns].sort());
  }
  // The approval ledger is pinned to exactly the columns the Admin boundary
  // reads, and the pin does not widen with the table.
  assert.deepEqual(
    [...reviewedSelectColumnsFor('20261019230000')['private.provisioning_operations']].sort(),
    [
      'application_id', 'attempt', 'auth_user_id', 'claimed_decision_version',
      'created_at', 'credential_intent_at', 'credential_intent_generation',
      'credential_intent_status', 'failure_code', 'fence', 'held_at', 'id',
      'lease_expires_at', 'membership_id', 'organization_id',
      'reserved_principal_id', 'stage', 'status', 'updated_at',
    ],
  );
});

test('pins the GYM-79 private reads without table-wide SELECT', () => {
  const pin = reviewedSelectColumnsFor('20261020000000');
  assert.deepEqual(pin['private.credential_gates'], [
    'auth_user_id', 'generation', 'state', 'organization_id', 'operation_id',
    'issued_at', 'expires_at', 'invalid_before', 'completed_at', 'revoked_at',
    'mutation_id', 'mutation_kind', 'mutation_status', 'mutation_generation',
    'created_at', 'updated_at',
  ]);
  assert.deepEqual(pin['private.credential_delivery_intents'], [
    'id', 'auth_user_id', 'generation', 'organization_id', 'operation_id',
    'status', 'attempt', 'fence', 'lease_expires_at', 'failure_code',
    'credentials_issued_at', 'sent_at', 'created_at', 'updated_at',
  ]);
});

test('keeps the role, ownership, RLS and schema privilege checks enforced at the financial boundary', () => {
  const realistic = () => proof(financialVersion, { [financialVersion]: independentFinancialColumns });
  for (const key of ['rolsuper', 'rolbypassrls', 'rolcreatedb', 'rolcreaterole', 'rolreplication']) {
    const state = realistic();
    state.identity[key] = true;
    assert.throws(() => verifyRuntimeProof(state, financialVersion), new RegExp(key));
  }
  for (const patch of [{ owner: 'gymtrack_runtime' }, { ownsTable: true }, { rls: false },
    { forceRls: false }, { effectiveRls: false }]) {
    const state = realistic();
    mutateTable(state, 'app', 'organizations', patch);
    assert.throws(() => verifyRuntimeProof(state, financialVersion));
  }
  for (const name of ['app', 'private']) {
    const state = realistic();
    state.schemas.find(row => row.name === name).create = true;
    assert.throws(() => verifyRuntimeProof(state, financialVersion));
  }
});

test('every registered catalog version from 20261019170000 onward has an explicit column-SELECT pin', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../supabase/migrations/manifest.json', import.meta.url), 'utf8'));
  const versions = Object.keys(manifest)
    .map(name => name.slice(0, 14))
    .filter(version => version >= restrictedVersion)
    .sort((a, b) => a.localeCompare(b));
  assert.ok(versions.length > 0);
  for (const version of versions) {
    assert.notEqual(reviewedSelectColumnsFor(version), undefined, `missing reviewedSelectColumns pin for ${version}`);
    assert.equal(verifyRuntimeProof(proof(version), version), true, version);
  }
});
