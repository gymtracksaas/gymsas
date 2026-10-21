import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { PermissionKey } from '../authorization/permission-catalog.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { FinancialWriteService } from './financial-write.service.js';
import {
  financialHarness,
  type FakeAgreement,
  type FakePeriod,
  type FinancialFixture,
} from './financial-test-support.js';
import type { CreatePeriod } from './validation.js';

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherOrganizationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const authUserId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const siteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const memberId = '11111111-1111-4111-8111-111111111111';
const membershipId = '22222222-2222-4222-8222-222222222222';
const createdPeriodId = '33333333-3333-4333-8333-333333333333';

const user: AuthenticatedUser = { id: authUserId };
const idempotencyKey = 'financial-period-key-0001';
const input: CreatePeriod = {
  membershipId,
  periodIndex: 0,
  exemptReason: null,
};

function agreement(overrides: Partial<FakeAgreement> = {}): FakeAgreement {
  return {
    id: membershipId,
    organizationId,
    siteId,
    customerId: memberId,
    membershipPlanId: '66666666-6666-4666-8666-666666666666',
    startDate: '2026-01-01',
    endDate: '2026-12-31',
    priceMinor: 35000n,
    intervalMonths: 1,
    calendarRuleId: 'calendar_anniversary_v1',
    currency: 'MAD',
    status: 'active',
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

function createdPeriod(): FakePeriod {
  return {
    id: createdPeriodId,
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
    agreement: agreement(),
    memberStatus: 'active',
    previousCommand: null,
    insertedPeriod: createdPeriod(),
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
    agreement: agreement(),
    memberStatus: 'active',
    previousCommand: null,
    insertedPeriod: createdPeriod(),
    failInsertTable: null,
  };
}

function writeService(
  fixture: FinancialFixture,
  rollout: RbacRolloutState = RbacRolloutState.disabled(),
) {
  const harness = financialHarness(fixture);
  return {
    harness,
    service: new FinancialWriteService(harness.database, rollout),
  };
}

function payloadHash(payload: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');
}

const generationRollout = new RbacRolloutState([
  'periods.read',
  'periods.generate',
  'memberships.read',
  'members.read',
]);

describe('financial write authorization (GYM-93)', () => {
  it('lets a legacy Owner generate a period with no catalogue grant and the rollout disabled', async () => {
    const { harness, service } = writeService(legacyFixture('owner'));

    const period = await service.period(
      user,
      organizationId,
      idempotencyKey,
      input,
    );
    expect(period).toMatchObject({
      id: createdPeriodId,
      membershipId,
      memberId,
      priceMinor: '35000',
      state: 'unpaid',
    });

    // The period, the idempotency receipt and exactly one audit event.
    expect(
      harness.writes.filter((write) => write.kind === 'statement'),
    ).toHaveLength(1);
    expect(
      harness.writes.filter((write) => write.table === 'idempotency_requests'),
    ).toHaveLength(1);
    expect(
      harness.writes.filter((write) => write.table === 'audit_events'),
    ).toHaveLength(1);
  });

  it('keeps the legacy Manager behaviour for period generation', async () => {
    const { service } = writeService(legacyFixture('manager'));

    const period = await service.period(
      user,
      organizationId,
      idempotencyKey,
      input,
    );
    expect(period).toMatchObject({ id: createdPeriodId });
  });

  it('denies a custom role while the generation action is not activated in the rollout', async () => {
    const fixture = customFixture([
      'periods.read',
      'periods.generate',
      'memberships.read',
      'members.read',
    ]);
    const { harness, service } = writeService(fixture, RbacRolloutState.disabled());

    await expect(
      service.period(user, organizationId, idempotencyKey, input),
    ).rejects.toMatchObject({ status: 403 });
    expect(harness.writes).toEqual([]);
  });

  it('requires periods.generate, periods.read, memberships.read and members.read', async () => {
    const required: PermissionKey[] = [
      'periods.generate',
      'periods.read',
      'memberships.read',
      'members.read',
    ];

    for (const absent of required) {
      const granted = required.filter((key) => key !== absent);
      const { harness, service } = writeService(
        customFixture(granted),
        generationRollout,
      );

      await expect(
        service.period(user, organizationId, idempotencyKey, input),
      ).rejects.toMatchObject({ status: 403 });
      // The denial happens before the work callback: no period, no
      // idempotency receipt and no audit event exist.
      expect(harness.writes).toEqual([]);
      expect(
        harness.statements.filter((statement) => /insert/i.test(statement)),
      ).toEqual([]);
    }

    // With every grant stored, the generation proceeds.
    const allowed = writeService(customFixture(required), generationRollout);
    const period = await allowed.service.period(
      user,
      organizationId,
      idempotencyKey,
      input,
    );
    expect(period).toMatchObject({ id: createdPeriodId });
    expect(allowed.harness.writes.length).toBeGreaterThan(0);
  });

  it('never authorizes the generation with a grant that belongs to another action', async () => {
    const { harness, service } = writeService(
      customFixture(['periods.read', 'memberships.read', 'members.read']),
      generationRollout,
    );

    await expect(
      service.period(user, organizationId, idempotencyKey, input),
    ).rejects.toMatchObject({ status: 403 });
    expect(harness.writes).toEqual([]);
  });

  it('denies a forged organization header instead of treating it as entitlement', async () => {
    const { harness, service } = writeService(legacyFixture('owner'));

    await expect(
      service.period(user, otherOrganizationId, idempotencyKey, input),
    ).rejects.toMatchObject({ status: 403 });
    expect(harness.writes).toEqual([]);
  });

  it('rejects a malformed organization header before any database access', async () => {
    const { harness, service } = writeService(legacyFixture('owner'));

    await expect(
      service.period(user, 'not-an-organization', idempotencyKey, input),
    ).rejects.toMatchObject({ status: 400 });
    expect(harness.selects).toEqual([]);
    expect(harness.writes).toEqual([]);
  });

  it('replays a known idempotency key without writing again', async () => {
    const fixture = legacyFixture('owner');
    fixture.periods = [
      {
        period: createdPeriod(),
        state: 'unpaid',
        paymentId: null,
        timezone: 'Africa/Casablanca',
        localDate: '2026-01-15',
      },
    ];
    fixture.previousCommand = {
      resourceId: createdPeriodId,
      requestHash: payloadHash(input),
    };
    const { harness, service } = writeService(fixture);

    const period = await service.period(
      user,
      organizationId,
      idempotencyKey,
      input,
    );
    expect(period).toMatchObject({ id: createdPeriodId });
    expect(harness.writes).toEqual([]);
  });

  it('refuses a reused idempotency key with a different payload', async () => {
    const fixture = legacyFixture('owner');
    fixture.previousCommand = {
      resourceId: createdPeriodId,
      requestHash: payloadHash({ ...input, periodIndex: 7 }),
    };
    const { harness, service } = writeService(fixture);

    await expect(
      service.period(user, organizationId, idempotencyKey, input),
    ).rejects.toMatchObject({ status: 409 });
    expect(harness.writes).toEqual([]);
  });

  it('never reports a success when the audit write fails', async () => {
    const fixture = legacyFixture('owner');
    fixture.failInsertTable = 'audit_events';
    const { service } = writeService(fixture);

    await expect(
      service.period(user, organizationId, idempotencyKey, input),
    ).rejects.toMatchObject({ status: 500 });
  });
});
