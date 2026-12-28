import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { newVerifier } from '../payments/cash-code.js';
import {
  financialHarness,
  type FakeAgreement,
  type FakePeriod,
  type FinancialFixture,
} from '../payments/financial-test-support.js';
import { RegisterAndCollectService } from './register-and-collect.service.js';

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherSiteId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const siteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const newMemberId = '11111111-1111-4111-8111-111111111112';
const membershipId = '22222222-2222-4222-8222-222222222222';
const planId = '66666666-6666-4666-8666-666666666666';
const freePlanId = '66666666-6666-4666-8666-666666666667';
const periodId = '33333333-3333-4333-8333-333333333333';
const paymentId = '44444444-4444-4444-8444-444444444444';
const user = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', email: 'owner@example.test' };
const key = 'register-collect-key-000001';

function plan(id: string, price: string) {
  return { id, organizationId, name: 'Mensuel', durationMonths: 1, price, isActive: true };
}

function site() {
  return { id: siteId, organizationId, name: 'Atlas One', timezone: 'Africa/Casablanca' };
}

function createdMembership(priceMinor: bigint): FakeAgreement {
  return {
    id: membershipId,
    organizationId,
    siteId,
    customerId: newMemberId,
    membershipPlanId: planId,
    startDate: '2026-01-15',
    endDate: '2026-02-14',
    priceMinor,
    intervalMonths: 1,
    calendarRuleId: 'calendar_anniversary_v1',
    currency: 'MAD',
    status: 'active',
    createdAt: new Date('2026-01-15T00:00:00Z'),
    updatedAt: new Date('2026-01-15T00:00:00Z'),
  };
}

function createdPeriod(priceMinor: bigint): FakePeriod {
  return {
    id: periodId,
    organizationId,
    siteId,
    customerId: newMemberId,
    membershipId,
    startsOn: '2026-01-15',
    endsOnExclusive: '2026-02-15',
    dueDate: '2026-01-15',
    priceMinor,
    status: priceMinor === 0n ? 'exempt' : 'expected',
    exemptReason: priceMinor === 0n ? 'Free plan' : null,
    createdAt: new Date('2026-01-15T10:00:00Z'),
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
    customerRows: [],
    ...overrides,
  };
}

function setup(fixture: FinancialFixture, rollout = RbacRolloutState.disabled()) {
  const harness = financialHarness(fixture);
  const service = new RegisterAndCollectService(harness.database, rollout);
  return {
    register: (...args: [unknown] | [unknown, unknown]) =>
      service.registerAndCollect(user, organizationId, args.length > 1 ? args[1] : key, args[0]),
    fixture: harness.fixture,
    writes: harness.writes,
    selects: harness.selects,
    statements: harness.statements,
  };
}

function newMemberRow() {
  return {
    id: newMemberId, organizationId, siteId, fullName: 'Nouvelle Personne', firstName: 'Nouvelle', lastName: 'Personne',
    phone: '+212600000009', email: null, status: 'active' as const, memberNumber: '1', memberCode: 100,
    createdAt: new Date('2026-01-15T10:00:00.000Z'), updatedAt: new Date('2026-01-15T10:00:00.000Z'),
  };
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    siteId, firstName: 'Nouvelle', lastName: 'Personne', planId,
    startDate: '2026-01-15', phone: '+212600000009', ...overrides,
  };
}

function hash(payload: unknown) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

describe('register-and-collect validation', () => {
  it.each([
    ['missing idempotency key', (b: unknown) => b, undefined, 'VALIDATION_ERROR'],
    ['unknown body field', (b: unknown) => ({ ...(b as Record<string, unknown>), status: 'active' }), key, 'VALIDATION_ERROR'],
    ['missing plan', (b: unknown) => ({ ...(b as Record<string, unknown>), planId: undefined }), key, 'VALIDATION_ERROR'],
    ['five digit pin', (b: unknown) => ({ ...(b as Record<string, unknown>), pin: '12345' }), key, 'VALIDATION_ERROR'],
    ['invalid phone', (b: unknown) => ({ ...(b as Record<string, unknown>), phone: '123' }), key, 'INVALID_MEMBER_PHONE'],
  ])('rejects %s before touching the database', async (_label, mutate, idempotencyKey, code) => {
    const { register, writes, selects } = setup(baseFixture({
      insertedMembership: createdMembership(25000n),
      insertedPeriod: createdPeriod(25000n),
      insertedCustomerId: newMemberId,
    }));

    await expect(register(mutate(body()), idempotencyKey))
      .rejects.toMatchObject({ response: { code } });
    expect(writes).toEqual([]);
    expect(selects).toEqual([]);
  });
});

