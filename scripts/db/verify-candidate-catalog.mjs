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
 * This script is the check that closes that gap in the generated direction:
 * it reads the migration, takes the policies it declares, and asserts that
 * the generated catalog carries exactly those policies for that table, with
 * the custom-role branch the migration adds, and that they differ from the
 * previous version's legacy-only policies.
 *
 * Usage:
 *   node scripts/db/verify-candidate-catalog.mjs [generated] [previous] [migration]
 *
 * The defaults describe the GYM-92 candidate. The script is generic over the
 * migration it is given: the policy names, the table and the permission keys
 * are all read from that file.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const [generatedPath, previousPath, migrationPath] = process.argv.slice(2);
if (!generatedPath || !previousPath || !migrationPath) {
  console.error(
    'Usage: node scripts/db/verify-candidate-catalog.mjs <generated> <previous> <migration>',
  );
  process.exit(2);
}

const migration = readFileSync(migrationPath, 'utf8');

/** The policies the migration declares, with the table each belongs to. */
const declared = [...migration.matchAll(/CREATE POLICY (\w+) ON app\.(\w+)/g)].map(
  (match) => ({ policyname: match[1], tablename: match[2] }),
);
assert.ok(declared.length > 0, `the migration declares no policy: ${migrationPath}`);

/** The catalogue keys the migration's custom branch requires. */
const permissionKeys = [...new Set(
  [...migration.matchAll(/permission_key = '([a-z]+\.[a-z]+)'/g)].map((match) => match[1]),
)];
assert.ok(permissionKeys.length > 0, `the migration names no permission key: ${migrationPath}`);

/** The markers that identify the custom-role branch in a rendered policy. */
const customBranchMarkers = ['custom_role_id', 'staff_role_permissions'];

const readCatalog = (path) => JSON.parse(readFileSync(path, 'utf8'));
const generated = readCatalog(generatedPath);
const previous = readCatalog(previousPath);

const policyOf = (catalog, policyname) =>
  (catalog.policies ?? []).find((policy) => policy.policyname === policyname);

for (const { policyname, tablename } of declared) {
  const policy = policyOf(generated, policyname);
  assert.ok(
    policy,
    `the generated catalog has no policy ${policyname} (${generatedPath})`,
  );
  assert.equal(policy.tablename, tablename, `${policyname} belongs to another table`);
  assert.equal(policy.permissive, 'PERMISSIVE', `${policyname} must stay permissive`);
  assert.deepEqual(
    policy.roles,
    ['gymtrack_runtime'],
    `${policyname} must stay restricted to the runtime role`,
  );

  // The rendered expression of the policy, in both directions: a SELECT
  // carries its predicate in qual, an INSERT in with_check, an UPDATE in both.
  const expressions = [policy.qual, policy.with_check].filter(Boolean).join('\n');
  assert.ok(
    expressions.length > 0,
    `${policyname} has no rendered predicate in the generated catalog`,
  );
  for (const marker of customBranchMarkers) {
    assert.ok(
      expressions.includes(marker),
      `${policyname} does not carry the custom-role branch (${marker})`,
    );
  }
  for (const key of permissionKeys) {
    assert.ok(
      expressions.includes(key),
      `${policyname} does not require the catalogue key ${key} the migration declares`,
    );
  }

  // The policy must differ from the previous version's, which is the
  // legacy-only predicate: a candidate that captured the same expression
  // would mean the migration changed nothing.
  const before = policyOf(previous, policyname);
  assert.ok(before, `the previous catalog has no policy ${policyname} to compare against`);
  const beforeExpressions = [before.qual, before.with_check].filter(Boolean).join('\n');
  assert.notEqual(
    expressions,
    beforeExpressions,
    `${policyname} is identical to the previous version: the migration change is not captured`,
  );
}

console.log(
  `Candidate catalog verified: ${declared.length} polic${declared.length === 1 ? 'y' : 'ies'} ` +
  `(${declared.map((entry) => entry.policyname).join(', ')}) carry the custom-role branch ` +
  `for ${permissionKeys.join(', ')}.`,
);
