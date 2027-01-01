import assert from 'node:assert/strict';
import { loadCatalog, registeredMigrationVersions } from './verify-state.mjs';

export const latestRuntimeCatalogVersion = registeredMigrationVersions().at(-1);

// The runtime matrix records table-wide privileges; these reviewed migration
// grants also allow SELECT on only the listed columns.
const demoRequestSelectColumns = [
  'id', 'status', 'decision_version', 'decided_at', 'decided_by_auth_user_id',
  'idempotency_key_hash', 'request_fingerprint',
];
const demoRequestPiiSelectColumns = [
  'full_name', 'email', 'phone', 'gym_name', 'submitted_at', 'updated_at',
];
function demoRequestSelectGrants(requestColumns) {
  return {
    'private.demo_requests': requestColumns,
    'private.demo_request_receipts': ['idempotency_key_hash', 'request_fingerprint'],
  };
}

function demoRequestSelectGrantsWithPii() {
  return demoRequestSelectGrants([...demoRequestSelectColumns, ...demoRequestPiiSelectColumns]);
}

const reviewedSelectColumns = {
  '20261019170000': demoRequestSelectGrants(demoRequestSelectColumns),
  '20261019180000': demoRequestSelectGrantsWithPii(),
  // GYM-92's 20261019200000 makes no grant change: it recreates three policies
  // on app.memberships and grants nothing. The reviewed column-scoped SELECT
  // grants are therefore the ones 20261019180000 introduced, and the new
  // catalog version must be pinned to the same column set. The pin is
  // per version on purpose: a version that changes a grant must be re-pinned
  // explicitly instead of inheriting the previous one.
  '20261019200000': demoRequestSelectGrantsWithPii(),
  // GYM-82's 20261019210000 grants INSERT on the role tables only, and no
  // SELECT at all: the reviewed column-scoped SELECT grants are therefore the
  // ones 20261019180000 introduced, and the new catalog version must be
  // pinned to the same column set, for the same reason.
  '20261019210000': demoRequestSelectGrantsWithPii(),
  // GYM-93's 20261019220000 changes policies only: it recreates five policies
  // on the financial tables and grants nothing. The reviewed column-scoped
  // SELECT grants are therefore the ones 20261019180000 introduced, and the
  // new catalog version must be pinned to the same column set, for the same
  // reason: a version that changes a grant must be re-pinned explicitly
  // instead of inheriting the previous one. Without this pin the verifier
  // expects NO column-scoped SELECT on private.demo_requests and
  // private.demo_request_receipts, which the real restricted runtime does not
  // have: it grants exactly these columns and no table-wide SELECT.
  '20261019220000': demoRequestSelectGrantsWithPii(),
  // GYM-78's 20261019230000 adds the private provisioning operation ledger
  // with a column-scoped SELECT grant on exactly the columns the Admin
  // boundary reads, and the column-scoped INSERT and UPDATE grants the
  // approval path needs. The new version must be re-pinned explicitly instead
  // of inheriting the previous one, because it changes a grant.
  '20261019230000': {
    ...demoRequestSelectGrantsWithPii(),
    'private.provisioning_operations': [
      'id', 'application_id', 'claimed_decision_version', 'organization_id',
      'reserved_principal_id', 'auth_user_id', 'membership_id', 'status', 'stage',
      'attempt', 'fence', 'lease_expires_at', 'held_at', 'failure_code',
      'credential_intent_status', 'credential_intent_generation',
      'credential_intent_at', 'created_at', 'updated_at',
    ],
  },
  // GYM-79 adds two private ledgers with narrow column-scoped SELECT grants.
  // It leaves the prior provisioning and demo-request read contracts intact,
  // so the generated 79 catalog pins each of those sets explicitly.
  '20261020000000': {
    'private.demo_requests': [...demoRequestSelectColumns, ...demoRequestPiiSelectColumns],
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
reviewedSelectColumns['20261020010000'] = reviewedSelectColumns['20261020000000'];
// Cutover removes INSERT; column-scoped SELECT remains unchanged.
reviewedSelectColumns['20261020020000'] = reviewedSelectColumns['20261020010000'];
// GYM-84 changes write grants and adds an edit-intent ledger without widening
// runtime SELECT visibility. Its cumulative catalog is produced by isolated CI.
reviewedSelectColumns['20261023010000'] = reviewedSelectColumns['20261020020000'];
// GYM-89 adds an assignment revision and narrow update grants; no runtime
// SELECT visibility changes, so the reviewed read surface is unchanged.
reviewedSelectColumns['20261023020000'] = reviewedSelectColumns['20261023010000'];
reviewedSelectColumns['20261023020001'] = {
  ...reviewedSelectColumns['20261023010000'],
  'private.credential_gates': [
    ...reviewedSelectColumns['20261023010000']['private.credential_gates'],
    'staff_operation_id',
  ],
  'private.credential_delivery_intents': [
    ...reviewedSelectColumns['20261023010000']['private.credential_delivery_intents'],
    'staff_operation_id',
  ],
};
reviewedSelectColumns['20261023030000'] = {
  ...reviewedSelectColumns['20261023020001'],
  // GYM-89's actor-bound preview receipt is read only through this projection.
  'private.staff_assignment_edit_intents': [
    'id', 'organization_id', 'staff_membership_id', 'actor_auth_user_id',
    'source_revision', 'custom_role_id', 'site_ids', 'role_permission_fingerprint',
    'expires_at', 'consumed_at', 'created_at',
  ],
};
// GYM-83 repair adds a Platform-Admin membership read policy; no SELECT grant
// or column visibility changes.
reviewedSelectColumns['20261023040000'] = reviewedSelectColumns['20261023030000'];
// GYM-96 changes the identity-bound gate and adds a minimal status function;
// table/column grants remain unchanged.
reviewedSelectColumns['20261024000000'] = reviewedSelectColumns['20261023040000'];
// First-site approval correction changes no runtime grants.
reviewedSelectColumns['20261029080543'] = reviewedSelectColumns['20261024000000'];
reviewedSelectColumns['20261122141115'] = reviewedSelectColumns['20261029080543'];
reviewedSelectColumns['20261122185855'] = reviewedSelectColumns['20261122141115'];
reviewedSelectColumns['20261122221037'] = reviewedSelectColumns['20261122185855'];
reviewedSelectColumns['20261122230156'] = reviewedSelectColumns['20261122221037'];
reviewedSelectColumns['20261123201503'] = reviewedSelectColumns['20261122230156'];
reviewedSelectColumns['20261128221426'] = reviewedSelectColumns['20261123201503'];
reviewedSelectColumns['20261129023853'] = reviewedSelectColumns['20261128221426'];
reviewedSelectColumns['20261205011137'] = reviewedSelectColumns['20261129023853'];
reviewedSelectColumns['20261207144412'] = reviewedSelectColumns['20261205011137'];
reviewedSelectColumns['20261212095226'] = reviewedSelectColumns['20261207144412'];
reviewedSelectColumns['20261212174312'] = reviewedSelectColumns['20261212095226'];
reviewedSelectColumns['20261212203752'] = reviewedSelectColumns['20261212174312'];
reviewedSelectColumns['20261212203753'] = reviewedSelectColumns['20261212203752'];
reviewedSelectColumns['20261213133832'] = {
  ...reviewedSelectColumns['20261212203753'],
  'private.provisioning_operations': [
    ...reviewedSelectColumns['20261212203753']['private.provisioning_operations'],
    'manual_owner_name', 'manual_owner_email',
  ],
};
reviewedSelectColumns['20261213211634'] = reviewedSelectColumns['20261213133832'];
reviewedSelectColumns['20261214085834'] = {
  ...reviewedSelectColumns['20261213211634'],
  'app.announcements': ['id', 'organization_id', 'title', 'body', 'published_at', 'withdrawn_at'],
};
reviewedSelectColumns['20261214102223'] = {
  ...reviewedSelectColumns['20261214085834'],
  'app.announcements': [...reviewedSelectColumns['20261214085834']['app.announcements'], 'created_by', 'publication_key'],
};
reviewedSelectColumns['20261216013713'] = reviewedSelectColumns['20261214102223'];
reviewedSelectColumns['20261216174345'] = reviewedSelectColumns['20261216013713'];
reviewedSelectColumns['20261217105023'] = {
  ...reviewedSelectColumns['20261216174345'],
  'app.announcements': [...reviewedSelectColumns['20261216174345']['app.announcements'], 'targeted', 'expires_at'],
  'app.announcement_sites': ['organization_id', 'announcement_id', 'site_id'],
};
reviewedSelectColumns['20261217113958'] = {
  ...reviewedSelectColumns['20261217105023'],
  'app.announcements': [...reviewedSelectColumns['20261217105023']['app.announcements'], 'priority'],
};
reviewedSelectColumns['20261217140000'] = reviewedSelectColumns['20261217113958'];
reviewedSelectColumns['20261217150000'] = reviewedSelectColumns['20261217140000'];
reviewedSelectColumns['20261218193644'] = reviewedSelectColumns['20261217150000'];
reviewedSelectColumns['20261219090000'] = reviewedSelectColumns['20261218193644'];
reviewedSelectColumns['20261219115146'] = reviewedSelectColumns['20261219090000'];
reviewedSelectColumns['20261220182648'] = reviewedSelectColumns['20261219115146'];
reviewedSelectColumns['20261220182652'] = reviewedSelectColumns['20261220182648'];
reviewedSelectColumns['20261221225005'] = reviewedSelectColumns['20261220182652'];
reviewedSelectColumns['20261221225010'] = reviewedSelectColumns['20261221225005'];
reviewedSelectColumns['20261222105715'] = reviewedSelectColumns['20261221225010'];
reviewedSelectColumns['20261222105720'] = reviewedSelectColumns['20261222105715'];
reviewedSelectColumns['20261222215217'] = reviewedSelectColumns['20261222105720'];
reviewedSelectColumns['20261223014500'] = reviewedSelectColumns['20261222215217'];
reviewedSelectColumns['20261223014539'] = reviewedSelectColumns['20261223014500'];
reviewedSelectColumns['20261223235800'] = {
  ...reviewedSelectColumns['20261223014539'],
  'app.announcements': [...reviewedSelectColumns['20261223014539']['app.announcements'], 'audience_kind'],
  'app.announcement_people': ['organization_id', 'announcement_id', 'staff_membership_id'],
  'app.announcement_roles': ['organization_id', 'announcement_id', 'role_id'],
};
reviewedSelectColumns['20261224072227'] = {
  ...reviewedSelectColumns['20261223235800'],
  'app.announcements': [...reviewedSelectColumns['20261223235800']['app.announcements'], 'reads_tracked'],
  'app.announcement_reads': ['organization_id', 'announcement_id', 'staff_membership_id', 'read_at'],
};
reviewedSelectColumns['20261225100557'] = reviewedSelectColumns['20261224072227'];
reviewedSelectColumns['20261226113119'] = reviewedSelectColumns['20261225100557'];
reviewedSelectColumns['20261227112300'] = reviewedSelectColumns['20261226113119'];
reviewedSelectColumns['20261227133956'] = reviewedSelectColumns['20261227112300'];
reviewedSelectColumns['20261227230805'] = reviewedSelectColumns['20261227133956'];
reviewedSelectColumns['20261228005500'] = {
  ...reviewedSelectColumns['20261227230805'],
  'private.audit_events': [
    'id', 'event_type', 'actor_auth_user_id', 'organization_id', 'resource_type', 'resource_id',
    'metadata', 'created_at', 'history_category', 'site_id', 'member_id', 'member_code',
  ],
  'private.audit_event_personal_values': ['event_id', 'organization_id', 'member_id', 'personal_values'],
};
reviewedSelectColumns['20261228014000'] = reviewedSelectColumns['20261228005500'];
reviewedSelectColumns['20261228024000'] = reviewedSelectColumns['20261228014000'];
reviewedSelectColumns['20261228064000'] = {
  ...reviewedSelectColumns['20261228024000'],
  'app.member_reminders': [
    'id', 'organization_id', 'customer_id', 'kind', 'language', 'subject_date', 'sent_at', 'sent_by_name',
  ],
};
reviewedSelectColumns['20261228073000'] = {
  ...reviewedSelectColumns['20261228064000'],
  'app.organization_message_texts': ['organization_id', 'message', 'language', 'body', 'closing'],
};
reviewedSelectColumns['20261228113000'] = reviewedSelectColumns['20261228073000'];
reviewedSelectColumns['20261228123118'] = {
  ...reviewedSelectColumns['20261228113000'],
  'app.staff_notifications': [
    'id', 'organization_id', 'staff_membership_id', 'site_id', 'message', 'link', 'created_at', 'read_at',
  ],
  'private.platform_notifications': ['id', 'auth_user_id', 'message', 'link', 'created_at', 'read_at'],
};
reviewedSelectColumns['20261228125125'] = {
  ...reviewedSelectColumns['20261228123118'],
  'app.gym_subscriptions': [
    'id', 'organization_id', 'plan_id', 'plan_name', 'price_minor', 'duration_months', 'member_limit', 'is_trial',
    'starts_at', 'ends_at', 'cancelled_at', 'created_by_auth_user_id', 'created_at',
  ],
  'private.gymtrack_plans': [
    'id', 'name', 'price_minor', 'duration_months', 'member_limit', 'is_active', 'created_at', 'updated_at',
  ],
};
reviewedSelectColumns['20261228131059'] = reviewedSelectColumns['20261228125125'];
reviewedSelectColumns['20261228140000'] = {
  ...reviewedSelectColumns['20261228131059'],
  'app.gym_subscriptions': [
    ...reviewedSelectColumns['20261228125125']['app.gym_subscriptions'],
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
reviewedSelectColumns['20261228150000'] = reviewedSelectColumns['20261228140000'];
reviewedSelectColumns['20261228160000'] = reviewedSelectColumns['20261228150000'];
reviewedSelectColumns['20261228170000'] = reviewedSelectColumns['20261228150000'];
reviewedSelectColumns['20261228190000'] = reviewedSelectColumns['20261228150000'];
reviewedSelectColumns['20261229020000'] = {
  ...reviewedSelectColumns['20261228190000'],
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
reviewedSelectColumns['20261229030000'] = reviewedSelectColumns['20261229020000'];
reviewedSelectColumns['20261229040000'] = {
  ...reviewedSelectColumns['20261229030000'],
  'app.member_import_drafts': [
    ...reviewedSelectColumns['20261229030000']['app.member_import_drafts'],
    'confirmed_at', 'preview_counts', 'run_token', 'run_lease_until', 'imported_count',
    'refused_count', 'skipped_count', 'waiting_count',
  ],
  'app.member_import_rows': [
    ...reviewedSelectColumns['20261229030000']['app.member_import_rows'],
    'outcome', 'refusal_reason', 'customer_id',
  ],
};
reviewedSelectColumns['20261229050000'] = {
  ...reviewedSelectColumns['20261229040000'],
  'app.organization_setup_checklists': ['organization_id', 'hidden', 'skipped_staff'],
};
reviewedSelectColumns['20261229102208'] = reviewedSelectColumns['20261229050000'];
reviewedSelectColumns['20261229160000'] = reviewedSelectColumns['20261229102208'];
reviewedSelectColumns['20261229210000'] = reviewedSelectColumns['20261229160000'];
reviewedSelectColumns['20261229223000'] = {
  ...reviewedSelectColumns['20261229210000'],
  'private.gym_subscription_extensions': [
    ...reviewedSelectColumns['20261229210000']['private.gym_subscription_extensions'], 'trial_previous', 'trial_deadline',
  ],
};
reviewedSelectColumns['20261229231037'] = reviewedSelectColumns['20261229223000'];
reviewedSelectColumns['20261229233000'] = reviewedSelectColumns['20261229231037'];
reviewedSelectColumns['20261230003000'] = {
  ...reviewedSelectColumns['20261229233000'],
  'app.member_import_drafts': [
    ...reviewedSelectColumns['20261229233000']['app.member_import_drafts'],
    'last_saved_at', 'undo_started_at', 'undone_at', 'undo_removed_count', 'undo_kept_count',
  ],
};
reviewedSelectColumns['20261230013000'] = reviewedSelectColumns['20261230003000'];
reviewedSelectColumns['20261230023000'] = reviewedSelectColumns['20261230013000'];
reviewedSelectColumns['20261230033000'] = reviewedSelectColumns['20261230023000'];
reviewedSelectColumns['20261230103000'] = reviewedSelectColumns['20261230033000'];
reviewedSelectColumns['20261230123000'] = reviewedSelectColumns['20261230103000'];
reviewedSelectColumns['20261230143000'] = reviewedSelectColumns['20261230123000'];
reviewedSelectColumns['20261230163000'] = reviewedSelectColumns['20261230143000'];
reviewedSelectColumns['20261230183000'] = {
  ...reviewedSelectColumns['20261230163000'],
  'app.member_import_drafts': [...reviewedSelectColumns['20261230163000']['app.member_import_drafts'], 'prepared'],
};
reviewedSelectColumns['20261230213000'] = reviewedSelectColumns['20261230183000'];
reviewedSelectColumns['20261230233000'] = {
  ...reviewedSelectColumns['20261230213000'],
  'app.offers': [
    'id', 'organization_id', 'name', 'audience', 'reduction', 'amount_minor', 'percent_off', 'starts_on', 'ends_on',
    'stopped_at', 'created_at',
  ],
  'app.offer_plans': ['organization_id', 'offer_id', 'membership_plan_id'],
  'app.organization_setup_checklists': [
    ...reviewedSelectColumns['20261230213000']['app.organization_setup_checklists'], 'skipped_offers',
  ],
};
reviewedSelectColumns['20261231013000'] = reviewedSelectColumns['20261230233000'];
reviewedSelectColumns['20261231033000'] = {
  ...reviewedSelectColumns['20261231013000'],
  'app.organization_insurance_settings': ['organization_id', 'enabled', 'kind', 'price_minor', 'required'],
  'app.organization_setup_checklists': [...reviewedSelectColumns['20261231013000']['app.organization_setup_checklists'], 'skipped_insurance'],
};
reviewedSelectColumns['20261231053000'] = {
  ...reviewedSelectColumns['20261231033000'],
  'app.member_insurance_periods': ['id', 'organization_id', 'customer_id', 'payment_id', 'payment_position', 'kind', 'price_minor', 'starts_on', 'ends_on', 'cancelled_at'],
};
reviewedSelectColumns['20261231073000'] = {
  ...reviewedSelectColumns['20261231053000'],
  'app.member_insurance_periods': [...reviewedSelectColumns['20261231053000']['app.member_insurance_periods'], 'source_period_id'],
};
reviewedSelectColumns['20261231073100'] = reviewedSelectColumns['20261231073000'];
reviewedSelectColumns['20261231093000'] = {
  ...reviewedSelectColumns['20261231073100'],
  'app.organization_fees': ['id', 'organization_id', 'name', 'price_minor', 'required', 'repeatable', 'active', 'created_at', 'updated_at'],
  'app.organization_setup_checklists': [...reviewedSelectColumns['20261231073100']['app.organization_setup_checklists'], 'skipped_fees'],
};
reviewedSelectColumns['20261231113000'] = {
  ...reviewedSelectColumns['20261231093000'],
  'app.member_fee_payments': ['id','organization_id','customer_id','fee_id','payment_id','payment_position','name','quantity','unit_minor','amount_minor','once_only','source_period_id','recorded_at','cancelled_at'],
};
reviewedSelectColumns['20261231133000'] = {
  ...reviewedSelectColumns['20261231113000'],
  'app.payment_receipts': ['organization_id','payment_id','receipt_number','member_id','member_name','member_first_name','member_last_name','member_code','gym_name','collected_site_id','site_name','collector_name','source_period_id','plan_name','period_start','period_end','membership_free','names_copied_on'],
};
reviewedSelectColumns['20261231133100'] = reviewedSelectColumns['20261231133000'];
reviewedSelectColumns['20261231153000'] = reviewedSelectColumns['20261231133100'];
reviewedSelectColumns['20261231183903'] = reviewedSelectColumns['20261231153000'];
reviewedSelectColumns['20261231184902'] = reviewedSelectColumns['20261231183903'];
reviewedSelectColumns['20261231190403'] = reviewedSelectColumns['20261231184902'];
reviewedSelectColumns['20261231190617'] = reviewedSelectColumns['20261231190403'];
reviewedSelectColumns['20261231205100'] = {
  ...reviewedSelectColumns['20261231190617'],
  'app.organization_setup_checklists': [...reviewedSelectColumns['20261231190617']['app.organization_setup_checklists'], 'skipped_schedule'],
};
reviewedSelectColumns['20261231232600'] = reviewedSelectColumns['20261231205100'];
reviewedSelectColumns['20270101012000'] = reviewedSelectColumns['20261231232600'];
reviewedSelectColumns['20270101013700'] = reviewedSelectColumns['20270101012000'];

/**
 * The reviewed column-scoped SELECT pins of one catalog version.
 *
 * The lookup is explicit per version and never falls back to the previous
 * version: a version that no reviewed migration pinned has NO pin, so a future
 * candidate cannot silently inherit an expectation it never earned.
 */
reviewedSelectColumns['20270101015000'] = reviewedSelectColumns['20270101013700'];
reviewedSelectColumns['20270101020500'] = reviewedSelectColumns['20270101015000'];
reviewedSelectColumns['20270101033000'] = reviewedSelectColumns['20270101020500'];
reviewedSelectColumns['20270101050000'] = reviewedSelectColumns['20270101033000'];

export function reviewedSelectColumnsFor(catalogVersion) {
  return reviewedSelectColumns[catalogVersion];
}

function expectedTables(catalog, catalogVersion) {
  const canonical = catalog.runtime;
  const scopedSelect = reviewedSelectColumns[catalogVersion] ?? {};
  return [
    ...canonical.grants.map(row => ({ schema: 'app', ...row })),
    ...canonical.privatePrivileges.map(row => ({ schema: 'private', updateColumns: [], ...row })),
  ].map(row => {
    const sourceColumns = row.schema === 'app' ? catalog.businessCatalog.columns : catalog.adminCatalog.columns;
    const columns = sourceColumns.filter(column => column.name === row.name).map(column => column.column);
    return {
      schema: row.schema,
      name: row.name,
      rls: true,
      forceRls: true,
      effectiveRls: true,
      ownsTable: false,
      select: row.select,
      insert: row.insert,
      update: row.update,
      delete: row.delete,
      truncate: false,
      references: false,
      trigger: false,
      selectColumns: scopedSelect[`${row.schema}.${row.name}`]
        ? columns.filter(column => scopedSelect[`${row.schema}.${row.name}`].includes(column))
        : row.select ? columns : [],
      insertColumns: row.insert ? (row.insertColumns ?? columns) : (row.insertColumns ?? []),
      updateColumns: row.update ? columns : row.updateColumns,
      referenceColumns: [],
    };
  }).sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`));
}

export function verifyRuntimeProof(proof, catalogVersion = latestRuntimeCatalogVersion) {
  const catalog = loadCatalog(catalogVersion);
  const canonical = catalog.runtime;
  // postgres-js Result arrays have a custom prototype; compare plain catalog data.
  proof = JSON.parse(JSON.stringify(proof));
  assert.equal(proof.identity?.current_user, 'gymtrack_runtime', 'Unexpected current_user');
  assert.equal(proof.identity?.session_user, 'gymtrack_runtime', 'Unexpected session_user');
  for (const key of ['rolsuper', 'rolbypassrls', 'rolcreatedb', 'rolcreaterole', 'rolreplication']) {
    assert.equal(proof.identity[key], false, `Runtime role must not have ${key}`);
  }
  assert.deepEqual(proof.schemas, [
    { name: 'app', usage: true, create: false },
    { name: 'private', usage: canonical.privateSchemaUsage, create: canonical.privateSchemaCreate },
  ]);
  for (const row of proof.tables) {
    assert.equal(typeof row.owner, 'string', `Missing owner for ${row.schema}.${row.name}`);
    assert.notEqual(row.owner, 'gymtrack_runtime', `Runtime owns ${row.schema}.${row.name}`);
  }
  const privileges = proof.tables.map(({ owner: _owner, ...row }) => row);
  const expected = expectedTables(catalog, catalogVersion);
  const mismatches = privileges.filter((row) => {
    const match = expected.find((entry) => entry.schema === row.schema && entry.name === row.name);
    return JSON.stringify(row) !== JSON.stringify(match);
  }).map((row) => ({ actual: row, expected: expected.find((entry) => entry.schema === row.schema && entry.name === row.name) }));
  assert.deepEqual(privileges, expected);
  return true;
}
