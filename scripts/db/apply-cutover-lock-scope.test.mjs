import assert from 'node:assert/strict';
import test from 'node:test';
import { applyMigrationFile } from './apply-cutover-prefix.mjs';
import {
  CUTOVER_LOCK_RELATION,
  CUTOVER_WRITER_LOCK_VERSIONS,
} from './cutover-plan.mjs';

test('foundation executes without locking the not-yet-created intake table', async () => {
  let executed = false;
  const connection = {
    async unsafe(sql) {
      if (sql.startsWith('LOCK TABLE')) {
        throw new Error('relation private.demo_requests does not exist');
      }
      if (sql === 'SELECT 1;') executed = true;
    },
  };

  await applyMigrationFile(connection, {
    migration: { version: '20261019120000' },
    text: 'SELECT 1;',
  });

  assert.equal(executed, true);
});

test('final isolation migration remains protected', () => {
  assert.ok(CUTOVER_WRITER_LOCK_VERSIONS.includes('20261019180000'));
});

for (const version of CUTOVER_WRITER_LOCK_VERSIONS) {
  test(`${version} acquires the writer lock before migration SQL`, async () => {
    const calls = [];
    const connection = {
      async unsafe(sql) { calls.push(sql); },
    };

    await applyMigrationFile(connection, {
      migration: { version },
      text: 'SELECT 1;',
    });

    const lock = `LOCK TABLE ${CUTOVER_LOCK_RELATION} IN ACCESS EXCLUSIVE MODE`;
    assert.equal(calls.filter(sql => sql === lock).length, 1);
    assert.ok(calls.indexOf(lock) < calls.indexOf('SELECT 1;'));
    assert.equal(calls[0], 'BEGIN');
  });
}
