import assert from 'node:assert/strict';
import { latestRegisteredCatalog } from './verify-state.mjs';

const catalog = latestRegisteredCatalog();
const canonical = catalog.runtime;

function expectedTables() {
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
      selectColumns: row.select ? columns : [],
      insertColumns: row.insert ? (row.insertColumns ?? columns) : (row.insertColumns ?? []),
      updateColumns: row.update ? columns : row.updateColumns,
      referenceColumns: [],
    };
  }).sort((a, b) => `${a.schema}.${a.name}`.localeCompare(`${b.schema}.${b.name}`));
}

export function verifyRuntimeProof(proof) {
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
  assert.deepEqual(privileges, expectedTables());
  return true;
}
