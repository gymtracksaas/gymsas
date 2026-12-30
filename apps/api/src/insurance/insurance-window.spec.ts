import { describe, expect, it } from 'vitest';
import { insuranceWindow } from './insurance-window.js';

describe('paid insurance calendar dates', () => {
  const yearly = (paidOn: string, membershipStartsOn: string | null = null, latestEndsOn: string | null | undefined = undefined) =>
    insuranceWindow('yearly', { paidOn, membershipStartsOn, latestEndsOn });

  it.each([
    ['2027-03-15', null, undefined, '2027-03-15', '2028-03-14'],
    ['2028-02-29', null, undefined, '2028-02-29', '2029-02-28'],
    ['2028-03-01', null, '2028-03-14', '2028-03-15', '2029-03-14'],
    ['2028-03-01', '2028-03-20', '2028-03-14', '2028-03-15', '2029-03-14'],
    ['2028-07-10', null, '2028-03-14', '2028-07-10', '2029-07-09'],
    ['2028-07-10', '2028-07-12', '2028-03-14', '2028-07-12', '2029-07-11'],
  ] as const)('calculates the specified dates from %s / %s / %s', (paidOn, membershipStartsOn, latestEndsOn, startsOn, endsOn) => {
    expect(yearly(paidOn, membershipStartsOn, latestEndsOn)).toEqual({ startsOn, endsOn });
  });

  it('uses December 31 for calendar-year insurance and continues after the previous end', () => {
    expect(insuranceWindow('calendar', { paidOn: '2028-07-10', membershipStartsOn: null })).toEqual({ startsOn: '2028-07-10', endsOn: '2028-12-31' });
    expect(insuranceWindow('calendar', { paidOn: '2028-12-20', membershipStartsOn: '2029-01-01', latestEndsOn: '2028-12-31' })).toEqual({ startsOn: '2029-01-01', endsOn: '2029-12-31' });
  });

  it('keeps lifetime insurance unbounded and refuses another overlapping period', () => {
    expect(insuranceWindow('once', { paidOn: '2028-07-10', membershipStartsOn: null })).toEqual({ startsOn: '2028-07-10', endsOn: null });
    expect(() => yearly('2028-07-10', null, null)).toThrow();
    expect(() => yearly('2028-07-10', '2028-03-01', '2028-03-14')).toThrow();
  });
});
