import test from 'node:test';
import assert from 'node:assert/strict';
import { canonicalCatalogText, catalogMatchesRegenerated } from './catalog-determinism.mjs';

const generated = Buffer.from(JSON.stringify({
  functions: [{ name: 'guard', language: 'plpgsql', source: 'BEGIN END', runtime_execute: true }],
  triggers: [{ table: 'organizations', name: 'guard', enabled: 'O', row_level: true, before: true }],
}, null, 2) + '\n');

const reordered = Buffer.from(JSON.stringify({
  triggers: [{ before: true, row_level: true, enabled: 'O', name: 'guard', table: 'organizations' }],
  functions: [{ runtime_execute: true, source: 'BEGIN END', language: 'plpgsql', name: 'guard' }],
}, null, 2) + '\n');

test('identical bytes match for writable and frozen catalogs', () => {
  assert.equal(catalogMatchesRegenerated(generated, generated, { frozen: false }), true);
  assert.equal(catalogMatchesRegenerated(generated, generated, { frozen: true }), true);
});

test('a writable catalog keeps the strict byte-for-byte check', () => {
  assert.notEqual(Buffer.compare(reordered, generated), 0);
  assert.equal(catalogMatchesRegenerated(reordered, generated, { frozen: false }), false);
  const reformatted = Buffer.from(JSON.stringify(JSON.parse(generated.toString('utf8'))) + '\n');
  assert.equal(catalogMatchesRegenerated(reformatted, generated, { frozen: false }), false);
});

test('a frozen catalog accepts identical content with a different object key order', () => {
  assert.equal(catalogMatchesRegenerated(reordered, generated, { frozen: true }), true);
});

test('a frozen catalog rejects changed values', () => {
  const changed = Buffer.from(reordered.toString('utf8').replace('"runtime_execute": true', '"runtime_execute": false'));
  assert.equal(catalogMatchesRegenerated(changed, generated, { frozen: true }), false);
  const renamed = Buffer.from(reordered.toString('utf8').replace('"language": "plpgsql"', '"language": "sql"'));
  assert.equal(catalogMatchesRegenerated(renamed, generated, { frozen: true }), false);
});

test('a frozen catalog rejects changed types and missing or extra keys', () => {
  const typed = Buffer.from(reordered.toString('utf8').replace('"row_level": true', '"row_level": "true"'));
  assert.equal(catalogMatchesRegenerated(typed, generated, { frozen: true }), false);
  const missing = Buffer.from(reordered.toString('utf8').replace('"before": true,', ''));
  assert.equal(catalogMatchesRegenerated(missing, generated, { frozen: true }), false);
  const extra = Buffer.from(reordered.toString('utf8').replace('"before": true,', '"before": true, "extra": 1,'));
  assert.equal(catalogMatchesRegenerated(extra, generated, { frozen: true }), false);
});

test('a frozen catalog preserves array order', () => {
  const committed = Buffer.from('{"items":[{"b":1,"a":2},{"a":3,"b":4}]}');
  const sameOrder = Buffer.from('{"items":[{"a":2,"b":1},{"b":4,"a":3}]}');
  const swapped = Buffer.from('{"items":[{"a":3,"b":4},{"a":2,"b":1}]}');
  assert.equal(catalogMatchesRegenerated(committed, sameOrder, { frozen: true }), true);
  assert.equal(catalogMatchesRegenerated(committed, swapped, { frozen: true }), false);
  assert.equal(catalogMatchesRegenerated(Buffer.from('[1,2]'), Buffer.from('[2,1]'), { frozen: true }), false);
});

test('a frozen catalog that is not valid JSON fails', () => {
  assert.equal(catalogMatchesRegenerated(Buffer.from('{not json'), generated, { frozen: true }), false);
});

test('canonical text sorts keys recursively and keeps array order', () => {
  assert.equal(canonicalCatalogText(Buffer.from('{"b":[{"d":1,"c":2}],"a":null}')), '{"a":null,"b":[{"c":2,"d":1}]}');
});
