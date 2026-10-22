/**
 * Verify the generated GYM-79 cumulative catalog against its forward migration.
 * The catalog itself must come from isolated PostgreSQL generation; this
 * bounded verifier checks that the generated artifact carries the gate,
 * delivery-intent and restrictive-policy declarations this migration adds.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const businessTables = [
  'organizations', 'sites', 'site_assignments', 'staff_memberships', 'customers',
  'membership_plans', 'memberships', 'membership_periods', 'payments',
  'period_settlements', 'payment_reversals', 'staff_roles',
  'staff_role_permissions',
];
const privateTables = ['credential_gates', 'credential_delivery_intents'];
const privatePolicies = [
  'credential_gates_self_or_admin_select',
  'credential_gates_platform_admin_insert',
  'credential_gates_self_or_admin_update',
  'credential_delivery_intents_platform_admin_select',
  'credential_delivery_intents_platform_admin_insert',
  'credential_delivery_intents_platform_admin_update',
];

const businessPolicy = (catalog, table) => (catalog.policies ?? []).find(
  (policy) => policy.policyname === 'credential_gate_business_access' && policy.tablename === table,
);
const privatePolicy = (catalog, name) => (catalog.adminCatalog?.policies ?? []).find(
  (policy) => policy.policyname === name,
);

export function verifyCredentialOnboardingCandidateCatalog({ generated, previous, migration }) {
  for (const table of privateTables) {
    assert.ok(migration.includes(`CREATE TABLE private.${table}`), `migration does not create private.${table}`);
    const generatedTable = generated.adminCatalog?.tables?.find((row) => row.name === table);
    assert.ok(generatedTable, `generated catalog has no private.${table}`);
    assert.equal(generatedTable.rls, true, `private.${table} must have RLS enabled`);
    assert.equal(generatedTable.force_rls, true, `private.${table} must FORCE RLS`);
    assert.equal(previous.adminCatalog?.tables?.some((row) => row.name === table), false,
      `previous catalog already has private.${table}`);

    const privileges = generated.runtime?.privatePrivileges?.find((row) => row.name === table);
    assert.ok(privileges, `generated catalog has no runtime privilege row for ${table}`);
    assert.equal(privileges.select, false, `${table} must not have table-wide SELECT`);
    assert.equal(privileges.insert, false, `${table} must not have table-wide INSERT`);
    assert.equal(privileges.update, false, `${table} must not have table-wide UPDATE`);
    assert.equal(privileges.delete, false, `${table} must not be deletable by the runtime`);
  }

  for (const table of businessTables) {
    const policy = businessPolicy(generated, table);
    assert.ok(policy, `generated catalog has no credential gate policy on app.${table}`);
    assert.equal(policy.permissive, 'RESTRICTIVE', `app.${table} gate policy must be restrictive`);
    assert.equal(policy.cmd, 'ALL', `app.${table} gate policy must cover every command`);
    assert.deepEqual(policy.roles, ['gymtrack_runtime'], `app.${table} gate policy must be runtime-only`);
    assert.match(policy.qual ?? '', /credential_gate_allows_business_access/,
      `app.${table} gate policy has no USING predicate`);
    assert.match(policy.with_check ?? '', /credential_gate_allows_business_access/,
      `app.${table} gate policy has no WITH CHECK predicate`);
    assert.equal(businessPolicy(previous, table), undefined,
      `previous catalog already has the app.${table} gate policy`);
  }

  for (const name of privatePolicies) {
    assert.ok(migration.includes(`CREATE POLICY ${name}`), `migration does not create ${name}`);
    assert.ok(privatePolicy(generated, name), `generated catalog has no policy ${name}`);
    assert.equal(privatePolicy(previous, name), undefined, `previous catalog already has ${name}`);
  }

  const helper = generated.adminCatalog?.functions?.find(
    (row) => row.name === 'credential_gate_allows_business_access',
  );
  assert.ok(helper, 'generated catalog has no credential gate backstop function');
  assert.equal(helper.arguments, '', 'credential gate helper signature must have no arguments');
  assert.equal(helper.security_definer, true, 'credential gate helper must be SECURITY DEFINER');
  assert.ok(helper.configuration?.includes('search_path=pg_catalog'),
    'credential gate helper must pin search_path');
  assert.match(helper.source ?? '', /credential_gates/,
    'credential gate helper must consult the durable gate');
  assert.match(helper.source ?? '', /gate\.state\s*<>\s*'completed'/,
    'credential gate helper must keep every non-completed identity behind the RLS backstop');
  const eligibility = generated.adminCatalog?.functions?.find(
    (row) => row.name === 'credential_owner_eligibility',
  );
  assert.ok(eligibility, 'generated catalog has no gated Owner eligibility helper');
  assert.equal(eligibility.arguments, 'p_auth_user_id uuid, p_organization_id uuid',
    'Owner eligibility helper must keep its inspected identity and organization signature');
  assert.equal(eligibility.security_definer, true, 'Owner eligibility helper must be SECURITY DEFINER');
  assert.ok(eligibility.configuration?.includes('search_path=pg_catalog'),
    'Owner eligibility helper must pin search_path');
  assert.match(eligibility.source ?? '', /FOR SHARE/,
    'Owner eligibility helper must lock live Owner and organization rows');
  assert.ok(migration.includes('GRANT EXECUTE ON FUNCTION private.credential_owner_eligibility(uuid, uuid) TO gymtrack_runtime'),
    'runtime must be able to call the narrow Owner eligibility helper');
  assert.ok(migration.includes('FORCE ROW LEVEL SECURITY'), 'migration must FORCE row security');

  const gateTransition = generated.adminCatalog?.functions?.find(
    (row) => row.name === 'require_credential_gate_transition',
  );
  assert.ok(gateTransition, 'generated catalog has no credential gate transition trigger');
  assert.equal(gateTransition.arguments, '', 'credential gate transition trigger signature must have no arguments');
  assert.equal(gateTransition.security_definer, false,
    'credential gate transition trigger must run with invoker privileges');
  assert.ok(gateTransition.configuration?.includes('search_path=pg_catalog'),
    'credential gate transition trigger must pin search_path');
  assert.match(gateTransition.source ?? '', /ERRCODE\s*=\s*'42501'/,
    'credential gate transition trigger must fail closed with insufficient-privilege errors');
  const intentTransition = generated.adminCatalog?.functions?.find(
    (row) => row.name === 'require_credential_intent_transition',
  );
  assert.ok(intentTransition, 'generated catalog has no delivery intent transition trigger');
  assert.equal(intentTransition.arguments, '', 'delivery intent transition trigger signature must have no arguments');
  assert.equal(intentTransition.security_definer, false,
    'delivery intent transition trigger must run with invoker privileges');
  assert.ok(intentTransition.configuration?.includes('search_path=pg_catalog'),
    'delivery intent transition trigger must pin search_path');
  assert.match(intentTransition.source ?? '', /ERRCODE\s*=\s*'42501'/,
    'delivery intent transition trigger must fail closed with insufficient-privilege errors');

  return { privateTables, businessPolicies: businessTables.length, privatePolicies: privatePolicies.length };
}

function main() {
  const [generatedPath, previousPath, migrationPath] = process.argv.slice(2);
  if (!generatedPath || !previousPath || !migrationPath) {
    console.error('Usage: node scripts/db/verify-credential-onboarding-candidate-catalog.mjs <generated> <previous> <migration>');
    process.exit(2);
  }
  const verified = verifyCredentialOnboardingCandidateCatalog({
    generated: JSON.parse(readFileSync(generatedPath, 'utf8')),
    previous: JSON.parse(readFileSync(previousPath, 'utf8')),
    migration: readFileSync(migrationPath, 'utf8'),
  });
  console.log(`Credential candidate catalog verified: ${verified.businessPolicies} restrictive business policies, ${verified.privatePolicies} private policies, ${verified.privateTables.join(' and ')}.`);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) main();