describe('register-and-collect authorization', () => {
  it('denies a custom role with stored but unactivated grants', async () => {
    const { register, writes } = setup(baseFixture({
      membership: { id: 'm1', authUserId: user.id, organizationId, role: null, customRoleId: 'role-1' },
      grantedPermissionKeys: ['members.read', 'members.create', 'memberships.read', 'memberships.create',
        'periods.read', 'periods.generate', 'payments.collect', 'plans.read'],
      siteIds: [siteId],
    }), RbacRolloutState.disabled());

    await expect(register(body())).rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
    expect(writes).toEqual([]);
  });

  it('denies a custom role missing one of the required grants', async () => {
    const { register, writes } = setup(baseFixture({
      membership: { id: 'm1', authUserId: user.id, organizationId, role: null, customRoleId: 'role-1' },
      grantedPermissionKeys: ['members.read', 'members.create', 'memberships.read', 'memberships.create',
        'periods.read', 'periods.generate', 'plans.read'],
      siteIds: [siteId],
    }), new RbacRolloutState(['members.read', 'members.create', 'memberships.read', 'memberships.create',
      'periods.read', 'periods.generate', 'payments.collect', 'plans.read']));

    await expect(register(body())).rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
    expect(writes).toEqual([]);
  });

  it('denies a manager on an unassigned site', async () => {
    const { register, writes } = setup(baseFixture({
      membership: { id: 'manager', authUserId: user.id, organizationId, role: 'manager', customRoleId: null },
      siteIds: [siteId],
    }));

    await expect(register(body({ siteId: otherSiteId }))).rejects.toMatchObject({
      response: { code: 'FORBIDDEN' },
    });
    expect(writes).toEqual([]);
  });
});

