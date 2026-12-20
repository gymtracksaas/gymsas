// Validate genuine isolated PostgreSQL output; this script never generates it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const [generatedPath, previousPath, migrationPath] = process.argv.slice(2);
if (!generatedPath || !previousPath || !migrationPath) {
  throw new Error('Expected generated catalog, previous catalog and migration paths');
}
const generated = JSON.parse(readFileSync(generatedPath, 'utf8'));
const previous = JSON.parse(readFileSync(previousPath, 'utf8'));
const command = previous.adminCatalog.functions.find(row => row.name === 'owner_first_site');
assert.ok(command, 'Released first-site command is required');
const before = 'decision_version = operation.claimed_decision_version';
const after = 'decision_version::bigint = operation.claimed_decision_version::bigint + 1';
assert.equal(command.source.split(before).length, 2, 'Exactly one released version predicate');
const expectedSource = command.source.replace(before, after);
const migration = readFileSync(migrationPath, 'utf8');
assert.equal(migration.match(/AS \$\$([\s\S]*?)\$\$;/)?.[1], expectedSource);
command.source = expectedSource;
// Source alone changes: identities, locks, receipts, audits, policies, grants,
// signature, definer ownership and every other catalog row must be identical.
assert.deepEqual(generated, previous);
console.log('First-site approval successor catalog verified.');
