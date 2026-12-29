import { describe, expect, it, vi } from 'vitest';
import type { CredentialGateService } from '../auth/credential-gate.service.js';
import * as scopeModule from '../customer-domain/scope/customer-scope.js';
import { classifyOwnerSubscriptionReminder } from './owner-subscription.js';
import { OwnerSubscriptionService } from './owner-subscription.service.js';

const ORG_ID = '00000000-0000-4000-8000-000000000001';

describe('classifyOwnerSubscriptionReminder', () => {
  it('counts days in Africa/Casablanca around midnight (6 days vs 5 days)', () => {
    const startsAt = new Date('2026-06-20T00:00:00Z');
    const endsAt = new Date('2026-07-19T23:00:00Z');

    const beforeMidnight = classifyOwnerSubscriptionReminder({
      now: new Date('2026-07-14T22:59:59Z'),
      startsAt,
      endsAt,
      timezone: 'Africa/Casablanca',
      isTrial: false,
      hasNextSubscription: false,
    });
    expect(beforeMidnight.localToday).toBe('2026-07-14');
    expect(beforeMidnight.endsOn).toBe('2026-07-20');
    expect(beforeMidnight.daysRemaining).toBe(6);
    expect(beforeMidnight.state).toBe('active');
    expect(beforeMidnight.reminderKind).toBeNull();

    const afterMidnight = classifyOwnerSubscriptionReminder({
      now: new Date('2026-07-14T23:00:01Z'),
      startsAt,
      endsAt,
      timezone: 'Africa/Casablanca',
      isTrial: false,
      hasNextSubscription: false,
    });
    expect(afterMidnight.localToday).toBe('2026-07-15');
    expect(afterMidnight.daysRemaining).toBe(5);
    expect(afterMidnight.state).toBe('ending_soon');
    expect(afterMidnight.reminderKind).toBe('ending_soon');
  });

  it('returns expired reminder after end date without blocking anything', () => {
    const result = classifyOwnerSubscriptionReminder({
      now: new Date('2026-07-20T12:00:00Z'),
      startsAt: new Date('2026-06-20T00:00:00Z'),
      endsAt: new Date('2026-07-19T23:00:00Z'),
      timezone: 'Africa/Casablanca',
      isTrial: false,
      hasNextSubscription: false,
    });
    expect(result.state).toBe('expired');
    expect(result.reminderKind).toBe('expired');
  });

  it('emits no reminder when there is no end date (AC5)', () => {
    const result = classifyOwnerSubscriptionReminder({
      now: new Date('2026-07-15T10:00:00Z'),
      startsAt: new Date('2026-01-01T00:00:00Z'),
      endsAt: null,
      timezone: 'Africa/Casablanca',
      isTrial: false,
      hasNextSubscription: false,
    });
    expect(result.state).toBe('active');
    expect(result.daysRemaining).toBeNull();
    expect(result.reminderKind).toBeNull();
  });

  it('emits no #799 reminder during a trial with 5 days left (AC7)', () => {
    const result = classifyOwnerSubscriptionReminder({
      now: new Date('2026-07-15T10:00:00Z'),
      startsAt: new Date('2026-07-06T00:00:00Z'),
      endsAt: new Date('2026-07-19T23:00:00Z'),
      timezone: 'Africa/Casablanca',
      isTrial: true,
      hasNextSubscription: false,
    });
    expect(result.state).toBe('trial');
    expect(result.daysRemaining).toBe(5);
    expect(result.reminderKind).toBeNull();
  });

  it('emits no reminder when a renewal is already scheduled (AC6/AC8)', () => {
    const result = classifyOwnerSubscriptionReminder({
      now: new Date('2026-07-17T10:00:00Z'),
      startsAt: new Date('2026-06-20T00:00:00Z'),
      endsAt: new Date('2026-07-19T23:00:00Z'),
      timezone: 'Africa/Casablanca',
      isTrial: false,
      hasNextSubscription: true,
    });
    expect(result.state).toBe('active');
    expect(result.reminderKind).toBeNull();
  });
});

describe('OwnerSubscriptionService', () => {
  it('denies non-owner roles with FORBIDDEN (AC4/AC10)', async () => {
    vi.spyOn(scopeModule, 'resolveScope').mockResolvedValue({
      organizationId: ORG_ID,
      role: 'manager',
      siteIds: [],
      organizationStatus: 'active',
      permissions: new Set(),
    });
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work({ execute: async () => [] }),
    } as unknown as CredentialGateService;

    const service = new OwnerSubscriptionService(gate);
    await expect(service.getForOwner({ id: 'manager-user' }, ORG_ID)).rejects.toMatchObject({
      response: { code: 'FORBIDDEN' },
    });
    vi.restoreAllMocks();
  });
});
