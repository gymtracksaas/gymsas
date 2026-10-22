// Inspect genuine isolated PostgreSQL output; never synthesize catalog bytes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const [generatedPath, previousPath] = process.argv.slice(2);
if (!generatedPath || !previousPath) throw new Error('Expected generated and previous catalog paths');
const generated = JSON.parse(readFileSync(generatedPath, 'utf8'));
const previous = JSON.parse(readFileSync(previousPath, 'utf8'));
const table = generated.adminCatalog.tables.find(row => row.name === 'owner_first_sites');
assert.ok(table);
assert.equal(table.rls, true);
assert.equal(table.force_rls, true);
assert.equal(previous.adminCatalog.tables.some(row => row.name === 'owner_first_sites'), false);
const privileges = generated.runtime.privatePrivileges.find(row => row.name === 'owner_first_sites');
assert.ok(privileges);
for (const action of ['select', 'insert', 'update', 'delete']) assert.equal(privileges[action], false);
const command = generated.adminCatalog.functions.find(row => row.name === 'owner_first_site');
assert.ok(command);
assert.equal(command.security_definer, true);
assert.equal(command.runtime_execute, true);
assert.equal(command.runtime_owned, false);
assert.ok(command.configuration.includes('search_path=pg_catalog'));
// No broad business grants or policy changes are needed for this narrow command.
assert.deepEqual(generated.policies, previous.policies);
assert.deepEqual(generated.runtime.grants, previous.runtime.grants);
console.log('Owner first-site candidate catalog verified.');
