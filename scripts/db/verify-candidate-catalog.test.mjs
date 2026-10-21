/**
 * The candidate catalog verifier must accept a correct per-action catalog and
 * reject every wrong one.
 *
 * The fixtures are built from the REAL committed catalogs and the REAL
 * migration: the legacy-only catalog is the negative case that matters most,
 * because it is exactly what an unregenerated candidate still contains.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  expectedCandidatePolicies,
  verifyCandidateCatalog,
} from './verify-candidate-catalog.mjs';

const legacyCatalog = JSON.parse(
  readFileSync(new URL('./catalogs/20261019180000.json', import.meta.url), 'utf8'),
);
const committedPlaceholder = JSON.parse(
  readFileSync(new URL('./catalogs/20261019200000.json', import.meta.url), 'utf8'),
);
const migration = readFileSync(
  new URL('../../supabase/migrations/20261019200000_membership_permissions.sql', import.meta.url),
  'utf8',
);

/** A rendered predicate that carries the custom-role branch for one action. */
function customExpression(action) {
  return `((EXISTS ( SELECT 1
   FROM app.staff_memberships m
  WHERE ((m.organization_id = memberships.organization_id) AND (m.custom_role_id IS NOT NULL) AND (EXISTS (
   SELECT 1
   FROM app.staff_role_permissions p
  WHERE ((p.staff_role_id = m.custom_role_id) AND (p.permission_key = '${action}')))))))`;
}

/** A catalog that carries the three policies with their own action. */
function correctCandidate() {
  const policies = legacyCatalog.policies.map((policy) => ({ ...policy }));
  for (const entry of expectedCandidatePolicies) {
    const policy = policies.find((candidate) => candidate.policyname === entry.policyname);
    assert.ok(policy, `the legacy fixture is missing ${entry.policyname}`);
    policy.cmd = entry.cmd;
    for (const field of entry.predicates) policy[field] = customExpression(entry.action);
  }
  return { ...legacyCatalog, policies };
}

const withPolicy = (catalog, policyname, patch) => ({
  ...catalog,
  policies: catalog.policies.map((policy) =>
    policy.policyname === policyname ? { ...policy, ...patch } : policy,
  ),
});

test('accepts a candidate whose policies each require their own action', () => {
  const verified = verifyCandidateCatalog({
    generated: correctCandidate(),
    previous: legacyCatalog,
    migration,
  });
  assert.deepEqual(verified, [
    'memberships_staff_select',
    'memberships_staff_insert',
    'memberships_staff_update',
  ]);
});

test('rejects the legacy-only catalog, which requires no action at all', () => {
  assert.throws(
    () => verifyCandidateCatalog({ generated: legacyCatalog, previous: legacyCatalog, migration }),
    /custom-role branch|is identical to the previous version/,
  );
});

test('rejects the committed placeholder, which is the legacy-only catalog', () => {
  assert.throws(
    () => verifyCandidateCatalog({ generated: committedPlaceholder, previous: legacyCatalog, migration }),
    /custom-role branch|is identical to the previous version/,
  );
});

test('rejects a policy that requires another action', () => {
  const substituted = withPolicy(correctCandidate(), 'memberships_staff_select', {
    qual: customExpression('memberships.create'),
  });
  assert.throws(
    () => verifyCandidateCatalog({ generated: substituted, previous: legacyCatalog, migration }),
    /does not require memberships\.read|instead of its own action/,
  );
});

test('rejects a policy with an empty predicate', () => {
  const empty = withPolicy(correctCandidate(), 'memberships_staff_insert', { with_check: '' });
  assert.throws(
    () => verifyCandidateCatalog({ generated: empty, previous: legacyCatalog, migration }),
    /has no rendered predicate/,
  );
});

test('rejects a candidate that is missing a policy', () => {
  const missing = {
    ...correctCandidate(),
    policies: correctCandidate().policies.filter(
      (policy) => policy.policyname !== 'memberships_staff_update',
    ),
  };
  assert.throws(
    () => verifyCandidateCatalog({ generated: missing, previous: legacyCatalog, migration }),
    /has no policy memberships_staff_update/,
  );
});

test('rejects a policy with the wrong command', () => {
  const wrongCommand = withPolicy(correctCandidate(), 'memberships_staff_select', { cmd: 'UPDATE' });
  assert.throws(
    () => verifyCandidateCatalog({ generated: wrongCommand, previous: legacyCatalog, migration }),
    /must be a SELECT policy/,
  );
});

test('rejects a policy that is not restricted to the runtime role', () => {
  const widened = withPolicy(correctCandidate(), 'memberships_staff_select', {
    roles: ['gymtrack_runtime', 'authenticated'],
  });
  assert.throws(
    () => verifyCandidateCatalog({ generated: widened, previous: legacyCatalog, migration }),
    /must stay restricted to the runtime role/,
  );
});

test('rejects a candidate whose policy is unchanged from the previous version', () => {
  // A previous catalog that already carries the same custom-role branch: a
  // candidate that captured it again has not moved, so the migration change
  // is not captured by it.
  const candidate = correctCandidate();
  const sameAsPrevious = correctCandidate();
  assert.throws(
    () => verifyCandidateCatalog({ generated: candidate, previous: sameAsPrevious, migration }),
    /is identical to the previous version/,
  );
});

test('rejects a migration that does not declare the policy it is checked against', () => {
  assert.throws(
    () =>
      verifyCandidateCatalog({
        generated: correctCandidate(),
        previous: legacyCatalog,
        migration: migration.replace('CREATE POLICY memberships_staff_select', 'CREATE POLICY other_policy'),
      }),
    /does not declare memberships_staff_select/,
  );
});
