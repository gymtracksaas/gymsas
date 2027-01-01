import { ConfigService } from '@nestjs/config';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { newVerifier } from './cash-code.js';
import { CashCommandService } from './cash-command.service.js';
import { periodQuote } from './quote.js';
import {
  financialHarness,
  type FinancialFixture,
} from './financial-test-support.js';

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const siteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const periodId = '33333333-3333-4333-8333-333333333333';
const paymentId = '44444444-4444-4444-8444-444444444444';
const user = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', email: 'owner@example.test' };
const input = { pin: '4839', password: 'test-password' };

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
    ...overrides,
  };
}

function setup(overrides: Partial<FinancialFixture> = {}, rollout = RbacRolloutState.disabled()) {
  const harness = financialHarness(baseFixture(overrides));
  const config = new ConfigService({
    SUPABASE_URL: 'https://auth.example.test',
    SUPABASE_PUBLISHABLE_KEY: 'test-key',
  });
  const provider = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', provider);
  const service = new CashCommandService(harness.database, config, rollout);
  return {
    configure: () => service.configure(user, organizationId, input),
    setPolicy: (body: unknown, org = organizationId) => service.setPolicy(user, org, body),
    collect: (body: unknown, key = 'cash-command-collect-key-1', org = organizationId) =>
      service.collect(user, org, key, body),
    correct: (id: string, body: unknown, key = 'cash-command-reverse-key-1', org = organizationId) =>
      service.correct(user, org, key, id, body),
    fixture: harness.fixture,
    writes: harness.writes,
    statements: harness.statements,
    provider,
  };
}

