import { HttpException } from '@nestjs/common';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { CustomerScope } from '../customer-domain/scope/customer-scope.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import {
  getActiveTelemetryRuntime,
  setActiveTelemetryRuntime,
  type DatabaseOperationName,
} from '../telemetry/telemetry.runtime.js';
import {
  CredentialGateReadException,
  CredentialGateService,
} from '../auth/credential-gate.service.js';
import type { PermissionKey } from '../authorization/permission-catalog.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { FinancialReadService } from './financial-read.service.js';
import { allowAllCredentialGateFor } from '../../test/support/credential-gate-test-double.js';
import {
  financialHarness,
  type FakePaymentRow,
  type FakePeriod,
  type FakePeriodRow,
  type FinancialFixture,
} from './financial-test-support.js';

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherOrganizationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const authUserId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const siteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const otherSiteId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const memberId = '11111111-1111-4111-8111-111111111111';
const membershipId = '22222222-2222-4222-8222-222222222222';
const periodId = '33333333-3333-4333-8333-333333333333';
const otherPeriodId = '44444444-4444-4444-8444-444444444444';
const paymentId = '55555555-5555-4555-8555-555555555555';

const user: AuthenticatedUser = { id: authUserId };
const query = { limit: 25, offset: 0 };

function period(overrides: Partial<FakePeriod> = {}): FakePeriod {
  return {
    id: periodId,
    organizationId,
    siteId,
    customerId: memberId,
    membershipId,
    startsOn: '2026-01-01',
    endsOnExclusive: '2026-02-01',
    dueDate: '2026-01-01',
    priceMinor: 35000n,
    status: 'expected',
    exemptReason: null,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function periodRow(overrides: Partial<FakePeriod> = {}): FakePeriodRow {
  return {
    period: period(overrides),
    state: 'unpaid',
    paymentId: null,
    timezone: 'Africa/Casablanca',
    localDate: '2026-01-15',
  };
}

function paymentRow(overrides: Partial<FakePaymentRow> = {}): FakePaymentRow {
  return {
    payment: {
      id: paymentId,
      organizationId,
      membershipPeriodId: periodId,
      amountMinor: 35000n,
      currency: 'MAD',
      method: 'cash',
      receivedAt: new Date('2026-01-05T09:00:00.000Z'),
      recordedAt: new Date('2026-01-05T09:00:05.000Z'),
      recordedByAuthUserId: authUserId,
      collectedSiteId: siteId,
      backdateReason: null,
    },
    siteId,
    memberId,
    membershipId,
    state: 'paid',
    reversal: null,
    ...overrides,
  };
}

/** A legacy staff membership: no catalogue key is ever stored on it. */
function legacyFixture(
  role: 'owner' | 'manager',
  assignedSites: string[] = [siteId],
): FinancialFixture {
  return {
    membership: {
      id: 'membership-1',
      authUserId,
      organizationId,
      role,
      customRoleId: null,
    },
    organizationId,
    organizationStatus: 'active',
    grantedPermissionKeys: [],
    siteIds: role === 'owner' ? [] : assignedSites,
    periods: [],
    payments: [],
    agreement: null,
    memberStatus: null,
    previousCommand: null,
    insertedPeriod: null,
    failInsertTable: null,
  };
}

/** A custom-role staff membership: only the stored catalogue keys count. */
function customFixture(
  grantedPermissionKeys: PermissionKey[],
  assignedSites: string[] = [siteId],
): FinancialFixture {
  return {
    membership: {
      id: 'membership-1',
      authUserId,
      organizationId,
      role: null,
      customRoleId: 'role-1',
    },
    organizationId,
    organizationStatus: 'active',
    grantedPermissionKeys: [...grantedPermissionKeys],
    siteIds: assignedSites,
    periods: [],
    payments: [],
    agreement: null,
    memberStatus: null,
    previousCommand: null,
    insertedPeriod: null,
    failInsertTable: null,
  };
}

function denyingGateService(fixture: FinancialFixture) {
  const harness = financialHarness(fixture);
  const gate = {
    withAllowedIdentityRead: async (): Promise<never> => {
      throw new CredentialGateReadException({
        statusCode: 403,
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: 'A password change is required',
      }, 403);
    },
  } as unknown as CredentialGateService;
  return new FinancialReadService(harness.database, RbacRolloutState.disabled(), gate);
}

function readService(
  fixture: FinancialFixture,
  rollout: RbacRolloutState = RbacRolloutState.disabled(),
) {
  const harness = financialHarness(fixture);
  return {
    harness,
    service: new FinancialReadService(
      harness.database,
      rollout,
      allowAllCredentialGateFor(harness.database) as unknown as CredentialGateService,
    ),
  };
}

describe('financial read authorization (GYM-93)', () => {
  it('lets a legacy Owner reach every financial read with no catalogue grant and the rollout disabled', async () => {
    const fixture = legacyFixture('owner');
    fixture.periods = [periodRow()];
    fixture.payments = [paymentRow()];
    const { service } = readService(fixture);

    const periods = await service.periods(user, organizationId, query);
    expect(periods.items).toHaveLength(1);
    expect(periods.items[0]).toMatchObject({
      id: periodId,
      memberId,
      membershipId,
      // Money stays an exact minor-unit string.
      priceMinor: '35000',
      state: 'unpaid',
      timezone: 'Africa/Casablanca',
    });
    expect(periods.hasMore).toBe(false);

    const period = await service.period(user, organizationId, periodId);
    expect(period).toMatchObject({ id: periodId, priceMinor: '35000' });

    const payments = await service.payments(user, organizationId, query);
    expect(payments.items).toHaveLength(1);
    expect(payments.items[0]).toMatchObject({
      id: paymentId,
      amountMinor: '35000',
      currency: 'MAD',
      periodState: 'paid',
      siteId,
      receiptDetails: null,
      reversal: null,
    });

    const payment = await service.payment(user, organizationId, paymentId);
    expect(payment).toMatchObject({ id: paymentId, amountMinor: '35000' });
  });

  it('publishes the member code as a string on receipts, and null when the member is not visible', async () => {
    const fixture = legacyFixture('owner');
    const { service } = readService(fixture);
    for (const [memberCode, published] of [[124, '124'], [null, null]] as const) {
      fixture.payments = [paymentRow({ memberCode })];
      const list = await service.payments(user, organizationId, query);
      expect(list.items[0]?.memberCode).toBe(published);
      const ledger = await service.payments(user, organizationId, { ...query, view: 'ledger' });
      expect(ledger.items[0]?.memberCode).toBe(published);
      expect((await service.payment(user, organizationId, paymentId)).memberCode).toBe(published);
    }
  });

  it('fills a receipt whose period left the sites of the person, with one read per page', async () => {
    const fixture = legacyFixture('manager');
    const visible = paymentRow({ memberCode: 124 });
    const secondId = '66666666-6666-4666-8666-666666666666';
    const hidden = { memberId: null, membershipId: null, memberCode: null, state: null };
    fixture.payments = [
      visible,
      paymentRow({ ...hidden, payment: { ...visible.payment, id: otherPeriodId } }),
      paymentRow({ ...hidden, payment: { ...visible.payment, id: secondId } }),
    ];
    const details = {
      siteName: 'Casa', timezone: 'Africa/Casablanca', fullName: 'Anas Berrada', firstName: 'Anas', lastName: 'Berrada',
      periodStart: '2026-01-01', periodEnd: '2026-01-31',
    };
    fixture.receiptDetails = [{ paymentId: otherPeriodId, memberCode: 125, ...details }];
    const { harness, service } = readService(fixture);

    const { items } = await service.payments(user, organizationId, query);
    expect(items[0]).toMatchObject({ memberId, memberCode: '124', periodState: 'paid', receiptDetails: null });
    expect(items[1]).toMatchObject({
      siteId, memberId: null, membershipId: null, periodState: null, memberCode: '125',
      receiptDetails: { ...details, memberCode: '125' },
    });
    expect(items[2]).toMatchObject({ memberId: null, memberCode: null, receiptDetails: null });
    const reads = () => harness.statements.filter((statement) => statement.includes('payment_receipt_details('));
    expect(reads()).toHaveLength(1);

    fixture.payments = [visible];
    await service.payments(user, organizationId, query);
    expect(reads()).toHaveLength(1);
  });

  it('keeps the legacy Manager behaviour: only the assigned sites, and an empty list rather than a denial', async () => {
    const fixture = legacyFixture('manager', [siteId]);
    fixture.periods = [
      periodRow(),
      periodRow({ id: otherPeriodId, siteId: otherSiteId }),
    ];
    const { service } = readService(fixture);

    const periods = await service.periods(user, organizationId, query);
    expect(periods.items.map((item) => item.id)).toEqual([periodId]);

    // A Manager assigned to no site keeps receiving an empty list: the
    // financial reads filter through the query predicate, so no site is
    // declared on the operation and the request is never denied.
    const unassigned = legacyFixture('manager', []);
    unassigned.periods = [periodRow()];
    const unassignedService = readService(unassigned).service;
    const unassignedPeriods = await unassignedService.periods(
      user,
      organizationId,
      query,
    );
    expect(unassignedPeriods.items).toEqual([]);
  });

  it('denies an explicit unassigned siteId on the receipt list and keeps an assigned one', async () => {
    const { service } = readService(legacyFixture('manager', [siteId]));
    await expect(
      service.payments(user, organizationId, {
        ...query,
        siteId: otherSiteId,
      }),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.payments(user, organizationId, { ...query, siteId }),
    ).resolves.toMatchObject({ items: [] });
    await expect(
      readService(legacyFixture('owner')).service.payments(user, organizationId, {
        ...query,
        siteId: otherSiteId,
      }),
    ).resolves.toMatchObject({ items: [] });
  });

  it('denies a custom role on every financial read while the exact action is not activated in the rollout', async () => {
    const fixture = customFixture([
      'periods.read',
      'periods.generate',
      'payments.read',
      'memberships.read',
      'members.read',
    ]);
    fixture.periods = [periodRow()];
    fixture.payments = [paymentRow()];
    const { service } = readService(fixture, RbacRolloutState.disabled());

    await expect(
      service.periods(user, organizationId, query),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.period(user, organizationId, periodId),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.payments(user, organizationId, query),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.payment(user, organizationId, paymentId),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('denies a custom role whose stored grant is a different action', async () => {
    const fixture = customFixture(['periods.read']);
    fixture.periods = [periodRow()];
    fixture.payments = [paymentRow()];
    const { service } = readService(
      fixture,
      new RbacRolloutState(['periods.read', 'payments.read']),
    );

    // The period read needs periods.read, which the role stores.
    await expect(
      service.periods(user, organizationId, query),
    ).resolves.toMatchObject({ items: [{ id: periodId }] });

    // The payment read needs payments.read, which the role does not store.
    await expect(
      service.payments(user, organizationId, query),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.payment(user, organizationId, paymentId),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('never authorizes a financial route with a grant that belongs to another resource', async () => {
    const fixture = customFixture(['members.read', 'memberships.read']);
    fixture.periods = [periodRow()];
    fixture.payments = [paymentRow()];
    const { service } = readService(
      fixture,
      new RbacRolloutState([
        'members.read',
        'memberships.read',
        'periods.read',
        'periods.generate',
        'payments.read',
      ]),
    );

    await expect(
      service.periods(user, organizationId, query),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.period(user, organizationId, periodId),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.payments(user, organizationId, query),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.payment(user, organizationId, paymentId),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('requires only periods.read for the two period reads', async () => {
    const fixture = customFixture(['periods.read']);
    fixture.periods = [periodRow()];
    const { service } = readService(
      fixture,
      new RbacRolloutState(['periods.read']),
    );

    await expect(
      service.periods(user, organizationId, query),
    ).resolves.toMatchObject({ items: [{ id: periodId }] });
    await expect(
      service.period(user, organizationId, periodId),
    ).resolves.toMatchObject({ id: periodId });
  });

  it('requires payments.read and periods.read for the two payment reads', async () => {
    const rollout = new RbacRolloutState(['periods.read', 'payments.read']);

    // payments.read alone is not enough: the payment query reads the
    // membership periods it reports on, and their visibility is keyed on
    // periods.read.
    const onlyPayments = customFixture(['payments.read']);
    onlyPayments.payments = [paymentRow()];
    const denied = readService(onlyPayments, rollout).service;
    await expect(
      denied.payments(user, organizationId, query),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      denied.payment(user, organizationId, paymentId),
    ).rejects.toMatchObject({ status: 403 });

    // Both grants together reach the payment rows.
    const both = customFixture(['payments.read', 'periods.read']);
    both.payments = [paymentRow()];
    const allowed = readService(both, rollout).service;
    await expect(
      allowed.payments(user, organizationId, query),
    ).resolves.toMatchObject({ items: [{ id: paymentId }] });
    await expect(
      allowed.payment(user, organizationId, paymentId),
    ).resolves.toMatchObject({ id: paymentId });
  });

  it('serves the ledger view to an Owner only, even to roles holding both payment reads', async () => {
    const rollout = new RbacRolloutState(['periods.read', 'payments.read']);
    const ledger = { ...query, view: 'ledger' as const };
    const custom = customFixture(['payments.read', 'periods.read']);
    custom.payments = [paymentRow()];
    await expect(
      readService(custom, rollout).service.payments(user, organizationId, ledger),
    ).rejects.toMatchObject({ status: 403 });
    const manager = legacyFixture('manager', [siteId]);
    manager.payments = [paymentRow()];
    await expect(
      readService(manager).service.payments(user, organizationId, ledger),
    ).rejects.toMatchObject({ status: 403, authFailure: 'permission_denied' });
    await expect(
      readService(manager).service.payments(user, organizationId, query),
    ).resolves.toMatchObject({ items: [{ id: paymentId }] });
    const owner = legacyFixture('owner');
    owner.payments = [paymentRow()];
    await expect(
      readService(owner).service.payments(user, organizationId, ledger),
    ).resolves.toMatchObject({ items: [{ id: paymentId }] });
  });

  it('denies a forged organization header instead of treating it as entitlement', async () => {
    const fixture = legacyFixture('owner');
    fixture.periods = [periodRow()];
    const { service } = readService(fixture);

    await expect(
      service.periods(user, otherOrganizationId, query),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      service.payments(user, otherOrganizationId, query),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('evaluates the credential gate before parsing the receipt request', async () => {
    const service = denyingGateService(legacyFixture('owner'));
    const parse = vi.fn(() => ({ organizationId, id: paymentId }));

    const error: unknown = await service.paymentForRequest(user, parse).catch((caught: unknown) => caught);

    expect(parse).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(403);
    expect((error as HttpException).getResponse()).toMatchObject({
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
  });

  it('evaluates the credential gate before parsing the summary request', async () => {
    const service = denyingGateService(legacyFixture('owner'));
    const parse = vi.fn(() => organizationId);

    const error: unknown = await service.summaryForRequest(user, parse).catch((caught: unknown) => caught);

    expect(parse).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(403);
  });

  it('evaluates the credential gate before parsing the period list request', async () => {
    const service = denyingGateService(legacyFixture('owner'));
    const parse = vi.fn(() => ({ organizationId, query }));

    const error: unknown = await service.periodsForRequest(user, parse).catch((caught: unknown) => caught);

    expect(parse).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(403);
    expect((error as HttpException).getResponse()).toMatchObject({
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
  });

  it('evaluates the credential gate before parsing the period detail request', async () => {
    const service = denyingGateService(legacyFixture('owner'));
    const parse = vi.fn(() => ({ organizationId, id: periodId }));

    const error: unknown = await service.periodForRequest(user, parse).catch((caught: unknown) => caught);

    expect(parse).not.toHaveBeenCalled();
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(403);
    expect((error as HttpException).getResponse()).toMatchObject({
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
  });

  it('rejects a malformed organization header before any database access', async () => {
    const fixture = legacyFixture('owner');
    const { harness, service } = readService(fixture);

    await expect(
      service.periods(user, 'not-an-organization', query),
    ).rejects.toMatchObject({ status: 400 });
    expect(harness.selects).toEqual([]);
    expect(harness.writes).toEqual([]);
  });
});

describe('cash summary authorization (issue 62)', () => {
  const summaryRollout = new RbacRolloutState(['payments.summary.read', 'payments.collect']);

  it('serves a legacy Owner without any catalogue grant and never binds the summary to another action', async () => {
    const fixture = legacyFixture('owner');
    const { harness, service } = readService(fixture, summaryRollout);
    const summary = await service.summary(user, organizationId);
    expect(summary).toMatchObject({ currency: 'MAD' });
    expect(summary.today).toMatchObject({
      count: 0,
      netAmountMinor: '0',
      reversedCount: 0,
      reversedAmountMinor: '0',
    });
    expect(
      harness.statements.filter((statement) => /set_config/.test(statement)),
    ).toHaveLength(1);
  });

  it('denies a legacy Manager with 403 instead of zeroed totals', async () => {
    const { service } = readService(legacyFixture('manager'), summaryRollout);
    await expect(
      service.summary(user, organizationId),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('denies a custom role holding only payments.collect', async () => {
    const { service } = readService(customFixture(['payments.collect']), summaryRollout);
    await expect(
      service.summary(user, organizationId),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('denies a custom role whose summary grant is not activated in the rollout', async () => {
    const { service } = readService(customFixture(['payments.summary.read']));
    await expect(
      service.summary(user, organizationId),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('serves a custom role with the stored and activated summary grant', async () => {
    const fixture = customFixture(['payments.summary.read'], [siteId, otherSiteId]);
    const { service } = readService(fixture, summaryRollout);
    const summary = await service.summary(user, organizationId);
    expect(summary).toMatchObject({ currency: 'MAD', sites: [], assistants: [] });
  });

  it('never accepts a different financial action for the summary', async () => {
    const { service } = readService(
      customFixture(['payments.read', 'periods.read']),
      new RbacRolloutState(['payments.read', 'periods.read', 'payments.summary.read']),
    );
    await expect(
      service.summary(user, organizationId),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('denies a forged organization header', async () => {
    const { service } = readService(legacyFixture('owner'), summaryRollout);
    await expect(
      service.summary(user, otherOrganizationId),
    ).rejects.toMatchObject({ status: 403 });
  });
});

describe('dashboard cash projection read', () => {
  const summaryRollout = new RbacRolloutState(['payments.summary.read']);
  const collectorId = '66666666-6666-4666-8666-666666666666';
  const ownerScope: CustomerScope = {
    organizationId,
    role: 'owner',
    siteIds: [],
    organizationStatus: 'active',
    permissions: new Set(),
  };
  const viewerId = '77777777-7777-4777-8777-777777777777';
  const customSummaryScope: CustomerScope = {
    organizationId,
    authUserId: viewerId,
    role: 'custom',
    siteIds: [siteId],
    organizationStatus: 'active',
    permissions: new Set<PermissionKey>(['payments.summary.read']),
  };
  const zeroBucket = () => ({ count: 0, netAmountMinor: '0', reversedCount: 0, reversedAmountMinor: '0' });

  function projectionRow(overrides: Record<string, unknown> = {}) {
    return {
      allReady: true,
      siteId,
      siteName: 'Atlas One',
      authUserId: collectorId,
      displayName: 'Salma Collector',
      email: 'collector@atlas.test',
      role: 'manager',
      deactivated: false,
      collectorFound: true,
      todayCount: '2',
      todayNet: '3500',
      todayReversedCount: '1',
      todayReversedAmount: '500',
      weekCount: '2',
      weekNet: '3500',
      weekReversedCount: '1',
      weekReversedAmount: '500',
      monthCount: '2',
      monthNet: '3500',
      monthReversedCount: '1',
      monthReversedAmount: '500',
      ...overrides,
    };
  }

  function legacyGrain(overrides: Record<string, unknown> = {}) {
    const { allReady: _allReady, ...grain } = projectionRow(overrides);
    return grain;
  }

  function projectionHarness(options: {
    projection: unknown[];
    legacy?: unknown[];
    onStatement?: (kind: 'bind' | 'projection' | 'legacy' | 'other') => void;
  }) {
    const dialect = new PgDialect();
    const statements: Array<{ kind: 'bind' | 'projection' | 'legacy' | 'other'; sql: string; params: unknown[] }> = [];
    const tx = {
      execute: async (query: SQL) => {
        const parsed = dialect.sqlToQuery(query);
        const kind = /dashboard_cash_collectors/.test(parsed.sql)
          ? 'projection'
          : /set_config\('gymtrack\.staff_admin_organization_id'/.test(parsed.sql)
            ? 'bind'
            : /collector_groups/.test(parsed.sql)
              ? 'legacy'
              : 'other';
        statements.push({ kind, ...parsed });
        options.onStatement?.(kind);
        if (kind === 'projection') return options.projection;
        if (kind === 'legacy') {
          if (options.legacy === undefined) throw new Error('Unexpected legacy summary query');
          return options.legacy;
        }
        return [];
      },
    } as unknown as DatabaseTransaction;
    return { tx, statements };
  }

  async function observe<T>(work: () => Promise<T>) {
    const operations: DatabaseOperationName[] = [];
    const previous = getActiveTelemetryRuntime();
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      traceDatabaseOperation: async (operation, run) => {
        operations.push(operation);
        return run(() => undefined);
      },
    });
    try {
      return { result: await work(), operations };
    } finally {
      setActiveTelemetryRuntime(previous);
    }
  }

  it('binds the Owner, rearms the budget, then reads the ready projection once', async () => {
    const events: string[] = [];
    const { tx, statements } = projectionHarness({
      projection: [projectionRow()],
      onStatement: (kind) => events.push(kind),
    });
    const { service } = readService(legacyFixture('owner'), summaryRollout);
    const rearm = vi.fn(async () => {
      events.push('rearm');
    });

    const { result, operations } = await observe(() =>
      service.readDashboardCashSummary(tx, ownerScope, rearm),
    );

    expect(operations).toEqual(['staff_admin_scope_bind', 'dashboard_cash_projection_rows']);
    expect(events).toEqual(['bind', 'rearm', 'projection']);
    expect(statements.map((statement) => statement.kind)).toEqual(['bind', 'projection']);
    expect(rearm).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      currency: 'MAD',
      today: { count: 2, netAmountMinor: '3500', reversedCount: 1, reversedAmountMinor: '500' },
      week: { count: 2, netAmountMinor: '3500', reversedCount: 1, reversedAmountMinor: '500' },
      month: { count: 2, netAmountMinor: '3500', reversedCount: 1, reversedAmountMinor: '500' },
      sites: [{ siteId, siteName: 'Atlas One' }],
      collectors: [{
        kind: 'staff',
        collectorId,
        displayName: 'Salma Collector',
        email: 'collector@atlas.test',
        role: 'manager',
        deactivated: false,
      }],
      assistants: [{ authUserId: collectorId, email: 'collector@atlas.test' }],
    });
    const projectionSql = statements[1]?.sql ?? '';
    expect(projectionSql).toContain('app.dashboard_cash_collectors');
    expect(projectionSql).toContain('app.dashboard_cash_daily');
    expect(projectionSql).toContain('app.dashboard_cash_site_state');
    expect(projectionSql).toContain('least(site_clock.week_start, site_clock.month_start)');
    expect(projectionSql.replace(/\s+/g, ' ')).toContain(
      'WHERE (SELECT r.all_ready FROM readiness AS r) IS TRUE GROUP BY',
    );
    expect(projectionSql).not.toMatch(/\bapp\.payments\b/);
    expect(projectionSql).not.toContain('app.payment_reversals');
    expect(projectionSql).not.toContain('collector_groups');
  });

  it('skips Owner binding and rearm for a site-scoped custom summary role', async () => {
    const { tx, statements } = projectionHarness({ projection: [projectionRow()] });
    const { service } = readService(customFixture(['payments.summary.read'], [siteId]), summaryRollout);
    const rearm = vi.fn();

    const { result, operations } = await observe(() =>
      service.readDashboardCashSummary(tx, customSummaryScope, rearm),
    );

    expect(operations).toEqual(['dashboard_cash_projection_rows']);
    expect(rearm).not.toHaveBeenCalled();
    expect(statements.map((statement) => statement.kind)).toEqual(['projection']);
    expect(statements[0]?.params).toContain(siteId);
    expect(result).toMatchObject({ currency: 'MAD', sites: [{ siteId }] });
  });

  it('keeps the known total at zero and adds the minus when more was cancelled than received', async () => {
    const cancelled = { todayCount: '0', todayNet: '-35000', todayReversedCount: '1', todayReversedAmount: '35000' };
    for (const allReady of [true, false]) {
      const { tx } = projectionHarness({ projection: [projectionRow({ ...cancelled, allReady })], legacy: [legacyGrain(cancelled)] });
      const { service } = readService(legacyFixture('owner'), summaryRollout);
      const { today, week, sites } = await service.readDashboardCashSummary(tx, ownerScope);
      const minus = { count: 0, netAmountMinor: '0', signedNetAmountMinor: '-35000', reversedCount: 1, reversedAmountMinor: '35000' };
      expect(today).toEqual(minus);
      expect(sites[0]?.today).toEqual(minus);
      expect(week).not.toHaveProperty('signedNetAmountMinor');
    }
  });

  it('falls back to legacy summary rows in the same call when a visible site is unready', async () => {
    const events: string[] = [];
    const { tx, statements } = projectionHarness({
      projection: [projectionRow({ allReady: false })],
      legacy: [legacyGrain({ todayCount: '1', todayNet: '900', weekCount: '1', weekNet: '900', monthCount: '1', monthNet: '900', todayReversedCount: '0', todayReversedAmount: '0', weekReversedCount: '0', weekReversedAmount: '0', monthReversedCount: '0', monthReversedAmount: '0' })],
      onStatement: (kind) => events.push(kind),
    });
    const { service } = readService(legacyFixture('owner'), summaryRollout);
    const rearm = vi.fn(async () => {
      events.push('rearm');
    });

    const { result, operations } = await observe(() =>
      service.readDashboardCashSummary(tx, ownerScope, rearm),
    );

    expect(operations).toEqual([
      'staff_admin_scope_bind',
      'dashboard_cash_projection_rows',
      'payments_summary_rows',
    ]);
    expect(events).toEqual(['bind', 'rearm', 'projection', 'rearm', 'legacy']);
    expect(statements.map((statement) => statement.kind)).toEqual(['bind', 'projection', 'legacy']);
    expect(rearm).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      currency: 'MAD',
      today: { count: 1, netAmountMinor: '900', reversedCount: 0, reversedAmountMinor: '0' },
    });
  });

  it('falls back to legacy rows for an unready custom summary role without Owner bind', async () => {
    const events: string[] = [];
    const { tx, statements } = projectionHarness({
      projection: [projectionRow({ allReady: false })],
      legacy: [],
      onStatement: (kind) => events.push(kind),
    });
    const { service } = readService(
      customFixture(['payments.summary.read'], [siteId]),
      summaryRollout,
    );
    const rearm = vi.fn(async () => {
      events.push('rearm');
    });

    const { result, operations } = await observe(() =>
      service.readDashboardCashSummary(tx, customSummaryScope, rearm),
    );

    expect(operations).toEqual(['dashboard_cash_projection_rows', 'payments_summary_rows']);
    expect(events).toEqual(['projection', 'rearm', 'legacy']);
    expect(statements.map((statement) => statement.kind)).toEqual(['projection', 'legacy']);
    expect(rearm).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      currency: 'MAD',
      sites: [],
      today: { count: 0, netAmountMinor: '0', reversedCount: 0, reversedAmountMinor: '0' },
    });
  });

  it.each([
    { role: 'owner' as const, bind: true },
    { role: 'custom' as const, bind: false },
  ])('stops before legacy SQL when the fallback rearm aborts for $role', async ({ role, bind }) => {
    const reason = new DOMException('Dashboard budget cancelled', 'AbortError');
    const controller = new AbortController();
    const events: string[] = [];
    const { tx, statements } = projectionHarness({
      projection: [projectionRow({ allReady: false })],
      legacy: [],
      onStatement: (kind) => {
        events.push(kind);
        if (kind === 'projection') controller.abort(reason);
      },
    });
    const { service } = readService(
      role === 'owner'
        ? legacyFixture('owner')
        : customFixture(['payments.summary.read'], [siteId]),
      summaryRollout,
    );
    const rearm = vi.fn(async () => {
      events.push('rearm');
      controller.signal.throwIfAborted();
    });

    await expect(service.readDashboardCashSummary(
      tx,
      role === 'owner' ? ownerScope : customSummaryScope,
      rearm,
    )).rejects.toBe(reason);

    expect(events).toEqual(bind
      ? ['bind', 'rearm', 'projection', 'rearm']
      : ['projection', 'rearm']);
    expect(statements.some((statement) => statement.kind === 'legacy')).toBe(false);
    expect(rearm).toHaveBeenCalledTimes(bind ? 2 : 1);
  });

  it.each([
    { role: 'owner' as const, bind: true },
    { role: 'custom' as const, bind: false },
  ])('propagates a rejecting fallback rearm for missing or malformed projection ($role)', async ({ role, bind }) => {
    for (const projection of [[], [projectionRow({ todayNet: null })]]) {
      const fallbackError = new Error('Fallback rearm failed');
      const { tx, statements } = projectionHarness({ projection, legacy: [] });
      const { service } = readService(
        role === 'owner'
          ? legacyFixture('owner')
          : customFixture(['payments.summary.read'], [siteId]),
        summaryRollout,
      );
      let calls = 0;
      const rearm = vi.fn(async () => {
        calls += 1;
        if (!bind || calls === 2) throw fallbackError;
      });

      await expect(service.readDashboardCashSummary(
        tx,
        role === 'owner' ? ownerScope : customSummaryScope,
        rearm,
      )).rejects.toBe(fallbackError);

      expect(statements.map((statement) => statement.kind)).toEqual(
        bind ? ['bind', 'projection'] : ['projection'],
      );
      expect(statements.some((statement) => statement.kind === 'legacy')).toBe(false);
      expect(rearm).toHaveBeenCalledTimes(bind ? 2 : 1);
    }
  });

  it.each([
    { role: 'owner' as const, bind: true },
    { role: 'custom' as const, bind: false },
  ])('propagates a projection SQL failure without legacy retry ($role)', async ({ role, bind }) => {
    const projectionError = new Error('Projection query failed');
    const { tx, statements } = projectionHarness({
      projection: [],
      legacy: [],
      onStatement: (kind) => {
        if (kind === 'projection') throw projectionError;
      },
    });
    const { service } = readService(
      role === 'owner'
        ? legacyFixture('owner')
        : customFixture(['payments.summary.read'], [siteId]),
      summaryRollout,
    );
    const rearm = vi.fn();

    await expect(service.readDashboardCashSummary(
      tx,
      role === 'owner' ? ownerScope : customSummaryScope,
      rearm,
    )).rejects.toBe(projectionError);

    expect(statements.map((statement) => statement.kind)).toEqual(
      bind ? ['bind', 'projection'] : ['projection'],
    );
    expect(statements.some((statement) => statement.kind === 'legacy')).toBe(false);
    expect(rearm).toHaveBeenCalledTimes(bind ? 1 : 0);
  });

  it('fails closed to legacy rows when the projection result is missing or malformed', async () => {
    for (const projection of [[], [projectionRow({ todayNet: null })]]) {
      const { tx, statements } = projectionHarness({
        projection,
        legacy: [legacyGrain({ todayCount: '0', todayNet: '0', weekCount: '0', weekNet: '0', monthCount: '0', monthNet: '0', todayReversedCount: '0', todayReversedAmount: '0', weekReversedCount: '0', weekReversedAmount: '0', monthReversedCount: '0', monthReversedAmount: '0' })],
      });
      const { service } = readService(legacyFixture('owner'), summaryRollout);

      const { operations } = await observe(() => service.readDashboardCashSummary(tx, ownerScope));

      expect(operations).toEqual([
        'staff_admin_scope_bind',
        'dashboard_cash_projection_rows',
        'payments_summary_rows',
      ]);
      expect(statements.map((statement) => statement.kind)).toEqual(['bind', 'projection', 'legacy']);
    }
  });

  it('returns an empty summary without legacy fallback when the ready projection has no collector groups', async () => {
    const { tx, statements } = projectionHarness({
      projection: [
        {
          allReady: true,
          siteId: null,
          siteName: null,
          authUserId: null,
          email: null,
          todayCount: null,
          todayNet: null,
          todayReversedCount: null,
          todayReversedAmount: null,
          weekCount: null,
          weekNet: null,
          weekReversedCount: null,
          weekReversedAmount: null,
          monthCount: null,
          monthNet: null,
          monthReversedCount: null,
          monthReversedAmount: null,
        },
      ],
    });
    const { service } = readService(legacyFixture('owner'), summaryRollout);

    const { result, operations } = await observe(() => service.readDashboardCashSummary(tx, ownerScope));

    expect(operations).toEqual(['staff_admin_scope_bind', 'dashboard_cash_projection_rows']);
    expect(statements.map((statement) => statement.kind)).toEqual(['bind', 'projection']);
    expect(result).toEqual({
      currency: 'MAD',
      today: zeroBucket(),
      week: zeroBucket(),
      month: zeroBucket(),
      sites: [],
      collectors: [],
      assistants: [],
    });
  });

  it('keeps legacy readSummary on the legacy rows query with the same Owner bind and rearm', async () => {
    const events: string[] = [];
    const { tx, statements } = projectionHarness({
      projection: [projectionRow()],
      legacy: [],
      onStatement: (kind) => events.push(kind),
    });
    const { service } = readService(legacyFixture('owner'), summaryRollout);

    const { result, operations } = await observe(() =>
      service.readSummary(tx, ownerScope, async () => {
        events.push('rearm');
      }),
    );

    expect(operations).toEqual(['staff_admin_scope_bind', 'payments_summary_rows']);
    expect(events).toEqual(['bind', 'rearm', 'legacy']);
    expect(statements.map((statement) => statement.kind)).toEqual(['bind', 'legacy']);
    expect(result).toMatchObject({ currency: 'MAD', sites: [], collectors: [], assistants: [] });
  });

  it('returns privacy-preserving viewer/others breakdown with exact keys and empty assistants for staff', async () => {
    const colleagueA = '88888888-8888-4888-8888-888888888888';
    const colleagueB = '99999999-9999-4999-8999-999999999999';
    const { tx, statements } = projectionHarness({
      projection: [
        projectionRow({ authUserId: viewerId, todayCount: '1', todayNet: '120000', todayReversedCount: '0', todayReversedAmount: '0', weekCount: '1', weekNet: '120000', weekReversedCount: '0', weekReversedAmount: '0', monthCount: '1', monthNet: '120000', monthReversedCount: '0', monthReversedAmount: '0' }),
        projectionRow({ authUserId: colleagueA, todayCount: '1', todayNet: '100000', todayReversedCount: '0', todayReversedAmount: '0', weekCount: '1', weekNet: '100000', weekReversedCount: '0', weekReversedAmount: '0', monthCount: '1', monthNet: '100000', monthReversedCount: '0', monthReversedAmount: '0' }),
        projectionRow({ authUserId: colleagueB, todayCount: '1', todayNet: '60000', todayReversedCount: '0', todayReversedAmount: '0', weekCount: '1', weekNet: '60000', weekReversedCount: '0', weekReversedAmount: '0', monthCount: '1', monthNet: '60000', monthReversedCount: '0', monthReversedAmount: '0' }),
      ],
    });
    const { service } = readService(customFixture(['payments.summary.read'], [siteId]), summaryRollout);

    const result = await service.readDashboardCashSummary(tx, customSummaryScope);

    expect(statements[0]?.sql).not.toContain('staff_memberships');
    expect(result.assistants).toEqual([]);
    expect(result.today.netAmountMinor).toBe('280000');
    expect(result.collectors).toEqual([
      {
        kind: 'viewer',
        today: { count: 1, netAmountMinor: '120000', reversedCount: 0, reversedAmountMinor: '0' },
        week: { count: 1, netAmountMinor: '120000', reversedCount: 0, reversedAmountMinor: '0' },
        month: { count: 1, netAmountMinor: '120000', reversedCount: 0, reversedAmountMinor: '0' },
      },
      {
        kind: 'others',
        today: { count: 2, netAmountMinor: '160000', reversedCount: 0, reversedAmountMinor: '0' },
        week: { count: 2, netAmountMinor: '160000', reversedCount: 0, reversedAmountMinor: '0' },
        month: { count: 2, netAmountMinor: '160000', reversedCount: 0, reversedAmountMinor: '0' },
      },
    ]);
    for (const entry of result.collectors) {
      expect(Object.keys(entry).sort()).toEqual(['kind', 'month', 'today', 'week']);
    }
  });

  it('returns zeroed viewer row when staff collected nothing and zeroed others row when only viewer collected', async () => {
    const { tx: txNone } = projectionHarness({
      projection: [projectionRow({ authUserId: collectorId })],
    });
    const { service } = readService(customFixture(['payments.summary.read'], [siteId]), summaryRollout);
    const none = await service.readDashboardCashSummary(txNone, customSummaryScope);
    expect(none.collectors[0]).toEqual({ kind: 'viewer', today: zeroBucket(), week: zeroBucket(), month: zeroBucket() });
    expect(none.collectors[1]).toMatchObject({ kind: 'others', today: { netAmountMinor: '3500' } });

    const { tx: txOnlySelf } = projectionHarness({
      projection: [projectionRow({ authUserId: viewerId })],
    });
    const onlySelf = await service.readDashboardCashSummary(txOnlySelf, customSummaryScope);
    expect(onlySelf.collectors[0]).toMatchObject({ kind: 'viewer', today: { netAmountMinor: '3500' } });
    expect(onlySelf.collectors[1]).toEqual({ kind: 'others', today: zeroBucket(), week: zeroBucket(), month: zeroBucket() });
  });

  it('returns distinct staff, deactivated, and unknown collector rows for the Owner', async () => {
    const ownerCollectorId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const formerId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const unknownId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const { tx } = projectionHarness({
      projection: [
        projectionRow({ authUserId: ownerCollectorId, displayName: null, email: null, role: 'owner', deactivated: false, collectorFound: true }),
        projectionRow({ authUserId: formerId, displayName: 'Former Cashier', email: 'former@atlas.test', role: null, deactivated: true, collectorFound: true }),
        projectionRow({ authUserId: unknownId, displayName: null, email: null, role: null, deactivated: false, collectorFound: false }),
      ],
    });
    const { service } = readService(legacyFixture('owner'), summaryRollout);

    const result = await service.readDashboardCashSummary(tx, ownerScope);

    expect(result.collectors).toEqual([
      expect.objectContaining({ kind: 'staff', collectorId: formerId, displayName: 'Former Cashier', email: 'former@atlas.test', role: null, deactivated: true }),
      expect.objectContaining({ kind: 'staff', collectorId: ownerCollectorId, displayName: null, email: null, role: 'owner', deactivated: false }),
      expect.objectContaining({ kind: 'unknown', collectorId: unknownId }),
    ]);
  });
});

it.each(['55P03', '57014', '42501'])('isolates only recoverable receipt failures (%s)', async (code) => {
  const fixture = legacyFixture('owner');
  fixture.periods = [{ ...periodRow(), state: 'paid', paymentId }];
  Object.defineProperty(fixture, 'payments', { get() { throw new Error('query', { cause: { code } }); } });
  const { service } = readService(fixture);
  const result = service.periodForRequest(user, () => ({ organizationId, id: periodId }), true);
  if (code === '42501') await expect(result).rejects.toMatchObject({ status: 403 });
  else await expect(result).resolves.toMatchObject({ period: { paymentId, state: 'paid' }, receipt: null });
});
