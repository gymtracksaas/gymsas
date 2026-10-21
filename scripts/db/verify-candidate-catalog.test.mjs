/**
 * The candidate catalog verifier must accept a correct per-action catalog and
 * reject every wrong one.
 *
 * The negative cases use a DEDICATED legacy-only FIXTURE, not the committed
 * catalog: the committed candidate is a generated artifact that is replaced by
 * the real one, and a test that requires the committed file to stay wrong
 * would break the moment the generated catalog is committed.
 *
 * The synthetic fixtures below are clearly identified as synthetic. They are
 * never written into the production catalog directory.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  expectedCandidatePolicies,
  verifyCandidateCatalog,
} from './verify-candidate-catalog.mjs';

const previousCatalog = JSON.parse(
  readFileSync(new URL('./catalogs/20261019180000.json', import.meta.url), 'utf8'),
);
const committedCandidate = JSON.parse(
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

/**
 * The legacy-only predicate: the owner/manager branch, with no custom-role
 * branch and no catalogue action.
 */
const legacyExpression = "((EXISTS ( SELECT 1 FROM app.staff_memberships m WHERE ((m.organization_id = memberships.organization_id) AND ((m.role = 'owner') OR ((m.role = 'manager') AND EXISTS ( SELECT 1 FROM app.site_assignments a WHERE ((a.organization_id = memberships.organization_id) AND (a.staff_membership_id = m.id) AND (a.site_id = memberships.site_id) AND (a.revoked_at IS NULL))))))))";

/**
 * A SYNTHETIC legacy-only catalog: the three Membership policies as they were
 * before this migration, with no custom-role branch and no action. It is the
 * negative fixture, built here rather than read from a committed file, so the
 * negative coverage does not depend on the committed candidate.
 */
function legacyOnlyFixture() {
  const policies = previousCatalog.policies.map((policy) => ({ ...policy }));
  for (const entry of expectedCandidatePolicies) {
    const policy = policies.find((candidate) => candidate.policyname === entry.policyname);
    assert.ok(policy, `the previous catalog is missing ${entry.policyname}`);
    for (const field of entry.requiredFields) policy[field] = legacyExpression;
  }
  return { ...previousCatalog, policies };
}

/** A SYNTHETIC catalog that carries the three policies with their own action. */
function correctCandidateFixture() {
  const policies = previousCatalog.policies.map((policy) => ({ ...policy }));
  for (const entry of expectedCandidatePolicies) {
    const policy = policies.find((candidate) => candidate.policyname === entry.policyname);
    assert.ok(policy, `the previous catalog is missing ${entry.policyname}`);
    policy.cmd = entry.cmd;
    for (const field of entry.requiredFields) policy[field] = customExpression(entry.action);
  }
  return { ...previousCatalog, policies };
}

const withPolicy = (catalog, policyname, patch) => ({
  ...catalog,
  policies: catalog.policies.map((policy) =>
    policy.policyname === policyname ? { ...policy, ...patch } : policy,
  ),
});

/**
 * The PREVIOUS verifier, kept here as a witness.
 *
 * It concatenated the required predicates of a policy before validating them,
 * so a correct qual hid a missing or wrong with_check. The regressions below
 * are accepted by it and rejected by the current verifier.
 */
function previousVerifierAccepts(generated) {
  const actions = expectedCandidatePolicies.map((entry) => entry.action);
  for (const entry of expectedCandidatePolicies) {
    const policy = (generated.policies ?? []).find((candidate) => candidate.policyname === entry.policyname);
    if (!policy) return false;
    const expression = entry.requiredFields
      .map((field) => (typeof policy[field] === 'string' ? policy[field] : ''))
      .join('\n');
    if (expression.trim().length === 0) return false;
    if (!['custom_role_id', 'staff_role_permissions'].every((marker) => expression.includes(marker))) return false;
    if (!expression.includes(entry.action)) return false;
    if (actions.some((other) => other !== entry.action && expression.includes(other))) return false;
  }
  return true;
}

test('accepts a candidate whose policies each require their own action', () => {
  const verified = verifyCandidateCatalog({
    generated: correctCandidateFixture(),
    previous: previousCatalog,
    migration,
  });
  assert.deepEqual(verified, [
    'memberships_staff_select',
    'memberships_staff_insert',
    'memberships_staff_update',
  ]);
});

test('rejects the legacy-only fixture, which requires no action at all', () => {
  assert.throws(
    () => verifyCandidateCatalog({
      generated: legacyOnlyFixture(),
      previous: previousCatalog,
      migration,
    }),
    /custom-role branch|is identical to the previous version/,
  );
});

test('rejects a policy that requires another action', () => {
  const substituted = withPolicy(correctCandidateFixture(), 'memberships_staff_select', {
    qual: customExpression('memberships.create'),
  });
  assert.throws(
    () => verifyCandidateCatalog({ generated: substituted, previous: previousCatalog, migration }),
    /does not require memberships\.read|instead of its own action/,
  );
});

test('rejects a candidate that is missing a policy', () => {
  const missing = {
    ...correctCandidateFixture(),
    policies: correctCandidateFixture().policies.filter(
      (policy) => policy.policyname !== 'memberships_staff_update',
    ),
  };
  assert.throws(
    () => verifyCandidateCatalog({ generated: missing, previous: previousCatalog, migration }),
    /has no policy memberships_staff_update/,
  );
});

test('rejects a policy with the wrong command', () => {
  const wrongCommand = withPolicy(correctCandidateFixture(), 'memberships_staff_select', { cmd: 'UPDATE' });
  assert.throws(
    () => verifyCandidateCatalog({ generated: wrongCommand, previous: previousCatalog, migration }),
    /must be a SELECT policy/,
  );
});

