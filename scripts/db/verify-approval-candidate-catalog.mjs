/**
 * Verify the GENERATED approval candidate catalog against its migration.
 *
 * This is the GYM-78 counterpart of `verify-candidate-catalog.mjs`, which stays
 * the verifier of the membership-permissions candidate. It is deliberately NOT
 * a general SQL parser: the candidate is bounded, and the expectation for
 * every object the migration declares is written out explicitly.
 *
 * The GYM-78 candidate (20261019230000) declares:
 *
 *   private.provisioning_operations  the durable operation ledger, with
 *                                     ENABLE and FORCE row level security;
 *   approved_request_owner_insert     the narrow Owner INSERT policy on
 *                                     app.staff_memberships, keyed on the
 *                                     operation row;
 *   provisioning_operations_*         the three Platform Admin policies of the
 *                                     ledger;
 *
 * and it grants the runtime narrow column privileges on the ledger.
 *
 * Each required object is validated on its own, so a correct qual cannot hide
 * a missing or wrong with_check, and a missing predicate cannot hide behind a
 * correct one. A candidate that does not differ from the previous version's
 * would mean the migration change is not captured.
 *
 * Usage:
 *   node scripts/db/verify-approval-candidate-catalog.mjs [generated] [previous] [migration]
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** The ledger table the candidate must declare. */
const LEDGER_TABLE = 'provisioning_operations';

/** The columns the migration grants the runtime on the ledger. */
const LEDGER_INSERT_COLUMNS = [
  'id',
  'application_id',
  'claimed_decision_version',
  'organization_id',
  'reserved_principal_id',
  'status',
  'stage',
  'attempt',
  'fence',
  'lease_expires_at',
];

const LEDGER_UPDATE_COLUMNS = [
  'status',
  'stage',
  'attempt',
  'fence',
  'lease_expires_at',
  'held_at',
  'failure_code',
  'auth_user_id',
  'membership_id',
  'credential_intent_status',
  'credential_intent_generation',
  'credential_intent_at',
  'updated_at',
];

/** The policies the candidate must carry, each with the exact shape it needs. */
export const expectedApprovalPolicies = Object.freeze([
  Object.freeze({
    policyname: 'approved_request_owner_insert',
    tablename: 'staff_memberships',
    cmd: 'INSERT',
    requiredFields: Object.freeze(['with_check']),
    markers: Object.freeze([
      'private.provisioning_operations',
      'auth_user_id',
      'organization_id',
      'application_id',
      "'owner'",
      "'approved'",
    ]),
  }),
  Object.freeze({
    policyname: 'provisioning_operations_platform_admin_select',
    tablename: LEDGER_TABLE,
    cmd: 'SELECT',
    requiredFields: Object.freeze(['qual']),
    markers: Object.freeze(['private.platform_admins', 'gymtrack.auth_user_id']),
  }),
  Object.freeze({
    policyname: 'provisioning_operations_platform_admin_insert',
    tablename: LEDGER_TABLE,
    cmd: 'INSERT',
    requiredFields: Object.freeze(['with_check']),
    markers: Object.freeze(['private.platform_admins', 'gymtrack.auth_user_id']),
  }),
  Object.freeze({
    policyname: 'provisioning_operations_platform_admin_update',
    tablename: LEDGER_TABLE,
    cmd: 'UPDATE',
    requiredFields: Object.freeze(['qual', 'with_check']),
    markers: Object.freeze(['private.platform_admins', 'gymtrack.auth_user_id']),
  }),
]);

/**
 * The policies of the candidate.
 *
 * The catalog keeps the business-schema policies in `policies` and the
 * private-schema policies in `adminCatalog.policies`, so a lookup searches
 * both.
 */
const policyOf = (catalog, policyname) =>
  (catalog.policies ?? []).find((policy) => policy.policyname === policyname) ??
  (catalog.adminCatalog?.policies ?? []).find((policy) => policy.policyname === policyname);

const tableOf = (catalog, name) =>
  (catalog.adminCatalog?.tables ?? []).find((table) => table.name === name);

const constraintOf = (catalog, constraintName) =>
  (catalog.adminCatalog?.constraints ?? []).find(
    (row) => row.constraint_name === constraintName,
  );

const privilegeOf = (catalog, name) =>
  (catalog.runtime?.privatePrivileges ?? []).find((row) => row.name === name);

/**
 * Check ONE rendered predicate of a policy.
 *
 * The field must be present as a nonempty string and must carry every marker
 * the migration declares for that predicate.
 */
function assertPredicateField(policy, field, entry) {
  const label = `${entry.policyname}.${field}`;
  const value = policy[field];
  assert.equal(
    typeof value,
    'string',
    `${label} is not a rendered predicate: the registered migration declares one`,
  );
  assert.ok(value.trim().length > 0, `${label} is empty: the registered migration declares a predicate`);
  for (const marker of entry.markers) {
    assert.ok(value.includes(marker), `${label} does not carry ${marker}`);
  }
}

/**
 * Check a generated catalog against the migration that declares it.
 *
 * Throws with a precise reason on the first failure.
 */
