import { describe, expect, it } from 'vitest';
import {
  addCalendarDays,
  addCalendarMonths,
  computePaymentPeriod,
  diffCalendarDays,
  hasLaterTimelineEvents,
  inferPaymentDuration,
  recalculateSubscriptionEnd,
  timelineVersionFor,
  type SubscriptionTimelineEvent,
} from './subscription-end-date.js';

describe('subscription-end-date', () => {
  it('computes payment period from end of running trial and from payment day when expired (AC10)', () => {
    const beforeEnd = computePaymentPeriod('2026-03-19', '2026-03-12', 1);
    expect(beforeEnd).toEqual({
      periodStartsOn: '2026-03-19',
      newEndsOn: '2026-04-19',
      startedFrom: 'previous_end',
    });

    const onEndDay = computePaymentPeriod('2026-03-19', '2026-03-19', 1);
    expect(onEndDay).toEqual({
      periodStartsOn: '2026-03-19',
      newEndsOn: '2026-04-19',
      startedFrom: 'previous_end',
    });

    const afterEnd = computePaymentPeriod('2026-03-19', '2026-03-25', 1);
    expect(afterEnd).toEqual({
      periodStartsOn: '2026-03-25',
      newEndsOn: '2026-04-25',
      startedFrom: 'payment_date',
    });
  });

  it('returns to previous end date when the only payment is cancelled (AC3)', () => {
    const result = recalculateSubscriptionEnd({
      baseEndsOn: '2026-12-31',
      events: [],
    });
    expect(result).toBe('2026-12-31');
  });

  it('keeps second payment when first payment is cancelled and proposes 31 January, never 31 December (AC7)', () => {
    const p1: SubscriptionTimelineEvent = {
      kind: 'payment',
      id: '00000000-0000-4000-8000-000000000001',
      at: '2026-12-20T10:00:00.000Z',
      paidOn: '2026-12-20',
      durationMonths: 1,
      durationDays: 0,
      startedFrom: 'previous_end',
    };
    const p2: SubscriptionTimelineEvent = {
      kind: 'payment',
      id: '00000000-0000-4000-8000-000000000002',
      at: '2027-01-20T10:00:00.000Z',
      paidOn: '2027-01-20',
      durationMonths: 1,
      durationDays: 0,
      startedFrom: 'previous_end',
    };

    expect(recalculateSubscriptionEnd({ baseEndsOn: '2026-12-31', events: [p1, p2] })).toBe('2027-02-28');
    expect(hasLaterTimelineEvents({ id: p1.id, at: p1.at }, [p1, p2])).toBe(true);
    expect(hasLaterTimelineEvents({ id: p2.id, at: p2.at }, [p1, p2])).toBe(false);
    expect(recalculateSubscriptionEnd({ baseEndsOn: '2026-12-31', events: [p2] })).toBe('2027-01-31');
  });

  it('keeps a 7-day extension after a cancelled earlier payment (AC8)', () => {
    const p1: SubscriptionTimelineEvent = {
      kind: 'payment',
      id: '00000000-0000-4000-8000-000000000001',
      at: '2026-12-20T10:00:00.000Z',
      paidOn: '2026-12-20',
      durationMonths: 1,
      durationDays: 0,
      startedFrom: 'previous_end',
    };
    const ext: SubscriptionTimelineEvent = {
      kind: 'extension',
      id: '00000000-0000-4000-8000-000000000003',
      at: '2027-01-05T10:00:00.000Z',
      days: 7,
    };

    expect(recalculateSubscriptionEnd({ baseEndsOn: '2026-12-31', events: [p1, ext] })).toBe('2027-02-07');
    expect(hasLaterTimelineEvents({ id: p1.id, at: p1.at }, [p1, ext])).toBe(true);
    expect(recalculateSubscriptionEnd({ baseEndsOn: '2026-12-31', events: [ext] })).toBe('2027-01-07');
  });

  it('changes timeline version when another admin records a concurrent payment (AC9)', () => {
    const p1: SubscriptionTimelineEvent = {
      kind: 'payment',
      id: '00000000-0000-4000-8000-000000000001',
      at: '2026-12-20T10:00:00.000Z',
      paidOn: '2026-12-20',
      durationMonths: 1,
      durationDays: 0,
      startedFrom: 'previous_end',
    };
    const p2: SubscriptionTimelineEvent = {
      kind: 'payment',
      id: '00000000-0000-4000-8000-000000000002',
      at: '2027-01-20T10:00:00.000Z',
      paidOn: '2027-01-20',
      durationMonths: 1,
      durationDays: 0,
      startedFrom: 'previous_end',
    };
    const v1 = timelineVersionFor('2026-12-31', [p1]);
    const v2 = timelineVersionFor('2026-12-31', [p1, p2]);
    expect(v1).not.toBe(v2);
  });

  it('infers exact calendar months and custom day counts', () => {
    expect(inferPaymentDuration('2026-12-31', '2027-01-31')).toEqual({ durationMonths: 1, durationDays: 0 });
    expect(inferPaymentDuration('2027-01-31', '2027-02-28')).toEqual({ durationMonths: 1, durationDays: 0 });
    expect(inferPaymentDuration('2026-03-01', '2026-03-16')).toEqual({ durationMonths: 0, durationDays: 15 });
    expect(addCalendarMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addCalendarDays('2026-12-31', 7)).toBe('2027-01-07');
    expect(diffCalendarDays('2026-12-31', '2027-01-07')).toBe(7);
  });
});