test('rejects a policy that is not restricted to the runtime role', () => {
  const widened = withPolicy(correctCandidateFixture(), 'memberships_staff_select', {
    roles: ['gymtrack_runtime', 'authenticated'],
  });
  assert.throws(
    () => verifyCandidateCatalog({ generated: widened, previous: previousCatalog, migration }),
    /must stay restricted to the runtime role/,
  );
});

test('rejects a candidate whose policy is unchanged from the previous version', () => {
  const candidate = correctCandidateFixture();
  const sameAsPrevious = correctCandidateFixture();
  assert.throws(
    () => verifyCandidateCatalog({ generated: candidate, previous: sameAsPrevious, migration }),
    /is identical to the previous version/,
  );
});

test('rejects a migration that does not declare the policy it is checked against', () => {
  assert.throws(
    () =>
      verifyCandidateCatalog({
        generated: correctCandidateFixture(),
        previous: previousCatalog,
        migration: migration.replace('CREATE POLICY memberships_staff_select', 'CREATE POLICY other_policy'),
      }),
    /does not declare memberships_staff_select/,
  );
});

// The UPDATE policy declares TWO predicates. Each is validated on its own, so
// a correct qual must not hide a broken with_check.
//
// `regressions` are the cases the PREVIOUS verifier accepted: its
// concatenation let the valid field carry the invalid one. They are the
// regression witnesses. The wrong-action cases are listed separately: the
// previous verifier caught those too, through the concatenation, so they are
// not regressions - but they must still be rejected, now per field.

const regressions = [
  {
    name: 'a missing with_check',
    patch: { with_check: null },
    expected: /memberships_staff_update\.with_check is not a rendered predicate/,
  },
  {
    name: 'an undefined with_check',
    patch: { with_check: undefined },
    expected: /memberships_staff_update\.with_check is not a rendered predicate/,
  },
  {
    name: 'an empty with_check',
    patch: { with_check: '' },
    expected: /memberships_staff_update\.with_check is empty/,
  },
  {
    name: 'a with_check of true',
    patch: { with_check: 'true' },
    expected: /memberships_staff_update\.with_check does not carry the custom-role branch/,
  },
  {
    name: 'a with_check without the custom-role branch',
    patch: {
      with_check: "((EXISTS ( SELECT 1 FROM app.staff_memberships m WHERE ((m.organization_id = memberships.organization_id) AND (p.permission_key = 'memberships.update')))))",
    },
    expected: /memberships_staff_update\.with_check does not carry the custom-role branch/,
  },
  {
    name: 'a missing qual',
    patch: { qual: null },
    expected: /memberships_staff_update\.qual is not a rendered predicate/,
  },
  {
    name: 'an empty qual',
    patch: { qual: '' },
    expected: /memberships_staff_update\.qual is empty/,
  },
  {
    name: 'a qual of true',
    patch: { qual: 'true' },
    expected: /memberships_staff_update\.qual does not carry the custom-role branch/,
  },
  {
    name: 'a qual without the custom-role branch',
    patch: {
      qual: "((EXISTS ( SELECT 1 FROM app.staff_memberships m WHERE ((m.organization_id = memberships.organization_id) AND (p.permission_key = 'memberships.update')))))",
    },
    expected: /memberships_staff_update\.qual does not carry the custom-role branch/,
  },
];

const otherActionCases = [
  {
    name: 'a with_check that requires another action',
    patch: { with_check: customExpression('memberships.read') },
    expected: /memberships_staff_update\.with_check does not require memberships\.update/,
  },
  {
    name: 'a qual that requires another action',
    patch: { qual: customExpression('memberships.create') },
    expected: /memberships_staff_update\.qual does not require memberships\.update/,
  },
];

for (const mutation of [...regressions, ...otherActionCases]) {
  test(`rejects the UPDATE policy with ${mutation.name}`, () => {
    const broken = withPolicy(correctCandidateFixture(), 'memberships_staff_update', mutation.patch);
    assert.throws(
      () => verifyCandidateCatalog({ generated: broken, previous: previousCatalog, migration }),
      mutation.expected,
    );
  });
}

test('the previous verifier accepted every broken UPDATE predicate the current one rejects', () => {
  for (const mutation of regressions) {
    const broken = withPolicy(correctCandidateFixture(), 'memberships_staff_update', mutation.patch);
    assert.equal(
      previousVerifierAccepts(broken),
      true,
      `the previous verifier accepted ${mutation.name}: it is not a regression witness`,
    );
    assert.throws(
      () => verifyCandidateCatalog({ generated: broken, previous: previousCatalog, migration }),
      mutation.expected,
      `the current verifier must reject ${mutation.name}`,
    );
  }
});

test('the committed candidate is either the known placeholder or the generated catalog', () => {
  const isPlaceholder =
    JSON.stringify(committedCandidate) === JSON.stringify(previousCatalog);
  if (isPlaceholder) {
    // The generated artifact is not committed yet: the placeholder is the
    // documented interim state, and the verifier must reject it.
    assert.throws(
      () => verifyCandidateCatalog({
        generated: committedCandidate,
        previous: previousCatalog,
        migration,
      }),
      /custom-role branch|is identical to the previous version/,
    );
    return;
  }
  // The generated artifact IS committed: it must describe the migration, and
  // it must satisfy the real PostgreSQL catalog comparison in the database
  // validation job.
  const verified = verifyCandidateCatalog({
    generated: committedCandidate,
    previous: previousCatalog,
    migration,
  });
  assert.deepEqual(verified, [
    'memberships_staff_select',
    'memberships_staff_insert',
    'memberships_staff_update',
  ]);
});
