import test from 'node:test';
import assert from 'node:assert/strict';
import { publicReceipt } from '../qa/public-receipt.mjs';

test('publication allows only source identity, fixed outcomes and numeric counts', () => {
  const sha = 'a'.repeat(40);
  const receipt = publicReceipt({ source: { sha }, exitCode: 1, error: 'password-secret', summary: { selected: 2, passed: 1, failed: 1, skipped: 0, tests: ['password-secret'], durationMs: 'password-secret' } }, sha);
  assert.deepEqual(receipt, { sourceSha: sha, result: 'failed', counts: { selected: 2, passed: 1, failed: 1, skipped: 0 } });
  assert.equal(publicReceipt(undefined, sha).result, 'incomplete');
  assert.throws(() => publicReceipt({ source: { sha: 'b'.repeat(40) } }, sha), /does not match/);
  assert.equal(publicReceipt({ source: { sha }, exitCode: 0, summary: { selected: 1, passed: 1, failed: 0, skipped: 0, errors: ['private failure'] } }, sha).result, 'failed');
});

test('a successful receipt requires complete discovered inventory', () => {
  const sha = 'a'.repeat(40);
  const manifest = { source: { sha }, exitCode: 0, discovered: 2, summary: { selected: 2, passed: 2, failed: 0, skipped: 0, errors: [] } };
  assert.equal(publicReceipt(manifest, sha).result, 'passed');
  assert.equal(publicReceipt({ ...manifest, discovered: 3 }, sha).result, 'failed');
  assert.equal(publicReceipt({ ...manifest, discovered: undefined }, sha).result, 'failed');
});
