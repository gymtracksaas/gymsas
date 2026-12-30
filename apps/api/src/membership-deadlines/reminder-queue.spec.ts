import { describe, expect, it } from 'vitest';
import { reminderStateInput, skipReason, type ReminderStateRow, type ReminderSubject } from './reminder-queue.js';

const casa = '11111111-1111-4111-8111-111111111111';
const rabat = '22222222-2222-4222-8222-222222222222';
const periodId = '33333333-3333-4333-8333-333333333333';
const settlementId = '44444444-4444-4444-8444-444444444444';

const unpaid: ReminderStateRow = {
  siteId: casa, phone: null, membershipStatus: 'active', startDate: '2026-12-01', endDate: '2026-12-31', ended: false,
  hasSuccessor: false, periodStatus: 'expected', dueDate: '2026-12-01', priceMinor: 20000n, settlementId: null,
};
const paid: ReminderStateRow = { ...unpaid, settlementId };
const noPeriod: ReminderStateRow = { ...unpaid, periodStatus: null, dueDate: null, priceMinor: null };
const upcoming: ReminderSubject = { view: 'upcoming', siteId: casa, periodId, owed: true };
const expired: ReminderSubject = { ...upcoming, view: 'expired' };
const overdue: ReminderSubject = { ...upcoming, view: 'overdue' };
const toCollect: ReminderSubject = { ...upcoming, view: 'unpaid' };
const toRenew: ReminderSubject = { ...upcoming, view: 'renewal' };

describe('reason to skip a reminder', () => {
  it.each([
    ['a move before every other reason', { ...paid, siteId: rabat, membershipStatus: 'cancelled' as const }, upcoming, 'moved'],
    ['a cancellation before a renewal', { ...paid, membershipStatus: 'cancelled' as const, hasSuccessor: true }, upcoming, 'cancelled'],
    ['a renewal before a payment', { ...paid, hasSuccessor: true }, upcoming, 'renewed'],
    ['a payment', paid, upcoming, 'paid'],
    ['a renewal of an expired membership with a debt', { ...unpaid, hasSuccessor: true }, expired, 'renewed'],
    ['a renewal of a member to renew with a debt', { ...unpaid, hasSuccessor: true }, toRenew, 'renewed'],
    ['a settled overdue period', paid, overdue, 'paid'],
    ['a settled period to collect', paid, toCollect, 'paid'],
    ['a cancelled period to collect', { ...unpaid, periodStatus: 'cancelled' as const }, toCollect, 'cancelled'],
    ['a period to collect that is not of this membership', noPeriod, toCollect, 'gone'],
    ['a cancelled overdue period', { ...unpaid, periodStatus: 'cancelled' as const }, overdue, 'cancelled'],
    ['an overdue period that is not of this membership', noPeriod, overdue, 'gone'],
  ])('names %s', (_name, row, subject, reason) => {
    expect(skipReason(row, subject, true)).toBe(reason);
  });

  it.each([
    ['an unpaid period', unpaid, upcoming],
    ['a renewed member who still owes money', { ...unpaid, hasSuccessor: true }, upcoming],
    ['a member who had already paid at the start', paid, { ...upcoming, owed: false }],
    ['a member without a period', noPeriod, upcoming],
    ['the debt of a cancelled membership', { ...unpaid, membershipStatus: 'cancelled' as const }, overdue],
  ])('keeps %s', (_name, row, subject) => {
    expect(skipReason(row, subject, true)).toBeNull();
  });

  it('never tells a payment without the right to read periods', () => {
    expect(skipReason(noPeriod, upcoming, false)).toBeNull();
    expect(skipReason(paid, upcoming, false)).toBeNull();
  });
});

describe('reminder state query', () => {
  const query = { view: 'overdue', siteId: casa, periodId, owed: 'true' };

  it('reads the exact fields', () => {
    expect(reminderStateInput(query)).toEqual(overdue);
    expect(reminderStateInput({ view: 'today', siteId: casa, owed: 'false' }))
      .toEqual({ view: 'today', siteId: casa, periodId: null, owed: false });
  });

  it.each([
    ['no view', { siteId: casa, owed: 'true' }],
    ['no site', { view: 'today', owed: 'true' }],
    ['no owed', { view: 'today', siteId: casa }],
    ['an unknown view', { ...query, view: 'all' }],
    ['another owed value', { ...query, owed: '1' }],
    ['an invalid period', { ...query, periodId: '' }],
    ['an overdue reminder without a period', { view: 'overdue', siteId: casa, owed: 'true' }],
    ['a payment reminder without a period', { view: 'unpaid', siteId: casa, owed: 'true' }],
  ])('rejects %s', (_name, value) => {
    expect(() => reminderStateInput(value)).toThrow(expect.objectContaining({ status: 400 }));
  });
});
