import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { verifyCredentialOnboardingCandidateCatalog } from './verify-credential-onboarding-candidate-catalog.mjs';

const previous = JSON.parse(readFileSync(new URL('./catalogs/20261019230000.json', import.meta.url), 'utf8'));
const migration = readFileSync(new URL('../../supabase/migrations/20261020000000_credential_onboarding.sql', import.meta.url), 'utf8');
const businessTables = [
  'organizations', 'sites', 'site_assignments', 'staff_memberships', 'customers', 'membership_plans',
  'memberships', 'membership_periods', 'payments', 'period_settlements',
  'payment_reversals', 'staff_roles', 'staff_role_permissions',
];
const privateTables = ['credential_gates', 'credential_delivery_intents'];
const privatePolicyNames = [
  'credential_gates_self_or_admin_select', 'credential_gates_platform_admin_insert',
  'credential_gates_self_or_admin_update', 'credential_delivery_intents_platform_admin_select',
  'credential_delivery_intents_platform_admin_insert', 'credential_delivery_intents_platform_admin_update',
];

// This is an in-memory structural fixture only. It is never written as a
// catalog artifact; CircleCI's isolated PostgreSQL job generates that file.
function candidateFixture() {
  const generated = structuredClone(previous);
  generated.adminCatalog.tables.push(...privateTables.map((name) => ({ name, rls: true, force_rls: true })));
  generated.adminCatalog.policies.push(...privatePolicyNames.map((policyname) => ({ policyname })));
  generated.adminCatalog.functions.push({
    name: 'credential_gate_allows_business_access',
    arguments: '',
    security_definer: true,
    configuration: ['search_path=pg_catalog'],
    source: "SELECT NOT EXISTS (SELECT FROM private.credential_gates gate WHERE gate.state <> 'completed')",
  });
  generated.adminCatalog.functions.push({
    name: 'credential_owner_eligibility',
    arguments: 'p_auth_user_id uuid, p_organization_id uuid',
    security_definer: true,
    configuration: ['search_path=pg_catalog'],
    source: 'SELECT owner FOR SHARE; SELECT organization FOR SHARE',
  });
  generated.adminCatalog.functions.push(
    {
      name: 'require_credential_gate_transition',
      arguments: '',
      security_definer: false,
      configuration: ['search_path=pg_catalog'],
      source: "RAISE EXCEPTION USING ERRCODE = '42501'",
    },
    {
      name: 'require_credential_intent_transition',
      arguments: '',
      security_definer: false,
      configuration: ['search_path=pg_catalog'],
      source: "RAISE EXCEPTION USING ERRCODE = '42501'",
    },
  );
  generated.runtime.privatePrivileges.push(...privateTables.map((name) => ({
    name, select: false, insert: false, update: false, delete: false,
  })));
  generated.policies.push(...businessTables.map((tablename) => ({
    tablename,
    policyname: 'credential_gate_business_access',
    permissive: 'RESTRICTIVE',
    roles: ['gymtrack_runtime'],
    cmd: 'ALL',
    qual: 'private.credential_gate_allows_business_access()',
    with_check: 'private.credential_gate_allows_business_access()',
  })));
  return generated;
}

test('accepts the required GYM-79 objects in a structural generated-catalog fixture', () => {
  const result = verifyCredentialOnboardingCandidateCatalog({
    generated: candidateFixture(), previous, migration,
  });
  assert.deepEqual(result, {
    privateTables,
    businessPolicies: businessTables.length,
    privatePolicies: privatePolicyNames.length,
  });
});

test('rejects a candidate that omits a restrictive business gate policy', () => {
  const generated = candidateFixture();
  generated.policies = generated.policies.filter((policy) =>
    !(policy.policyname === 'credential_gate_business_access' && policy.tablename === 'payments'));
  assert.throws(
    () => verifyCredentialOnboardingCandidateCatalog({ generated, previous, migration }),
    /no credential gate policy on app\.payments/,
  );
});

test('rejects a candidate that grants table-wide access to a private gate', () => {
  const generated = candidateFixture();
  generated.runtime.privatePrivileges.find((row) => row.name === 'credential_gates').select = true;
  assert.throws(
    () => verifyCredentialOnboardingCandidateCatalog({ generated, previous, migration }),
    /credential_gates must not have table-wide SELECT/,
  );
});

test('rejects a credential transition trigger that can bypass invoker checks', () => {
  const generated = candidateFixture();
  generated.adminCatalog.functions.find(
    (row) => row.name === 'require_credential_gate_transition',
  ).security_definer = true;
  assert.throws(
    () => verifyCredentialOnboardingCandidateCatalog({ generated, previous, migration }),
    /must run with invoker privileges/,
  );
});

test('rejects a candidate whose business backstop ignores active credential gates', () => {
  const generated = candidateFixture();
  generated.adminCatalog.functions.find(
    (row) => row.name === 'credential_gate_allows_business_access',
  ).source = 'SELECT NOT EXISTS (SELECT FROM private.credential_gates)';
  assert.throws(
    () => verifyCredentialOnboardingCandidateCatalog({ generated, previous, migration }),
    /keep every non-completed identity behind the RLS backstop/,
  );
});

test('rejects a credential transition trigger without a fail-closed SQLSTATE', () => {
  const generated = candidateFixture();
  generated.adminCatalog.functions.find(
    (row) => row.name === 'require_credential_intent_transition',
  ).source = 'RETURN NEW';
  assert.throws(
    () => verifyCredentialOnboardingCandidateCatalog({ generated, previous, migration }),
    /must fail closed with insufficient-privilege errors/,
  );
});