function collectFixture(overrides: Partial<FinancialFixture> = {}): Partial<FinancialFixture> {
  return {
    siteIds: [siteId],
    periods: [{
      period: {
        id: periodId,
        organizationId,
        siteId,
        customerId: '11111111-1111-4111-8111-111111111111',
        membershipId: '22222222-2222-4222-8222-222222222222',
        startsOn: '2020-01-01',
        endsOnExclusive: '2020-02-01',
        dueDate: '2020-01-01',
        priceMinor: 30000n,
        status: 'expected',
        exemptReason: null,
        createdAt: new Date('2020-01-01T00:00:00Z'),
      },
      state: 'unpaid',
      paymentId: null,
      timezone: 'Africa/Casablanca',
      localDate: '2026-01-15',
    }],
    payments: [{
      payment: {
        id: paymentId,
        organizationId,
        membershipPeriodId: periodId,
        amountMinor: 30000n,
        currency: 'MAD',
        method: 'cash',
        receivedAt: new Date('2026-01-15T10:00:00Z'),
        recordedAt: new Date('2026-01-15T10:00:00Z'),
        recordedByAuthUserId: user.id,
        collectedSiteId: siteId,
        backdateReason: null,
      },
      siteId,
      memberId: '11111111-1111-4111-8111-111111111111',
      membershipId: '22222222-2222-4222-8222-222222222222',
      state: 'unpaid',
      reversal: null,
    }],
    ...overrides,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('cash code reauthentication', () => {
  it('writes a verifier after the provider confirms the same user', async () => {
    const { configure, provider, writes } = setup();
    provider.mockResolvedValue(Response.json({ user: { id: user.id } }));

    await expect(configure()).resolves.toEqual({ configured: true });
    expect(writes).toHaveLength(2);
    expect(writes[0]?.sql).toContain('INSERT INTO private.staff_cash_pins');
    expect(writes[1]?.sql).toContain('INSERT INTO private.staff_cash_pin_verifiers');
  });

  it('denies a custom role without payments.collect without writing a verifier', async () => {
    const actions = ['payments.collect', 'periods.read', 'memberships.read', 'members.read'] as const;
    const { configure, provider, writes } = setup({
      membership: { id: 'm1', authUserId: user.id, organizationId, role: null, customRoleId: 'role-1' },
      grantedPermissionKeys: [],
      siteIds: [siteId],
    }, new RbacRolloutState([...actions]));
    provider.mockResolvedValue(Response.json({ user: { id: user.id } }));

    await expect(configure()).rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
    expect(provider).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it.each([
    ['null response', null],
    ['primitive response', 'unexpected'],
    ['array response', []],
    ['empty response', {}],
    ['missing user', { access_token: 'synthetic' }],
    ['null user', { user: null }],
    ['primitive user', { user: 'unexpected' }],
    ['array user', { user: [] }],
    ['missing ID', { user: {} }],
    ['non-string ID', { user: { id: 123 } }],
    ['different ID', { user: { id: 'another-user' } }],
  ])('rejects a %s without writing a verifier', async (_label, payload) => {
    const { configure, provider, writes } = setup();
    provider.mockResolvedValue(Response.json(payload));

    await expect(configure()).rejects.toMatchObject({ response: { code: 'REAUTH_REQUIRED' } });
    expect(writes).toEqual([]);
  });

  it('leaves the configured verifier in place after a malformed response', async () => {
    const { configure, provider, writes } = setup();
    provider
      .mockResolvedValueOnce(Response.json({ user: { id: user.id } }))
      .mockResolvedValueOnce(new Response('{'));

    await configure();
    const configuredWrites = [...writes];
    await expect(configure()).rejects.toMatchObject({ response: { code: 'SERVICE_UNAVAILABLE' } });
    expect(configuredWrites).toHaveLength(2);
    expect(writes).toEqual(configuredWrites);
  });

  it.each([
    [400, 'REAUTH_REQUIRED'],
    [401, 'REAUTH_REQUIRED'],
    [403, 'REAUTH_REQUIRED'],
    [429, 'SERVICE_UNAVAILABLE'],
    [500, 'SERVICE_UNAVAILABLE'],
  ])('maps a provider HTTP %i without writing a verifier', async (status, code) => {
    const { configure, provider, writes } = setup();
    provider.mockResolvedValue(new Response(null, { status }));

    await expect(configure()).rejects.toMatchObject({ response: { code } });
    expect(writes).toEqual([]);
  });

  it.each([
    ['invalid JSON', () => Promise.resolve(new Response('{'))],
    ['network rejection', () => Promise.reject(new TypeError('network failure'))],
    ['timeout', () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
    ['unreadable body', () => Promise.resolve(new Response(new ReadableStream({
      start(controller) { controller.error(new Error('body read failed')); },
    })))],
  ] as const)('maps %s to service unavailable without writing a verifier', async (_label, response) => {
    const { configure, provider, writes } = setup();
    provider.mockImplementation(response);

    await expect(configure()).rejects.toMatchObject({ response: { code: 'SERVICE_UNAVAILABLE' } });
    expect(writes).toEqual([]);
  });
});

describe('payment day', () => {
  it.each(['receivedAt', 'recordedAt', 'paidOn', 'date', 'backdateReason'])('refuses a payment request with %s and saves nothing', async (field) => {
    const { collect, writes } = setup(collectFixture());

    await expect(collect({ periodId, amountMinor: '30000', [field]: '2026-01-01' }))
      .rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
    expect(writes).toEqual([]);
  });
});

describe('cash PIN policy toggle', () => {
  it('stores the toggle for an Owner and reports the stored state', async () => {
    const { setPolicy, writes } = setup();

    await expect(setPolicy({ cashPinRequired: true })).resolves.toEqual({ cashPinRequired: true });
    expect(writes).toHaveLength(2);
    expect(writes[0]?.sql).toContain('INSERT INTO app.organization_cash_settings');
    expect(writes[1]?.sql).toContain('INSERT INTO private.audit_events');
  });

  it('writes no history line when the toggle keeps its value', async () => {
    const { setPolicy, writes } = setup({ cashPinRequired: true });

    await expect(setPolicy({ cashPinRequired: true })).resolves.toEqual({ cashPinRequired: true });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.sql).toContain('INSERT INTO app.organization_cash_settings');
  });

  it('denies a Manager with no write', async () => {
    const { setPolicy, writes } = setup({
      membership: { id: 'manager', authUserId: user.id, organizationId, role: 'manager', customRoleId: null },
    });

    await expect(setPolicy({ cashPinRequired: true })).rejects.toMatchObject({
      response: { code: 'FORBIDDEN', statusCode: 403 },
    });
    expect(writes).toEqual([]);
  });

  it('denies a custom role that holds payments.collect', async () => {
    const actions = ['payments.collect'] as const;
    const { setPolicy, writes } = setup({
      membership: { id: 'm1', authUserId: user.id, organizationId, role: null, customRoleId: 'role-1' },
      grantedPermissionKeys: [...actions],
      siteIds: [siteId],
    }, new RbacRolloutState([...actions]));

    await expect(setPolicy({ cashPinRequired: true })).rejects.toMatchObject({
      response: { code: 'FORBIDDEN' },
    });
    expect(writes).toEqual([]);
  });

  it('rejects a non-boolean toggle', async () => {
    const { setPolicy, writes } = setup();

    await expect(setPolicy({ cashPinRequired: 'yes' })).rejects.toMatchObject({
      response: { code: 'VALIDATION_ERROR' },
    });
    expect(writes).toEqual([]);
  });
});

describe('cash collection of the confirmed detail', () => {
  const period = { memberId: '11111111-1111-4111-8111-111111111111', siteId, startsOn: '2020-01-01', endsOnExclusive: '2020-02-01', priceMinor: '30000' };
  const { version } = periodQuote(period, null);

  it('collects when the version still matches the saved period', async () => {
    const { collect, writes } = setup(collectFixture());
    await expect(collect({ periodId, amountMinor: '30000', quoteVersion: version })).resolves.toHaveProperty('amountMinor', '30000');
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app.payments'))).toBe(true);
  });

  it('returns the current detail and writes nothing when the version differs', async () => {
    const { collect, writes } = setup(collectFixture());
    await expect(collect({ periodId, amountMinor: '30000', quoteVersion: 'a'.repeat(64) })).resolves.toEqual({
      quoteChanged: { siteId, startDate: '2020-01-01', endDate: '2020-01-31', quote: periodQuote(period, null) },
    });
    expect(writes).toEqual([]);
  });

  it('refuses an amount changed by hand, with or without the version', async () => {
    const { collect, writes } = setup(collectFixture());
    for (const confirmed of [{ quoteVersion: version }, {}]) {
      await expect(collect({ periodId, amountMinor: '100', ...confirmed })).rejects.toMatchObject({ response: { code: 'BUSINESS_CONFLICT' } });
    }
    await expect(collect({ periodId, amountMinor: '30000', quoteVersion: 'short' })).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
    expect(writes).toEqual([]);
  });
});

describe('cash collection PIN gate', () => {
  it('collects without a PIN while the organization toggle is off', async () => {
    const { collect, writes } = setup(collectFixture());

    await expect(collect({ periodId, amountMinor: '30000' })).resolves.toMatchObject({ id: expect.stringMatching(/^[0-9a-f-]{36}$/i) });
    const businessWrites = writes.filter((write) => write.sql?.includes('app.payments'));
    expect(businessWrites).toHaveLength(1);
    expect(writes.some((write) => write.sql?.includes('staff_cash_pins'))).toBe(false);
  });

  it('collects with a valid 4-digit PIN for a custom role holding the four grants', async () => {
    const actions = ['payments.collect', 'periods.read', 'memberships.read', 'members.read'] as const;
    const { collect, writes } = setup(collectFixture({
      membership: { id: 'm1', authUserId: user.id, organizationId, role: null, customRoleId: 'role-1' },
      grantedPermissionKeys: [...actions],
      cashPinRequired: true,
      staffCashPin: { verifier: await newVerifier('1234'), failures: 0, blockedUntil: null },
    }), new RbacRolloutState([...actions]));

    await expect(collect({ periodId, amountMinor: '30000', pin: '1234' })).resolves.toMatchObject({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/i),
    });
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app.payments'))).toBe(true);
    expect(writes.some((write) => write.sql?.includes('INSERT INTO app.period_settlements'))).toBe(true);
  });

  it('counts a wrong PIN failure with zero business writes', async () => {
    const { collect, writes } = setup(collectFixture({
      cashPinRequired: true,
      staffCashPin: { verifier: await newVerifier('1234'), failures: 0, blockedUntil: null },
    }));

    await expect(collect({ periodId, amountMinor: '30000', pin: '9999' })).rejects.toMatchObject({
      response: { code: 'CASH_CODE_INVALID' },
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.sql).toContain('UPDATE private.staff_cash_pins');
  });

  it('locks the code after repeated failures without any business write', async () => {
    const { collect, writes } = setup(collectFixture({
      cashPinRequired: true,
      staffCashPin: { verifier: await newVerifier('1234'), failures: 4, blockedUntil: null },
    }));

    await expect(collect({ periodId, amountMinor: '30000', pin: '9999' })).rejects.toMatchObject({
      response: { code: 'CASH_CODE_LOCKED' },
    });
    expect(writes).toHaveLength(1);
    expect(writes[0]?.sql).toContain('UPDATE private.staff_cash_pins');
  });

  it('requires the code before any business write when none is configured', async () => {
    const { collect, writes } = setup(collectFixture({ cashPinRequired: true }));

    await expect(collect({ periodId, amountMinor: '30000', pin: '1234' })).rejects.toMatchObject({
      response: { code: 'CASH_CODE_REQUIRED' },
    });
    await expect(collect({ periodId, amountMinor: '30000' })).rejects.toMatchObject({
      response: { code: 'CASH_CODE_REQUIRED' },
    });
    expect(writes).toEqual([]);
  });

  it('denies a custom role without payments.collect before any write', async () => {
    const actions = ['periods.read', 'memberships.read', 'members.read'] as const;
    const { collect, writes } = setup(collectFixture({
      membership: { id: 'm1', authUserId: user.id, organizationId, role: null, customRoleId: 'role-1' },
      grantedPermissionKeys: [...actions],
    }), new RbacRolloutState([...actions]));

    await expect(collect({ periodId, amountMinor: '30000' })).rejects.toMatchObject({
      response: { code: 'FORBIDDEN' },
    });
    expect(writes).toEqual([]);
  });

  it('denies a custom role with a stored but unactivated payments.collect', async () => {
    const { collect, writes } = setup(collectFixture({
      membership: { id: 'm1', authUserId: user.id, organizationId, role: null, customRoleId: 'role-1' },
      grantedPermissionKeys: ['payments.collect', 'periods.read', 'memberships.read', 'members.read'],
    }), RbacRolloutState.disabled());

    await expect(collect({ periodId, amountMinor: '30000' })).rejects.toMatchObject({
      response: { code: 'FORBIDDEN' },
    });
    expect(writes).toEqual([]);
  });
});

describe('cash reversal boundary', () => {
  it('records the command, the history line and its reason in one statement', async () => {
    const { correct, statements, writes } = setup(collectFixture());

    await correct(paymentId, { reason: 'Correction' });

    const audited = statements.filter((statement) => statement.includes('private.audit_events'));
    expect(audited).toHaveLength(1);
    expect(audited[0]).toContain('idempotency_requests');
    expect(audited[0]).toContain('INSERT INTO private.audit_event_personal_values');
    expect(writes.filter((write) => write.table === 'audit_events')).toEqual([]);
  });

  it('keeps a payments.collect holder out of reversals', async () => {
    const actions = ['payments.collect', 'periods.read', 'memberships.read', 'members.read'] as const;
    const { correct, writes } = setup(collectFixture({
      membership: { id: 'm1', authUserId: user.id, organizationId, role: null, customRoleId: 'role-1' },
      grantedPermissionKeys: [...actions],
    }), new RbacRolloutState([...actions]));

    await expect(correct(paymentId, { pin: '1234', reason: 'Correction' })).rejects.toMatchObject({
      response: { code: 'FORBIDDEN' },
    });
    expect(writes).toEqual([]);
  });
});
