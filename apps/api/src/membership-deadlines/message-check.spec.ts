import { describe, expect, it } from 'vitest';
import {
  decideMessageCheck,
  messageCheckInput,
  type MessageCheckRow,
  type ReceiptCheck,
  type ReminderCheck,
} from './message-check.js';

const phone = '+212600000001';
const newPhone = '+212600000002';
const periodId = '11111111-1111-4111-8111-111111111111';
const paymentId = '22222222-2222-4222-8222-222222222222';
const settlementId = '33333333-3333-4333-8333-333333333333';
const full = { periods: true, payments: true };
const cashier = { periods: true, payments: false };
const membershipsOnly = { periods: false, payments: false };

const unpaid: MessageCheckRow = {
  phone, membershipStatus: 'active', startDate: '2026-12-01', endDate: '2026-12-31', ended: false,
  hasSuccessor: false, periodStatus: 'expected', dueDate: '2026-12-01', priceMinor: 20000n, settlementId: null,
};
const paid: MessageCheckRow = { ...unpaid, settlementId };
const exempt: MessageCheckRow = { ...unpaid, periodStatus: 'exempt', priceMinor: 0n };
const noPeriod: MessageCheckRow = { ...unpaid, periodStatus: null, dueDate: null, priceMinor: null };

const due: ReminderCheck = {
  purpose: 'reminder', phone, periodId, dateKind: 'payment-due', date: '2026-12-01', ended: false, amountMinor: '20000',
};
const end: ReminderCheck = {
  purpose: 'reminder', phone, periodId: null, dateKind: 'membership-end', date: '2026-12-31', ended: false, amountMinor: null,
};
const receipt: ReceiptCheck = {
  purpose: 'receipt', phone, paymentId, startDate: '2026-12-01', endDate: '2026-12-31',
};

describe('reminder decision', () => {
  it('is ready when the phone, the date and the amount are the same', () => {
    expect(decideMessageCheck(unpaid, due, cashier)).toEqual({ result: 'ready', phone });
    expect(decideMessageCheck(unpaid, { ...end, amountMinor: '20000' }, cashier)).toEqual({ result: 'ready', phone });
    expect(decideMessageCheck({ ...paid, ended: true }, { ...end, ended: true }, cashier)).toEqual({ result: 'ready', phone });
  });

  it('reports only the phone when nothing else changed', () => {
    expect(decideMessageCheck({ ...unpaid, phone: newPhone }, due, full)).toEqual({ result: 'phone-changed', phone: newPhone });
    expect(decideMessageCheck({ ...unpaid, phone: null }, due, full)).toEqual({ result: 'phone-changed', phone: null });
    expect(decideMessageCheck({ ...unpaid, phone: null }, { ...due, phone: null }, full))
      .toEqual({ result: 'phone-changed', phone: null });
    expect(decideMessageCheck(unpaid, { ...due, phone: null }, full)).toEqual({ result: 'phone-changed', phone });
  });

  it('puts a changed detail before a changed phone', () => {
    expect(decideMessageCheck({ ...paid, phone: newPhone }, due, cashier)).toEqual({
      result: 'details-changed', phone: newPhone,
      details: {
        purpose: 'reminder', status: 'settled', ended: false, endDate: '2026-12-31', dueDate: '2026-12-01', amountMinor: null,
      },
    });
  });

  it.each([
    ['a paid period', paid, due, 'settled'],
    ['an exempt period', exempt, due, 'settled'],
    ['a cancelled period', { ...unpaid, periodStatus: 'cancelled' as const }, due, 'cancelled'],
    ['a period of another membership', noPeriod, due, 'cancelled'],
    ['a cancelled membership at its end', { ...paid, membershipStatus: 'cancelled' as const }, end, 'cancelled'],
    ['a renewed member who owes nothing', { ...paid, hasSuccessor: true }, end, 'renewed'],
    ['a renewed member without a period', { ...noPeriod, hasSuccessor: true }, end, 'renewed'],
    ['another end date', { ...paid, endDate: '2027-01-15' }, end, 'current'],
    ['another due date', { ...unpaid, dueDate: '2026-12-02' }, due, 'current'],
    ['another amount', { ...unpaid, priceMinor: 25000n }, due, 'current'],
    ['an amount that appeared', unpaid, end, 'current'],
  ])('refuses %s', (_name, row, check, status) => {
    expect(decideMessageCheck(row, check, cashier)).toMatchObject({ result: 'details-changed', phone, details: { status } });
  });

  it('refuses a renewal text that still says the membership is running after it ended', () => {
    const ended = { ...paid, ended: true };
    expect(decideMessageCheck(ended, end, cashier)).toMatchObject({
      result: 'details-changed', phone, details: { status: 'current', ended: true, endDate: '2026-12-31' },
    });
    expect(decideMessageCheck({ ...noPeriod, ended: true }, end, membershipsOnly))
      .toMatchObject({ result: 'details-changed', details: { ended: true } });
    expect(decideMessageCheck({ ...unpaid, ended: true }, { ...end, amountMinor: '20000' }, cashier))
      .toEqual({ result: 'ready', phone });
    expect(decideMessageCheck({ ...unpaid, ended: true }, due, cashier)).toEqual({ result: 'ready', phone });
  });

  it('keeps a renewed member who still owes money as current', () => {
    expect(decideMessageCheck({ ...unpaid, hasSuccessor: true }, { ...end, amountMinor: '20000' }, cashier))
      .toEqual({ result: 'ready', phone });
  });

  it('still allows a reminder for the debt of a cancelled membership', () => {
    expect(decideMessageCheck({ ...unpaid, membershipStatus: 'cancelled' }, due, cashier)).toEqual({ result: 'ready', phone });
  });

  it('returns no period data without the right to read periods', () => {
    expect(decideMessageCheck(unpaid, end, membershipsOnly)).toEqual({ result: 'ready', phone });
    expect(decideMessageCheck(unpaid, { ...end, amountMinor: '20000' }, membershipsOnly)).toEqual({ result: 'details-hidden' });
    expect(decideMessageCheck(unpaid, due, membershipsOnly)).toEqual({ result: 'details-hidden' });
    expect(decideMessageCheck({ ...unpaid, endDate: '2027-01-15' }, end, membershipsOnly)).toEqual({
      result: 'details-changed', phone,
      details: { purpose: 'reminder', status: 'current', ended: false, endDate: '2027-01-15', dueDate: null, amountMinor: null },
    });
  });
});

