import { describe, expect, it } from 'vitest';
import { lastReminderCoGrants, reminderInput, reminderKind, toReminder } from './member-reminders.js';

const periodId = '11111111-1111-4111-8111-111111111111';
const valid = { kind: 'overdue', language: 'fr', periodId };

describe('confirmed reminder body', () => {
  it('accepts every kind and language', () => {
    for (const language of ['fr', 'darija', 'en']) {
      expect(reminderInput({ ...valid, language })).toEqual({ ...valid, language });
    }
    for (const kind of ['expiring', 'expired']) {
      expect(reminderInput({ kind, language: 'fr', periodId: null })).toEqual({ kind, language: 'fr', periodId: null });
      expect(reminderInput({ ...valid, kind })).toEqual({ ...valid, kind });
    }
  });

  it.each([
    ['no body', undefined],
    ['an unknown kind', { ...valid, kind: 'receipt' }],
    ['an unknown language', { ...valid, language: 'ar' }],
    ['an overdue reminder without a period', { ...valid, periodId: null }],
    ['a period that is not an ID', { ...valid, periodId: '12' }],
    ['a missing period', { kind: 'expired', language: 'fr' }],
    ['a phone', { ...valid, phone: '+212600000001' }],
    ['a message', { ...valid, message: 'Bonjour' }],
    ['a time', { ...valid, sentAt: '2026-12-28T10:00:00.000Z' }],
  ])('rejects %s', (_name, body) => {
    expect(() => reminderInput(body)).toThrow(expect.objectContaining({ status: 400 }));
  });

  it('rejects a missing or unknown kind in the query', () => {
    expect(reminderKind('expired')).toBe('expired');
    for (const kind of [undefined, '', 'receipt']) {
      expect(() => reminderKind(kind)).toThrow(expect.objectContaining({ status: 400 }));
    }
  });
});

it('asks for the period right only for an unpaid period', () => {
  const permissions = (kind: 'expiring' | 'expired' | 'overdue') => lastReminderCoGrants(kind).map(({ permission }) => permission);
  expect(permissions('overdue')).toEqual(['memberships.read', 'periods.read']);
  expect(permissions('expired')).toEqual(['memberships.read']);
  expect(permissions('expiring')).toEqual(['memberships.read']);
});

it('returns only the public fields', () => {
  const row = {
    id: periodId, kind: 'expired', language: 'darija', subjectDate: '2026-12-31',
    sentAt: '2026-12-28 10:00:00.123456+00', sentByName: null,
    organizationId: 'hidden', sentByAuthUserId: 'hidden',
  } as const;
  expect(toReminder(row)).toEqual({
    id: periodId, kind: 'expired', language: 'darija', subjectDate: '2026-12-31',
    sentAt: '2026-12-28T10:00:00.123Z', sentByName: null,
  });
});
