import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { CLOCK_TABLE, clockMismatches, hostedClockVerdict, nodeLocalTimes } from './morocco-clock.mjs';

const current = CLOCK_TABLE.map(row => row.local);
const outdated = CLOCK_TABLE.map(row => row.instant === '2026-12-31T23:30:00Z' && row.zone === 'Africa/Casablanca'
  ? '2027-01-01 00:30:00'
  : row.local);

test('this Node.js applies the current Morocco rules and keeps the earlier and unaffected ones', () => {
  assert.deepEqual(clockMismatches(nodeLocalTimes()), [], `outdated time zone data ${process.versions.tz} in Node.js ${process.versions.node}`);
});

test('an answer from outdated rules is reported with the instant and both times', () => {
  assert.deepEqual(clockMismatches(outdated), [{
    zone: 'Africa/Casablanca', instant: '2026-12-31T23:30:00Z', expected: '2026-12-31 23:30:00', actual: '2027-01-01 00:30:00',
  }]);
  assert.equal(clockMismatches([]).length, CLOCK_TABLE.length);
});

test('a hosted database with outdated rules blocks only from the first upgraded PostgreSQL version', () => {
  const waiting = hostedClockVerdict(170006, outdated);
  assert.equal(waiting.failed, false);
  assert.match(waiting.message, /not blocking before PostgreSQL 17\.11/);
  assert.equal(hostedClockVerdict(170011, outdated).failed, true);
  assert.equal(hostedClockVerdict(170012, outdated).failed, true);
  assert.equal(hostedClockVerdict(170012, current).failed, false);
  assert.match(hostedClockVerdict(170006, current).message, /passed/);
});

test('the hosted verification fails its command on a failed clock verdict', () => {
  const source = readFileSync(new URL('./verify-api-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /hostedClockVerdict\(server\.version, await postgresLocalTimes\(tx\)\)/);
  assert.match(source, /if \(clock\.failed\) process\.exitCode = 1;/);
});