describe('receipt decision', () => {
  it('is ready while the payment settles the period or the period is exempt', () => {
    expect(decideMessageCheck(paid, receipt, cashier)).toEqual({ result: 'ready', phone });
    expect(decideMessageCheck(exempt, { ...receipt, paymentId: null }, cashier)).toEqual({ result: 'ready', phone });
    expect(decideMessageCheck({ ...paid, phone: null }, receipt, cashier)).toEqual({ result: 'phone-changed', phone: null });
  });

  it('stays valid after the membership is cancelled while the payment stands', () => {
    expect(decideMessageCheck({ ...paid, membershipStatus: 'cancelled' }, receipt, cashier)).toEqual({ result: 'ready', phone });
  });

  it('shows changed dates to everyone', () => {
    expect(decideMessageCheck({ ...paid, endDate: '2027-01-15' }, receipt, cashier)).toEqual({
      result: 'details-changed', phone,
      details: { purpose: 'receipt', status: 'valid', startDate: '2026-12-01', endDate: '2027-01-15' },
    });
  });

  it.each([
    ['the payment no longer settles the period', unpaid, receipt],
    ['the membership has no such payment', noPeriod, receipt],
    ['the period is cancelled', { ...paid, periodStatus: 'cancelled' as const }, receipt],
    ['the period is not exempt', noPeriod, { ...receipt, paymentId: null }],
    ['the dates and the phone changed too', { ...unpaid, phone: newPhone, endDate: '2027-01-15' }, receipt],
  ])('hides the change from a cashier and shows it with payments.read when %s', (_name, row, check) => {
    expect(decideMessageCheck(row, check, cashier)).toEqual({ result: 'details-hidden' });
    expect(decideMessageCheck(row, check, full)).toEqual({
      result: 'details-changed', phone: row.phone,
      details: { purpose: 'receipt', status: 'cancelled', startDate: row.startDate, endDate: row.endDate },
    });
  });
});

describe('message check body', () => {
  it('accepts the exact reminder and receipt bodies', () => {
    expect(messageCheckInput(due)).toEqual(due);
    expect(messageCheckInput(end)).toEqual(end);
    expect(messageCheckInput(receipt)).toEqual(receipt);
    expect(messageCheckInput({ ...receipt, phone: null, paymentId: null })).toEqual({ ...receipt, phone: null, paymentId: null });
  });

  it.each([
    ['no body', undefined],
    ['an unknown purpose', { ...due, purpose: 'other' }],
    ['an unknown field', { ...due, message: 'Bonjour' }],
    ['a receipt field on a reminder', { ...due, paymentId }],
    ['a missing field', { ...due, amountMinor: undefined }],
    ['an ended state that is not a boolean', { ...end, ended: 'no' }],
    ['a payment reminder without a period', { ...due, periodId: null }],
    ['a decimal amount', { ...due, amountMinor: '200.00' }],
    ['a numeric amount', { ...due, amountMinor: 20000 }],
    ['an impossible date', { ...due, date: '2026-02-30' }],
    ['a phone longer than the stored column', { ...due, phone: '0'.repeat(31) }],
    ['a receipt without its dates', { purpose: 'receipt', phone, paymentId }],
  ])('rejects %s', (_name, body) => {
    expect(() => messageCheckInput(body)).toThrow(expect.objectContaining({ status: 400 }));
  });
});
