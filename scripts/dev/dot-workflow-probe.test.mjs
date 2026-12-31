import test from 'node:test';
import assert from 'node:assert/strict';
import { branchName, readArgs } from './issue-start.mjs';

test('isolated workflow probe verifies issue branch naming and rejects unsafe names', () => {
  const args = readArgs(['842', '--type', 'feat', '--name', 'cash_close']);
  assert.equal(branchName(args, { title: 'Cash close', labels: [] }), 'feat/842-cash_close');
  assert.throws(() => readArgs(['842', '--name', '../main']));
});
