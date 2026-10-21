/**
 * Verify a GENERATED candidate catalog against the migration that declares it.
 *
 * The cumulative catalogs under `scripts/db/catalogs/` are generated
 * artifacts: they record the policies, grants and column lists a live
 * PostgreSQL actually has after the migrations in `supabase/migrations` are
 * applied. They must never be hand-edited, and a committed catalog that does
 * not describe its own migration is worse than no catalog at all, because the
 * post-apply proof then compares the live schema against a stale expectation.
 *
 * This script is the check that closes that gap in the generated direction.
 * It is deliberately NOT a general SQL parser: the candidate is bounded, and
 * the expectation for each policy is written out explicitly.
 *
 * The GYM-92 candidate recreates three policies on `app.memberships`, and each
 * one is keyed on exactly one catalogue action:
 *
 *   memberships_staff_select  SELECT  memberships.read    (predicate: qual)
 *   memberships_staff_insert  INSERT  memberships.create  (predicate: with_check)
 *   memberships_staff_update  UPDATE  memberships.update  (predicates: qual and with_check)
 *
 * A policy is only correct when it is the right command on the right table,
 * restricted to the runtime role, carrying the custom-role branch, and
 * requiring ITS OWN action - not another action's. A missing predicate, an
 * empty predicate, a wrong command, a wrong table or a substituted action is
 * a failure.
 *
 * Usage:
 *   node scripts/db/verify-candidate-catalog.mjs [generated] [previous] [migration]
 *
 * The defaults describe the GYM-92 candidate.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * The policies the candidate must carry, each with the exact action it
 * requires and the catalog fields that hold its rendered predicate.
 */
export const expectedCandidatePolicies = Object.freeze([
  Object.freeze({
    policyname: 'memberships_staff_select',
    tablename: 'memberships',
    cmd: 'SELECT',
    action: 'memberships.read',
    predicates: Object.freeze(['qual']),
  }),
  Object.freeze({
    policyname: 'memberships_staff_insert',
    tablename: 'memberships',
    cmd: 'INSERT',
    action: 'memberships.create',
    predicates: Object.freeze(['with_check']),
  }),
  Object.freeze({
    policyname: 'memberships_staff_update',
    tablename: 'memberships',
    cmd: 'UPDATE',
    action: 'memberships.update',
    predicates: Object.freeze(['qual', 'with_check']),
  }),
]);

/** The markers that identify the custom-role branch in a rendered policy. */
const customBranchMarkers = Object.freeze(['custom_role_id', 'staff_role_permissions']);

const policyOf = (catalog, policyname) =>
  (catalog.policies ?? []).find((policy) => policy.policyname === policyname);

const textOf = (policy, fields) =>
  fields
    .map((field) => (typeof policy[field] === 'string' ? policy[field] : ''))
    .join('\n');

/**
 * Check a generated catalog against the migration that declares it.
 *
 * Throws with a precise reason on the first failure.
 */
export function verifyCandidateCatalog({ generated, previous, migration }) {
  const actions = expectedCandidatePolicies.map((entry) => entry.action);

  for (const entry of expectedCandidatePolicies) {
    // The migration must declare this policy for this table, and must require
    // this policy's own action: the catalog is only correct if it mirrors the
    // SQL that produced it.
    assert.ok(
      migration.includes(`CREATE POLICY ${entry.policyname} ON app.${entry.tablename}`),
      `the migration does not declare ${entry.policyname} on app.${entry.tablename}`,
    );
    assert.ok(
      migration.includes(`permission_key = '${entry.action}'`),
      `the migration does not require ${entry.action} for ${entry.policyname}`,
    );

    const policy = policyOf(generated, entry.policyname);
    assert.ok(
      policy,
      `the generated catalog has no policy ${entry.policyname}`,
    );
    assert.equal(policy.tablename, entry.tablename, `${entry.policyname} belongs to another table`);
    assert.equal(policy.cmd, entry.cmd, `${entry.policyname} must be a ${entry.cmd} policy`);
    assert.equal(policy.permissive, 'PERMISSIVE', `${entry.policyname} must stay permissive`);
    assert.deepEqual(
      policy.roles,
      ['gymtrack_runtime'],
      `${entry.policyname} must stay restricted to the runtime role`,
    );

    // Only the fields that carry this policy's predicate are inspected, and
    // each is required to be present: a missing predicate is a failure.
    const expression = textOf(policy, entry.predicates);
    assert.ok(
      expression.trim().length > 0,
      `${entry.policyname} has no rendered predicate in the generated catalog`,
    );
    for (const marker of customBranchMarkers) {
      assert.ok(
        expression.includes(marker),
        `${entry.policyname} does not carry the custom-role branch (${marker})`,
      );
    }
    assert.ok(
      expression.includes(entry.action),
      `${entry.policyname} does not require ${entry.action}`,
    );
    for (const other of actions) {
      if (other === entry.action) continue;
      assert.ok(
        !expression.includes(other),
        `${entry.policyname} requires ${other} instead of its own action ${entry.action}`,
      );
    }

    // The policy must differ from the previous version's, which is the
    // legacy-only predicate: a candidate that captured the same expression
    // would mean the migration change is not captured.
    const before = policyOf(previous, entry.policyname);
    assert.ok(before, `the previous catalog has no policy ${entry.policyname} to compare against`);
    assert.notEqual(
      expression,
      textOf(before, entry.predicates),
      `${entry.policyname} is identical to the previous version: the migration change is not captured`,
    );
  }

  return expectedCandidatePolicies.map((entry) => entry.policyname);
}

function main() {
  const [generatedPath, previousPath, migrationPath] = process.argv.slice(2);
  if (!generatedPath || !previousPath || !migrationPath) {
    console.error(
      'Usage: node scripts/db/verify-candidate-catalog.mjs <generated> <previous> <migration>',
    );
    process.exit(2);
  }
  const verified = verifyCandidateCatalog({
    generated: JSON.parse(readFileSync(generatedPath, 'utf8')),
    previous: JSON.parse(readFileSync(previousPath, 'utf8')),
    migration: readFileSync(migrationPath, 'utf8'),
  });
  console.log(
    `Candidate catalog verified: ${verified.length} policies carry their own action ` +
    `(${verified.join(', ')}).`,
  );
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
