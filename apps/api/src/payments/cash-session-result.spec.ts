import { describe, expect, it } from 'vitest';
import { cashSessionDetails, cashSessionResult, nonnegativeMinor } from './cash-session-result.js';

describe('cash-session public projection', () => {
  it('withholds the owner’s own movement amounts until counting while preserving other drawers', () => {
    const movement = { id: 'payment', sessionId: 'mine', kind: 'received', amountMinor: '80000', occurredAt: 'time', person: 'Owner' };
    const other = { ...movement, id: 'another', sessionId: 'theirs', person: 'Staff' };
    const open = {
      state: 'open', id: 'mine', siteId: 'site', openedAt: 'time', openingMinor: '10000',
      people: [], adjustments: [], ownerSessions: [], returns: [], movements: [movement, other],
    };
    expect(cashSessionDetails(open).movements).toEqual([other]);
    expect(cashSessionDetails({
      ...open, state: 'counted', countedMinor: '89000', expectedMinor: '90000', differenceMinor: '-1000',
      countedAt: 'later', closedAt: null, note: null,
    }).movements).toEqual([movement, other]);
  });
  it('never surfaces a blind expected value, even if the database includes an extra field', () => {
    const open = { state: 'open', id: 'session', siteId: 'site', openedAt: 'time', openingMinor: '10000', expectedMinor: '250000', differenceMinor: '-10000' };
    expect(cashSessionResult(open)).toEqual({ state: 'open', id: 'session', siteId: 'site', openedAt: 'time', openingMinor: '10000' });
  });
  it('accepts zero cash and rejects negative or overflowing minor units', () => {
    expect(nonnegativeMinor('0')).toBe('0');
    expect(() => nonnegativeMinor('-1')).toThrow();
    expect(() => nonnegativeMinor('9223372036854775808')).toThrow();
  });
});
