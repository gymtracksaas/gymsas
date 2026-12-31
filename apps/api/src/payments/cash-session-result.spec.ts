import { describe, expect, it } from 'vitest';
import { cashSessionResult, nonnegativeMinor } from './cash-session-result.js';

describe('cash-session public projection', () => {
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