export function verifyApprovalCandidateCatalog({ generated, previous, migration }) {
  // The migration must declare the ledger and its policy.
  assert.ok(
    migration.includes('CREATE TABLE private.provisioning_operations'),
    'the migration does not declare private.provisioning_operations',
  );
  assert.ok(
    migration.includes('CREATE POLICY approved_request_owner_insert ON app.staff_memberships'),
    'the migration does not declare approved_request_owner_insert on app.staff_memberships',
  );

  // The ledger exists, with row level security forced.
  const ledger = tableOf(generated, LEDGER_TABLE);
  assert.ok(ledger, `the generated catalog has no table ${LEDGER_TABLE}`);
  assert.equal(ledger.schema, 'private', `${LEDGER_TABLE} must live in the private schema`);
  assert.equal(ledger.rls, true, `${LEDGER_TABLE} must enable row level security`);
  assert.equal(ledger.force_rls, true, `${LEDGER_TABLE} must force row level security`);

  // The FIRST principal binding is restricted to the reserved principal id.
  // The write-once trigger alone would still let an eligible Admin's runtime
  // transaction bind an unrelated pre-existing principal as the first value.
  const binding = constraintOf(generated, 'provisioning_operations_principal_binding_check');
  assert.ok(
    binding,
    `the generated catalog has no ${LEDGER_TABLE}_principal_binding_check constraint`,
  );
  assert.match(
    binding.definition,
    /CHECK/i,
    'the principal binding constraint must be a CHECK',
  );
  assert.match(
    binding.definition,
    /auth_user_id/i,
    'the principal binding constraint must name auth_user_id',
  );
  assert.match(
    binding.definition,
    /reserved_principal_id/i,
    'the principal binding constraint must bind the recorded id to the reserved id',
  );
  assert.equal(
    constraintOf(previous, 'provisioning_operations_principal_binding_check'),
    undefined,
    'the previous catalog already carries the principal binding constraint: the candidate does not describe the migration',
  );

  // The runtime holds narrow column privileges and no delete.
  const privilege = privilegeOf(generated, LEDGER_TABLE);
  assert.ok(privilege, `the generated catalog has no runtime privileges for ${LEDGER_TABLE}`);
  assert.equal(privilege.delete, false, `${LEDGER_TABLE} must not be deletable by the runtime`);
  assert.equal(privilege.update, false, `${LEDGER_TABLE} must not carry a table-wide UPDATE`);
  const byColumnName = (a, b) => a.localeCompare(b);

  assert.deepEqual(
    [...(privilege.insertColumns ?? [])].sort(byColumnName),
    [...LEDGER_INSERT_COLUMNS].sort(byColumnName),
    `${LEDGER_TABLE} must grant exactly the reviewed INSERT columns`,
  );
  assert.deepEqual(
    [...(privilege.updateColumns ?? [])].sort(byColumnName),
    [...LEDGER_UPDATE_COLUMNS].sort(byColumnName),
    `${LEDGER_TABLE} must grant exactly the reviewed UPDATE columns`,
  );

  for (const entry of expectedApprovalPolicies) {
    const policy = policyOf(generated, entry.policyname);
    assert.ok(policy, `the generated catalog has no policy ${entry.policyname}`);
    assert.equal(policy.tablename, entry.tablename, `${entry.policyname} belongs to another table`);
    assert.equal(policy.cmd, entry.cmd, `${entry.policyname} must be a ${entry.cmd} policy`);
    assert.equal(policy.permissive, 'PERMISSIVE', `${entry.policyname} must stay permissive`);
    assert.deepEqual(
      policy.roles,
      ['gymtrack_runtime'],
      `${entry.policyname} must stay restricted to the runtime role`,
    );

    for (const field of entry.requiredFields) {
      assertPredicateField(policy, field, entry);
    }

    // The policy must be new: the previous version has none of them.
    const before = policyOf(previous, entry.policyname);
    assert.equal(
      before,
      undefined,
      `${entry.policyname} already exists in the previous catalog: the candidate does not describe the migration`,
    );
  }

  // The previous version has no ledger at all.
  assert.equal(
    tableOf(previous, LEDGER_TABLE),
    undefined,
    `the previous catalog already has ${LEDGER_TABLE}: the candidate does not describe the migration`,
  );

  return expectedApprovalPolicies.map((entry) => entry.policyname);
}

function main() {
  const [generatedPath, previousPath, migrationPath] = process.argv.slice(2);
  if (!generatedPath || !previousPath || !migrationPath) {
    console.error(
      'Usage: node scripts/db/verify-approval-candidate-catalog.mjs <generated> <previous> <migration>',
    );
    process.exit(2);
  }
  const verified = verifyApprovalCandidateCatalog({
    generated: JSON.parse(readFileSync(generatedPath, 'utf8')),
    previous: JSON.parse(readFileSync(previousPath, 'utf8')),
    migration: readFileSync(migrationPath, 'utf8'),
  });
  console.log(
    `Approval candidate catalog verified: ${verified.length} policies carry their own shape ` +
      `(${verified.join(', ')}).`,
  );
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
