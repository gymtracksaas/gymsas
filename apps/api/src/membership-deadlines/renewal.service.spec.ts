import type { CredentialGateService } from '../auth/credential-gate.service.js';
import { allowAllCredentialGateFor } from '../../test/support/credential-gate-test-double.js';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { newVerifier } from '../payments/cash-code.js';
import {
  financialHarness,
  type FakeAgreement,
  type FakePeriod,
  type FinancialFixture,
} from '../payments/financial-test-support.js';
import { RenewalService } from './renewal.service.js';

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const siteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const originalId = '22222222-2222-4222-8222-222222222222';
const renewedId = '22222222-2222-4222-8222-222222222223';
const secondOriginalId = '22222222-2222-4222-8222-222222222229';
const secondRenewedId = '22222222-2222-4222-8222-222222222224';
const memberId = '11111111-1111-4111-8111-111111111111';
const planId = '66666666-6666-4666-8666-666666666666';
const freePlanId = '66666666-6666-4666-8666-666666666667';
const periodId = '33333333-3333-4333-8333-333333333333';
const paymentId = '44444444-4444-4444-8444-444444444444';
const user = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', email: 'owner@example.test' };

function plan(id: string, price: string) {
  return { id, organizationId, name: 'Mensuel', durationMonths: 1, price, isActive: true };
}

function site() {
  return { id: siteId, organizationId, name: 'Atlas One', timezone: 'Africa/Casablanca' };
}

function member() {
  return {
    id: memberId, organizationId, siteId, fullName: 'Atlas One', firstName: 'Atlas', lastName: 'One',
    phone: '+212600000001', email: null, status: 'active' as const, memberNumber: 'GT-000042', memberCode: 124,
    createdAt: new Date('2020-01-01T00:00:00Z'), updatedAt: new Date('2020-01-01T00:00:00Z'),
  };
}

function agreement(overrides: Partial<FakeAgreement> = {}): FakeAgreement {
  return {
    id: originalId,
    organizationId,
    siteId,
    customerId: memberId,
    membershipPlanId: planId,
    startDate: '2020-01-01',
    endDate: '2020-02-01',
    priceMinor: 25000n,
    intervalMonths: 1,
    calendarRuleId: 'calendar_anniversary_v1',
    currency: 'MAD',
    status: 'active',
    createdAt: new Date('2020-01-01T00:00:00Z'),
    updatedAt: new Date('2020-01-01T00:00:00Z'),
    ...overrides,
  };
}

function renewedAgreement(overrides: Partial<FakeAgreement> = {}): FakeAgreement {
  return agreement({ id: renewedId, startDate: '2020-02-02', endDate: '2020-03-01', ...overrides });
}

function createdPeriod(overrides: Partial<FakePeriod> = {}): FakePeriod {
  return {
    id: periodId,
    organizationId,
    siteId,
    customerId: memberId,
    membershipId: renewedId,
    startsOn: '2020-02-02',
    endsOnExclusive: '2020-03-02',
    dueDate: '2020-02-02',
    priceMinor: 25000n,
    status: 'expected',
    exemptReason: null,
    createdAt: new Date('2020-02-02T00:00:00Z'),
    ...overrides,
  };
}

function renewedPeriodRow() {
  return {
    period: createdPeriod(),
    state: 'unpaid' as const, paymentId: null, timezone: 'Africa/Casablanca', localDate: '2026-01-15',
  };
}

function baseFixture(overrides: Partial<FinancialFixture> = {}): FinancialFixture {
  return {
    membership: { id: 'owner', authUserId: user.id, organizationId, role: 'owner', customRoleId: null },
    organizationId,
    organizationStatus: 'active',
    grantedPermissionKeys: [],
    siteIds: [],
    periods: [],
    payments: [],
    agreement: null,
    memberStatus: null,
    previousCommand: null,
    insertedPeriod: null,
    failInsertTable: null,
    plans: [plan(planId, '250.00'), plan(freePlanId, '0.00')],
    siteRows: [site()],
    customerRows: [member()],
    ...overrides,
  };
}

function setup(fixture: FinancialFixture, rollout = RbacRolloutState.disabled()) {
  const harness = financialHarness(fixture);
  const service = new RenewalService(harness.database, rollout, allowAllCredentialGateFor(harness.database) as unknown as CredentialGateService);
  return {
    options: () => service.optionsForRequest(user, () => ({ organizationId, id: originalId })),
    renew: (body: unknown, key?: string) => service.renew(user, organizationId, originalId, body, key),
    renewMembership: (membershipId: string, body: unknown, key?: string) =>
      service.renew(user, organizationId, membershipId, body, key),
    fixture: harness.fixture,
    writes: harness.writes,
    selects: harness.selects,
    statements: harness.statements,
  };
}

