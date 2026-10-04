import test from 'node:test';
import assert from 'node:assert/strict';
import { withMigrationLock } from './migration-lock.mjs';

function fixture(acquired) {
  const calls = [];
  const connection = async strings => {
    calls.push(strings[0].includes('try_advisory_lock') ? 'lock' : 'unlock');
    return [{ acquired }];
  };
  connection.release = () => calls.push('release');
  return { calls, sql: { reserve: async () => connection } };
}
test('a competing application cannot run or unlock the current holder', async () => {
  const { calls, sql } = fixture(false);
  await assert.rejects(withMigrationLock(sql, async () => calls.push('apply')), /Another migration/);
  assert.deepEqual(calls, ['lock', 'release']);
});
test('the session lock surrounds application and is released on success or failure', async () => {
  for (const failed of [false, true]) {
    const { calls, sql } = fixture(true);
    const result = withMigrationLock(sql, async () => { calls.push('apply'); if (failed) throw new Error('fixture failure'); });
    if (failed) await assert.rejects(result);
    else await result;
    assert.deepEqual(calls, ['lock', 'apply', 'unlock', 'release']);
  }
});
