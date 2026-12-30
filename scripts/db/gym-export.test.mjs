import assert from 'node:assert/strict';
import test from 'node:test';
import { latestRegisteredCatalog } from './verify-state.mjs';
import inventory from './gym-export.json' with { type: 'json' };

test('every registered GymTrack table has exactly one gym export decision and reason', () => {
  const { businessCatalog, adminCatalog, realtimeAuthCatalog } = latestRegisteredCatalog();
  const expected = [
    ...new Set(businessCatalog.columns.map(row => 'app.' + row.name)),
    ...adminCatalog.tables.map(row => row.schema + '.' + row.name),
    ...realtimeAuthCatalog.tables.map(row => 'realtime_auth.' + row.name),
  ];
  assert.deepEqual(Object.keys(inventory).sort(), ['exclude', 'include']);
  for (const group of Object.values(inventory)) {
    for (const [name, reason] of Object.entries(group)) {
      assert.equal(typeof reason, 'string', name);
      assert.ok(reason.trim(), name);
    }
  }
  assert.deepEqual([...Object.keys(inventory.include), ...Object.keys(inventory.exclude)].sort(), expected.sort());
});
