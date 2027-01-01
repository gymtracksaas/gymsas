import test from 'node:test';
import assert from 'node:assert/strict';
import {readCashShiftReminders} from './cash-shift-reminders.ts';

test('cash closing reminder is optional, validated and stable',()=>{
  assert.equal(readCashShiftReminders(undefined),undefined);
  assert.equal(readCashShiftReminders([{id:'x'}]),undefined);
  const item={id:'session:ends',siteId:'site',site:'Atlas',end:'2027-01-01T21:30:00.000Z',zone:'UTC'};
  assert.deepEqual(readCashShiftReminders([item]),[item]);
});