describe('register-and-collect PIN gate', () => {
  it('requires a configured PIN for a paid plan while the toggle is on', async () => {
    const { register, writes } = setup(baseFixture({ cashPinRequired: true }));

    await expect(register(body({ pin: '1234' }))).rejects.toMatchObject({
      response: { code: 'CASH_CODE_REQUIRED' },
    });
    expect(writes).toEqual([]);
  });

  it('persists a failed PIN attempt while zero business rows are written', async () => {
    const { register, writes, statements } = setup(baseFixture({
      cashPinRequired: true,
      staffCashPin: { verifier: await newVerifier('1234'), failures: 0, blockedUntil: null },
    }));

    await expect(register(body({ pin: '9999' }))).rejects.toMatchObject({
      response: { code: 'CASH_CODE_INVALID' },
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.sql).toContain('UPDATE private.staff_cash_pins');
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app'))).toBe(false);
    const pinReads = statements.filter((statement) => statement.includes('staff_cash_pin_verifiers'));
    expect(pinReads).toHaveLength(1);
    expect(pinReads[0]).toContain('FOR UPDATE OF v, p');
  });

  it('collects with a valid PIN and writes member, membership, period, payment and settlement', async () => {
    const { register, writes, selects } = setup(baseFixture({
      cashPinRequired: true,
      staffCashPin: { verifier: await newVerifier('1234'), failures: 0, blockedUntil: null },
      insertedMembership: createdMembership(25000n),
      insertedPeriod: createdPeriod(25000n),
      insertedCustomerId: newMemberId,
    }));

    const result = await register(body({ pin: '1234' })) as Record<string, unknown>;
    expect(result.member).toMatchObject({
      id: newMemberId, firstName: 'Nouvelle', phone: '+212600000009', memberNumber: 'GT-000001', memberCode: '100',
    });
    expect(result.membership).toMatchObject({ id: membershipId, memberId: newMemberId, planId });
    expect(result.periodId).toBe(periodId);
    expect(result.receipt).toEqual({
      membershipId,
      paymentId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      exempt: false,
      member: {
        id: newMemberId, fullName: 'Nouvelle Personne', firstName: 'Nouvelle', lastName: 'Personne',
        phone: '+212600000009', memberNumber: 'GT-000001', memberCode: '100',
      },
      site: { id: siteId, name: 'Atlas One' },
      plan: { id: planId, name: 'Mensuel', durationMonths: 1 },
      startDate: '2026-01-15',
      endDate: '2026-02-14',
      nextPaymentDate: '2026-02-14',
      amountMinor: '25000',
      currency: 'MAD',
      recordedAt: '2026-01-15T10:00:00.000Z',
    });
    expect(selects.filter((table) => table === 'membership_plans')).toEqual([]);
    expect(selects.filter((table) => table === 'sites')).toHaveLength(1);
    const sqlWrites = writes.map((write) => write.sql ?? '');
    expect(sqlWrites.some((text) => text.includes('INSERT INTO app.customers'))).toBe(true);
    expect(sqlWrites.some((text) => text.includes('INSERT INTO app.memberships'))).toBe(true);
    expect(sqlWrites.some((text) => text.includes('INSERT INTO app.membership_periods'))).toBe(true);
    expect(sqlWrites.some((text) => text.includes('INSERT INTO app.payments'))).toBe(true);
    expect(sqlWrites.some((text) => text.includes('INSERT INTO app.period_settlements'))).toBe(true);
  });

  it('replays the stored receipt without a second write', async () => {
    const payload = {
      siteId, fullName: 'Nouvelle Personne', firstName: 'Nouvelle', lastName: 'Personne', phone: '+212600000009',
      email: null, planId, startDate: '2026-01-15',
    };
    const { register, writes, selects } = setup(baseFixture({
      customerRows: [newMemberRow()],
      insertedMembership: createdMembership(25000n),
      periods: [{
        period: createdPeriod(25000n), state: 'unpaid', paymentId: null,
        timezone: 'Africa/Casablanca', localDate: '2026-01-15',
      }],
      payments: [{
        payment: {
          id: paymentId, organizationId, membershipPeriodId: periodId, amountMinor: 25000n,
          currency: 'MAD', method: 'cash', receivedAt: new Date('2026-01-15T10:00:00.000Z'),
          recordedAt: new Date('2026-01-15T10:00:00.000Z'), recordedByAuthUserId: user.id,
          collectedSiteId: siteId, backdateReason: null,
        },
        siteId, memberId: newMemberId, membershipId, state: 'paid', reversal: null,
      }],
      previousCommand: { resourceId: membershipId, requestHash: hash(payload) },
    }));

    const first = await register(body()) as Record<string, unknown>;
    const second = await register(body()) as Record<string, unknown>;
    expect(first).toEqual(second);
    expect(first.receipt).toMatchObject({ paymentId, exempt: false, amountMinor: '25000' });
    expect(selects.filter(table => ['customers', 'memberships', 'membership_periods'].includes(table)))
      .toEqual(['memberships', 'memberships']);
    expect(writes).toEqual([]);
  });

  it('replays an omitted start date across a site-local midnight', async () => {
    const intent = {
      siteId, fullName: 'Nouvelle Personne', firstName: 'Nouvelle', lastName: 'Personne', phone: '+212600000009',
      email: null, planId, startDate: null,
    };
    const { register, writes } = setup(baseFixture({
      customerRows: [newMemberRow()],
      insertedMembership: createdMembership(25000n),
      periods: [{
        period: createdPeriod(25000n), state: 'unpaid', paymentId: null,
        timezone: 'Africa/Casablanca', localDate: '2026-01-16',
      }],
      previousCommands: [{ key, operation: 'member.register', resourceId: membershipId, requestHash: hash(intent) }],
    }));

    const { startDate: _omitted, ...withoutStartDate } = body();
    const first = await register(withoutStartDate) as Record<string, unknown>;
    const second = await register(withoutStartDate) as Record<string, unknown>;
    expect(first).toEqual(second);
    expect(first.membership).toMatchObject({ id: membershipId, startDate: '2026-01-15' });
    expect(writes).toEqual([]);
  });
});

describe('register-and-collect possible duplicates', () => {
  const duplicate = {
    id: otherSiteId, memberCode: '124', fullName: 'Karim Tazi', firstName: 'Karim', lastName: 'Tazi', siteId, siteName: 'Atlas One',
    samePhone: true, sameName: false, archived: false, membershipEndDate: '2026-12-31', shown: true,
  };
  const paidFixture = async () => baseFixture({
    cashPinRequired: true,
    staffCashPin: { verifier: await newVerifier('1234'), failures: 0, blockedUntil: null },
    insertedMembership: createdMembership(25000n),
    insertedPeriod: createdPeriod(25000n),
    insertedCustomerId: newMemberId,
    duplicates: [duplicate],
  });

  it('answers with the matches before it reads the PIN and writes nothing', async () => {
    const { register, writes, statements } = setup(await paidFixture());
    const { shown: _shown, ...expected } = duplicate;
    expect(await register(body({ pin: '9999', confirmedDuplicateIds: [] }))).toEqual({ possibleDuplicates: [expected] });
    expect(writes).toEqual([]);
    expect(statements.some((statement) => statement.includes('staff_cash_pin'))).toBe(false);
  });

  it('checks the PIN again once the matches are confirmed and records the line', async () => {
    const { register, writes } = setup(await paidFixture());
    const confirmed = { confirmedDuplicateIds: [duplicate.id] };
    await expect(register(body({ pin: '9999', ...confirmed }))).rejects.toMatchObject({ response: { code: 'CASH_CODE_INVALID' } });
    expect(await register(body({ pin: '1234', ...confirmed }))).toMatchObject({ member: { id: newMemberId } });
    expect(writes.filter(({ sql }) => sql?.includes('INSERT INTO private.audit_events'))).toHaveLength(1);
  });

  it.each([['text'], [[duplicate.id, duplicate.id]], [[1]], [null], [Array.from({ length: 6 }, () => duplicate.id)]])(
    'rejects the confirmed ids %j', async (confirmedDuplicateIds) => {
      const { register, selects } = setup(await paidFixture());
      await expect(register(body({ confirmedDuplicateIds }))).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
      expect(selects).toEqual([]);
    });
});

describe('register-and-collect free plans', () => {
  it('exempts a free plan with no payment row and skips the PIN gate', async () => {
    const { register, writes, selects } = setup(baseFixture({
      cashPinRequired: true,
      insertedMembership: createdMembership(0n),
      insertedPeriod: createdPeriod(0n),
      insertedCustomerId: newMemberId,
    }));

    const result = await register(body({ planId: freePlanId, pin: '9999' })) as Record<string, unknown>;
    expect(result.receipt).toMatchObject({ paymentId: null, exempt: true, amountMinor: '0' });
    expect(selects.filter((table) => table === 'membership_plans')).toEqual([]);
    expect(selects.filter((table) => table === 'sites')).toHaveLength(1);
    const sqlWrites = writes.map((write) => write.sql ?? '');
    expect(sqlWrites.some((text) => text.includes('INSERT INTO app.payments'))).toBe(false);
    expect(sqlWrites.some((text) => text.includes('INSERT INTO app.membership_periods'))).toBe(true);
    expect(sqlWrites.some((text) => text.includes('staff_cash_pins'))).toBe(false);
  });
});

describe('register-and-collect fullName support', () => {
  it('registers a member with a single fullName (including Arabic) without splitting', async () => {
    const { register } = setup(baseFixture({
      insertedMembership: createdMembership(25000n),
      insertedPeriod: createdPeriod(25000n),
      insertedCustomerId: newMemberId,
    }));
    const result = await register({
      siteId,
      fullName: 'فاطمة الزهراء العلوي',
      planId,
      startDate: '2026-01-15',
      phone: '+212600000009',
    }) as { member: { fullName: string; firstName: string; lastName: string }; receipt: { member: { fullName: string; firstName: string; lastName: string } } };
    expect(result.member.fullName).toBe('فاطمة الزهراء العلوي');
    expect(result.member.firstName).toBe('فاطمة الزهراء العلوي');
    expect(result.member.lastName).toBe('');
    expect(result.receipt.member.fullName).toBe('فاطمة الزهراء العلوي');
  });
});