const legacyBody = { planId, startDate: '2020-02-02', endDate: '2020-03-01', price: '250.00' };
const atomicBody = { ...legacyBody, collectCash: true };
const legacyHash = hash({ planId, startDate: '2020-02-02', endDate: '2020-03-01', price: '250.00' });
const atomicHash = hash({ planId, startDate: '2020-02-02', endDate: '2020-03-01', price: '250.00', collectCash: true });
const requestHash = hash({
  membershipId: originalId, planId, startDate: '2020-02-02', endDate: '2020-03-01',
  price: '250.00', collectCash: true,
});
const requestKey = 'renewal-request-key-00001';

function hash(payload: unknown) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

describe('renewal options', () => {
  it('reports a late renewal from the site-local day with a contiguous fallback', async () => {
    const { options, selects } = setup(baseFixture({ agreement: agreement() }));

    const result = await options() as Record<string, unknown>;
    expect(result.isLate).toBe(true);
    expect(result.expiredOn).toBe('2020-02-01');
    expect(result.todayStart).toBe(result.defaultStart);
    expect(result.start).toBe(result.defaultStart);
    expect(result.contiguousStart).toBe('2020-02-02');
    expect(result.planId).toBe(planId);
    expect(result.plans).toEqual([
      { ...plan(planId, '250.00'), quote: expect.objectContaining({ totalMinor: '25000' }), offers: [] },
      { ...plan(freePlanId, '0.00'), quote: expect.objectContaining({ totalMinor: '0' }), offers: [] },
    ]);
    expect(selects.filter((table) => table === 'membership_plans')).toHaveLength(1);
    expect(selects.filter((table) => table === 'sites')).toHaveLength(0);
  });

  it('proposes the current Casablanca day at 23:30, not the next one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime('2026-12-31T23:30:00.000Z');
    try {
      const { options } = setup(baseFixture({ agreement: agreement() }));
      const result = await options() as Record<string, unknown>;
      expect(result.todayStart).toBe('2026-12-31');
      expect(result.defaultStart).toBe('2026-12-31');
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports an early renewal from the day after coverage with no expiry', async () => {
    const { options } = setup(baseFixture({ agreement: agreement({ endDate: '2099-12-31' }) }));

    const result = await options() as Record<string, unknown>;
    expect(result.isLate).toBe(false);
    expect(result.expiredOn).toBeNull();
    expect(result.start).toBe('2100-01-01');
    expect(result.defaultStart).toBe('2100-01-01');
    expect(result.contiguousStart).toBe('2100-01-01');
    expect(result.todayStart).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('legacy renewal (collectCash omitted)', () => {
  it('renews without an Idempotency-Key and keeps the legacy response', async () => {
    const { renew, writes, selects } = setup(baseFixture({
      agreement: agreement(),
      insertedMembership: renewedAgreement(),
      insertedPeriod: createdPeriod(),
    }));

    await expect(renew(legacyBody)).resolves.toEqual({ id: renewedId, periodId });
    expect(selects.filter(table => table === 'customers')).toHaveLength(1);
    expect(selects.filter(table => table === 'membership_plans')).toHaveLength(1);
    expect(selects).not.toContain('membership_periods');
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app.memberships'))).toBe(true);
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app.membership_periods'))).toBe(true);
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app.payments'))).toBe(false);
  });

  it('replays the stored legacy receipt without a second agreement', async () => {
    const { renew, writes } = setup(baseFixture({
      agreement: agreement(),
      periods: [renewedPeriodRow()],
      previousCommand: { resourceId: renewedId, requestHash: legacyHash },
    }));

    await expect(renew(legacyBody)).resolves.toEqual({ id: renewedId, periodId });
    expect(writes).toEqual([]);
  });

  it('conflicts with a different body under the same original membership', async () => {
    const { renew, writes } = setup(baseFixture({
      agreement: agreement(),
      previousCommand: { resourceId: renewedId, requestHash: legacyHash },
    }));

    await expect(renew({ ...legacyBody, startDate: '2020-03-02', endDate: '2021-03-01' }))
      .rejects.toMatchObject({ response: { code: 'BUSINESS_CONFLICT' } });
    expect(writes).toEqual([]);
  });
});

describe('atomic renewal (collectCash true)', () => {
  it('requires the Idempotency-Key header before any statement', async () => {
    const { renew, writes } = setup(baseFixture({ agreement: agreement() }));

    await expect(renew(atomicBody)).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
    expect(writes).toEqual([]);
  });

  it('collects cash and returns the exact receipt summary for a paid plan', async () => {
    const { renew, writes } = setup(baseFixture({
      agreement: agreement(),
      insertedMembership: renewedAgreement(),
      insertedPeriod: createdPeriod(),
    }));

    const result = await renew(atomicBody, 'renewal-atomic-key-000001') as Record<string, unknown>;
    expect(result.id).toBe(renewedId);
    expect(result.periodId).toBe(periodId);
    expect(result.receipt).toEqual({
      membershipId: renewedId,
      paymentId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      exempt: false,
      member: { id: memberId, fullName: 'Atlas One', firstName: 'Atlas', lastName: 'One', phone: '+212600000001', memberNumber: 'GT-000042', memberCode: '124' },
      site: { id: siteId, name: 'Atlas One' },
      plan: { id: planId, name: 'Mensuel', durationMonths: 1 },
      startDate: '2020-02-02',
      endDate: '2020-03-01',
      nextPaymentDate: '2020-03-01',
      amountMinor: '25000',
      currency: 'MAD',
      recordedAt: createdPeriod().createdAt.toISOString(),
    });
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app.payments'))).toBe(true);
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app.period_settlements'))).toBe(true);
  });

  it('replays the same receipt without any second write', async () => {
    const { renew, writes } = setup(baseFixture({
      agreement: agreement(),
      insertedMembership: renewedAgreement(),
      periods: [renewedPeriodRow()],
      payments: [{
        payment: {
          id: paymentId, organizationId, membershipPeriodId: periodId, amountMinor: 25000n,
          currency: 'MAD', method: 'cash', receivedAt: new Date('2026-01-15T10:00:00.000Z'),
          recordedAt: new Date('2026-01-15T10:00:00.000Z'), recordedByAuthUserId: user.id,
          collectedSiteId: siteId, backdateReason: null,
        },
        siteId, memberId, membershipId: renewedId, state: 'paid', reversal: null,
      }],
      previousCommands: [{ key: 'renewal-atomic-key-000002', operation: 'membership-renew.request', resourceId: renewedId, requestHash }],
    }));

    const result = await renew(atomicBody, 'renewal-atomic-key-000002') as Record<string, unknown>;
    expect(result.id).toBe(renewedId);
    expect(result.periodId).toBe(periodId);
    expect(result.receipt).toMatchObject({ paymentId, exempt: false, amountMinor: '25000' });
    expect(writes).toEqual([]);
  });

  it('persists a failed PIN attempt while zero business rows are written', async () => {
    const { renew, writes, statements } = setup(baseFixture({
      agreement: agreement(),
      cashPinRequired: true,
      staffCashPin: { verifier: await newVerifier('1234'), failures: 0, blockedUntil: null },
    }));

    await expect(renew({ ...atomicBody, pin: '9999' }, 'renewal-atomic-key-000003'))
      .rejects.toMatchObject({ response: { code: 'CASH_CODE_INVALID' } });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.sql).toContain('UPDATE private.staff_cash_pins');
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app'))).toBe(false);
    const pinReads = statements.filter((statement) => statement.includes('staff_cash_pin_verifiers'));
    expect(pinReads).toHaveLength(1);
    expect(pinReads[0]).toContain('FOR UPDATE OF v, p');
  });

  it('collects with a valid PIN and fetches the paid plan once', async () => {
    const { renew, writes, selects } = setup(baseFixture({
      agreement: agreement(),
      cashPinRequired: true,
      staffCashPin: { verifier: await newVerifier('1234'), failures: 0, blockedUntil: null },
      insertedMembership: renewedAgreement(),
      insertedPeriod: createdPeriod(),
    }));

    const result = await renew({ ...atomicBody, pin: '1234' }, 'renewal-atomic-key-000007') as Record<string, unknown>;
    expect(result.id).toBe(renewedId);
    expect(result.receipt).toMatchObject({ paymentId: expect.stringMatching(/^[0-9a-f-]{36}$/i), exempt: false, amountMinor: '25000' });
    expect(selects.filter((table) => table === 'membership_plans')).toHaveLength(1);
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app.payments'))).toBe(true);
  });

  it('skips the PIN gate and the payment for a free plan', async () => {
    const { renew, writes, selects } = setup(baseFixture({
      agreement: agreement({ membershipPlanId: freePlanId, priceMinor: 0n }),
      cashPinRequired: true,
      plans: [plan(freePlanId, '0.00')],
      insertedMembership: renewedAgreement({ membershipPlanId: freePlanId, priceMinor: 0n }),
      insertedPeriod: createdPeriod({ priceMinor: 0n, status: 'exempt', exemptReason: 'Free plan' }),
    }));

    const result = await renew({
      planId: freePlanId, startDate: '2020-02-02', endDate: '2020-03-01', price: '0.00', collectCash: true,
    }, 'renewal-atomic-key-000004') as Record<string, unknown>;
    expect(result.id).toBe(renewedId);
    expect(result.receipt).toMatchObject({ paymentId: null, exempt: true, amountMinor: '0' });
    expect(selects.filter((table) => table === 'membership_plans')).toHaveLength(1);
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app.payments'))).toBe(false);
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app.membership_periods'))).toBe(true);
  });

  it('records one request-level receipt beside the one-renewal guard', async () => {
    const { renew, writes } = setup(baseFixture({
      agreement: agreement(),
      insertedMembership: renewedAgreement(),
      insertedPeriod: createdPeriod(),
    }));

    await renew(atomicBody, requestKey);
    const keyed = (writes.filter((write) => write.table === 'idempotency_requests') as Array<{ values: Record<string, unknown> }>)
      .map((write) => write.values);
    expect(keyed).toHaveLength(3);
    expect(keyed.map((values) => values.operation)).toEqual([
      'membership-period.create', 'membership.renew', 'membership-renew.request',
    ]);
    expect(keyed[1]).toMatchObject({ idempotencyKey: originalId, resourceId: renewedId });
    expect(keyed[2]).toMatchObject({ idempotencyKey: requestKey, resourceId: renewedId });
  });

  it('replays the request record for the same key, membership and body', async () => {
    const { renew, writes, selects } = setup(baseFixture({
      agreement: agreement(),
      insertedMembership: renewedAgreement(),
      periods: [renewedPeriodRow()],
      payments: [{
        payment: {
          id: paymentId, organizationId, membershipPeriodId: periodId, amountMinor: 25000n,
          currency: 'MAD', method: 'cash', receivedAt: new Date('2026-01-15T10:00:00.000Z'),
          recordedAt: new Date('2026-01-15T10:00:00.000Z'), recordedByAuthUserId: user.id,
          collectedSiteId: siteId, backdateReason: null,
        },
        siteId, memberId, membershipId: renewedId, state: 'paid', reversal: null,
      }],
      previousCommands: [{ key: requestKey, operation: 'membership-renew.request', resourceId: renewedId, requestHash }],
    }));

    const result = await renew(atomicBody, requestKey) as Record<string, unknown>;
    expect(result.id).toBe(renewedId);
    expect(result.receipt).toMatchObject({ paymentId, exempt: false, amountMinor: '25000' });
    expect(selects.filter(table => ['customers', 'memberships', 'membership_periods'].includes(table)))
      .toEqual(['memberships']);
    expect(writes).toEqual([]);
  });

  it('conflicts when the same key names a different original membership', async () => {
    const { renew, writes } = setup(baseFixture({
      agreement: agreement(),
      previousCommands: [{
        key: requestKey,
        operation: 'membership-renew.request',
        resourceId: renewedId,
        requestHash: hash({
          membershipId: '22222222-2222-4222-8222-222222222229', planId, startDate: '2020-02-02',
          endDate: '2020-03-01', price: '250.00', collectCash: true,
        }),
      }],
    }));

    await expect(renew(atomicBody, requestKey))
      .rejects.toMatchObject({ response: { code: 'BUSINESS_CONFLICT' } });
    expect(writes).toEqual([]);
  });

  it('conflicts when the same key and membership carry a different body', async () => {
    const { renew, writes } = setup(baseFixture({
      agreement: agreement(),
      previousCommands: [{ key: requestKey, operation: 'membership-renew.request', resourceId: renewedId, requestHash }],
    }));

    await expect(renew({ ...atomicBody, startDate: '2020-03-02', endDate: '2020-04-01' }, requestKey))
      .rejects.toMatchObject({ response: { code: 'BUSINESS_CONFLICT' } });
    expect(writes).toEqual([]);
  });

  it('keeps the single existing agreement when a different key renews the same membership', async () => {
    const { renew, writes } = setup(baseFixture({
      agreement: agreement(),
      insertedMembership: renewedAgreement(),
      periods: [renewedPeriodRow()],
      payments: [{
        payment: {
          id: paymentId, organizationId, membershipPeriodId: periodId, amountMinor: 25000n,
          currency: 'MAD', method: 'cash', receivedAt: new Date('2026-01-15T10:00:00.000Z'),
          recordedAt: new Date('2026-01-15T10:00:00.000Z'), recordedByAuthUserId: user.id,
          collectedSiteId: siteId, backdateReason: null,
        },
        siteId, memberId, membershipId: renewedId, state: 'paid', reversal: null,
      }],
      previousCommands: [{ key: originalId, operation: 'membership.renew', resourceId: renewedId, requestHash: atomicHash }],
    }));

    const result = await renew(atomicBody, 'renewal-atomic-key-000005') as Record<string, unknown>;
    expect(result.id).toBe(renewedId);
    expect(result.receipt).toMatchObject({ paymentId, exempt: false, amountMinor: '25000' });
    const keyed = (writes.filter((write) => write.table === 'idempotency_requests') as Array<{ values: Record<string, unknown> }>)
      .map((write) => write.values);
    expect(keyed).toHaveLength(1);
    expect(keyed[0]).toMatchObject({
      idempotencyKey: 'renewal-atomic-key-000005',
      operation: 'membership-renew.request',
      resourceId: renewedId,
    });
  });

  it('does not let a bound key renew a second membership through its guard', async () => {
    const { renewMembership, writes } = setup(baseFixture({
      agreement: agreement(),
      previousCommands: [
        { key: originalId, operation: 'membership.renew', resourceId: renewedId, requestHash: atomicHash },
        { key: requestKey, operation: 'membership-renew.request', resourceId: renewedId, requestHash },
        { key: secondOriginalId, operation: 'membership.renew', resourceId: secondRenewedId,
          requestHash: hash({ planId, startDate: '2020-03-02', endDate: '2020-04-01', price: '250.00', collectCash: true }) },
      ],
    }));

    await expect(renewMembership(secondOriginalId,
      { planId, startDate: '2020-03-02', endDate: '2020-04-01', price: '250.00', collectCash: true }, requestKey))
      .rejects.toMatchObject({ response: { code: 'BUSINESS_CONFLICT' } });
    expect(writes).toEqual([]);
  });

  it('binds a fresh key resolved through the guard and blocks its reuse', async () => {
    const { renew, renewMembership, writes } = setup(baseFixture({
      agreement: agreement(),
      insertedMembership: renewedAgreement(),
      periods: [renewedPeriodRow()],
      payments: [{
        payment: {
          id: paymentId, organizationId, membershipPeriodId: periodId, amountMinor: 25000n,
          currency: 'MAD', method: 'cash', receivedAt: new Date('2026-01-15T10:00:00.000Z'),
          recordedAt: new Date('2026-01-15T10:00:00.000Z'), recordedByAuthUserId: user.id,
          collectedSiteId: siteId, backdateReason: null,
        },
        siteId, memberId, membershipId: renewedId, state: 'paid', reversal: null,
      }],
      previousCommands: [{ key: originalId, operation: 'membership.renew', resourceId: renewedId, requestHash: atomicHash }],
    }));

    const result = await renew(atomicBody, 'renewal-atomic-key-000006') as Record<string, unknown>;
    expect(result.id).toBe(renewedId);
    expect(result.receipt).toMatchObject({ paymentId, exempt: false, amountMinor: '25000' });
    const keyed = (writes.filter((write) => write.table === 'idempotency_requests') as Array<{ values: Record<string, unknown> }>)
      .map((write) => write.values);
    expect(keyed).toHaveLength(1);
    expect(keyed[0]).toMatchObject({
      idempotencyKey: 'renewal-atomic-key-000006',
      operation: 'membership-renew.request',
      resourceId: renewedId,
    });

    await expect(renewMembership(secondOriginalId,
      { planId, startDate: '2020-03-02', endDate: '2020-04-01', price: '250.00', collectCash: true },
      'renewal-atomic-key-000006'))
      .rejects.toMatchObject({ response: { code: 'BUSINESS_CONFLICT' } });
    expect(writes).toHaveLength(2);
  });
});
