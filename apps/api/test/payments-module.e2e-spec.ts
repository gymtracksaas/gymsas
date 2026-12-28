import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { allowAllCredentialGateFor } from './support/credential-gate-test-double.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import {
  MembershipPeriodsController,
  PaymentsController,
} from '../src/payments/financial.controller.js';
import { CashCommandController } from '../src/payments/cash-command.controller.js';
import { CashCommandService } from '../src/payments/cash-command.service.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { FinancialWriteService } from '../src/payments/financial-write.service.js';
import {
  financialHarness,
  type FakeAgreement,
  type FakePeriod,
  type FinancialFixture,
} from '../src/payments/financial-test-support.js';
import { PaymentsModule } from '../src/payments/payments.module.js';

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherOrganizationId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const authUserId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const siteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const memberId = '11111111-1111-4111-8111-111111111111';
const membershipId = '22222222-2222-4222-8222-222222222222';
const periodId = '33333333-3333-4333-8333-333333333333';
const paymentId = '44444444-4444-4444-8444-444444444444';
const reversalId = '55555555-5555-4555-8555-555555555555';

const idempotencyKey = 'financial-period-key-0001';

/**
 * The four actions the generation declares: its own action, the same-resource
 * co-grant for the created period in the response, and the two cross-resource
 * read grants for the agreement and the active member it validates.
 */
const generationActions = [
  'periods.generate',
  'periods.read',
  'memberships.read',
  'members.read',
] as const;

const generationRollout = new RbacRolloutState([...generationActions]);

const forbiddenBody = {
  statusCode: 403,
  error: 'Forbidden',
  code: 'FORBIDDEN',
  message: 'Access denied',
};
const validationBody = {
  statusCode: 400,
  error: 'Bad Request',
  code: 'VALIDATION_ERROR',
  message: 'Invalid request',
};

function legacyFixture(role: 'owner' | 'manager'): FinancialFixture {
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
    siteIds: role === 'owner' ? [] : [siteId],
    periods: [],
    payments: [],
    agreement: null,
    memberStatus: null,
    previousCommand: null,
    insertedPeriod: null,
    failInsertTable: null,
  };
}

function customFixture(
  grantedPermissionKeys: string[],
  overrides: Partial<FinancialFixture> = {},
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
    grantedPermissionKeys,
    siteIds: [siteId],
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

/** The agreement the generation reads: its captured terms price the period. */
function agreement(): FakeAgreement {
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
  };
}

/** The period the INSERT creates and the response reads back. */
function createdPeriod(): FakePeriod {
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
  };
}

/** The exact body the contract defines for a created period. */
const createdPeriodBody = {
  id: periodId,
  organizationId,
  siteId,
  memberId,
  membershipId,
  startsOn: '2026-01-01',
  endsOnExclusive: '2026-02-01',
  dueDate: '2026-01-01',
  // Money stays an exact base-10 minor-unit string, never a JS number.
  priceMinor: '35000',
  status: 'expected',
  exemptReason: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  state: 'unpaid',
  paymentId: null,
  timezone: 'Africa/Casablanca',
  localDate: '2026-01-15',
};

/**
 * The financial routes over HTTP, with the database replaced by the fake the
 * unit suites use.
 */
async function financialApp(options: {
  fixture: FinancialFixture;
  rollout?: RbacRolloutState;
}) {
  const harness = financialHarness(options.fixture);
  const rollout = options.rollout ?? RbacRolloutState.disabled();
  const verify = vi.fn(async () => ({ id: authUserId }));
  const module = await Test.createTestingModule({
    controllers: [MembershipPeriodsController, PaymentsController, CashCommandController],
    providers: [
      SupabaseJwtGuard,
      { provide: CredentialGateService, useValue: allowAllCredentialGateFor(harness.database) },
      { provide: SupabaseJwtService, useValue: { verify } },
      {
        provide: FinancialReadService,
        useValue: new FinancialReadService(
          harness.database,
          rollout,
          allowAllCredentialGateFor(harness.database) as unknown as CredentialGateService,
        ),
      },
      {
        provide: FinancialWriteService,
        useValue: new FinancialWriteService(harness.database, rollout),
      },
      {
        provide: CashCommandService,
        useValue: new CashCommandService(
          harness.database,
          new ConfigService({
            SUPABASE_URL: 'https://auth.example.test',
            SUPABASE_PUBLISHABLE_KEY: 'test-key',
          }),
          rollout,
        ),
      },
    ],
  }).compile();
  const app = module.createNestApplication();
  await app.init();
  return { app, harness };
}

/**
 * GYM-93 — real NestJS module wiring for the financial routes.
 *
 * The financial services inject the rollout state, so the module graph must
 * provide it. Compiling a service directly with a mock proves nothing about
 * the DI graph: only the real module can show that Nest can construct the
 * services. This suite compiles the production PaymentsModule.
 */
describe('PaymentsModule wiring (GYM-93)', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalActions = process.env.RBAC_CUSTOM_ROLE_ACTIONS;

  beforeEach(() => {
    // The runtime client is lazy: no connection is attempted while the module
    // graph is resolved.
    process.env.DATABASE_URL = 'postgresql://gymtrack_runtime@127.0.0.1:1/postgres';
  });

  afterEach(() => {
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalActions === undefined) delete process.env.RBAC_CUSTOM_ROLE_ACTIONS;
    else process.env.RBAC_CUSTOM_ROLE_ACTIONS = originalActions;
  });

  it('resolves the financial services and their injected rollout state', async () => {
    process.env.RBAC_CUSTOM_ROLE_ACTIONS =
      'periods.read,periods.generate,payments.read';
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        PaymentsModule,
      ],
    }).compile();
    const app = module.createNestApplication();
    await app.init();

    try {
      const read = app.get(FinancialReadService);
      const write = app.get(FinancialWriteService);
      expect(read).toBeInstanceOf(FinancialReadService);
      expect(write).toBeInstanceOf(FinancialWriteService);

      // The rollout state the services hold is the one the module provides.
      const rollout = app.get(RbacRolloutState);
      expect(rollout.isActionEnabled('periods.read')).toBe(true);
      expect(rollout.isActionEnabled('periods.generate')).toBe(true);
      expect(rollout.isActionEnabled('payments.read')).toBe(true);
      expect(
        (read as unknown as { rbacRollout: RbacRolloutState }).rbacRollout,
      ).toBe(rollout);
      expect(
        (write as unknown as { rbacRollout: RbacRolloutState }).rbacRollout,
      ).toBe(rollout);
    } finally {
      await app.close();
    }
  });

  it('keeps the deployed default fail-closed when no action is activated', async () => {
    delete process.env.RBAC_CUSTOM_ROLE_ACTIONS;
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        PaymentsModule,
      ],
    }).compile();
    const app = module.createNestApplication();
    await app.init();

    try {
      const rollout = app.get(RbacRolloutState);
      expect(rollout.enabled()).toEqual([]);
      expect(rollout.customRolesEnabled).toBe(false);
    } finally {
      await app.close();
    }
  });

  it('boots with an unreachable database URL, because the runtime client connects lazily', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        PaymentsModule,
      ],
    }).compile();
    const app = module.createNestApplication();
    await app.init();

    try {
      expect(app.get(DatabaseService)).toBeInstanceOf(DatabaseService);
      expect(app.get(FinancialReadService)).toBeInstanceOf(FinancialReadService);
      expect(app.get(FinancialWriteService)).toBeInstanceOf(FinancialWriteService);
    } finally {
      await app.close();
    }
  });
});

describe('financial route contract over HTTP (GYM-93)', () => {
  it('denies a forged organization header instead of treating it as entitlement', async () => {
    const { app } = await financialApp({ fixture: legacyFixture('owner') });
    try {
      await request(app.getHttpServer())
        .get('/membership-periods')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', otherOrganizationId)
        .expect(403)
        .expect(forbiddenBody);
    } finally {
      await app.close();
    }
  });

  it('rejects a malformed organization header with the validation contract', async () => {
    const { app } = await financialApp({ fixture: legacyFixture('owner') });
    try {
      await request(app.getHttpServer())
        .get('/membership-periods')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', 'not-an-organization')
        .expect(400)
        .expect(validationBody);
    } finally {
      await app.close();
    }
  });

  it('rejects an invalid period id with the validation contract', async () => {
    const { app } = await financialApp({ fixture: legacyFixture('owner') });
    try {
      await request(app.getHttpServer())
        .get('/membership-periods/not-a-uuid')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(400)
        .expect(validationBody);
    } finally {
      await app.close();
    }
  });

  it('returns the contracted receipt body for a single stored payment', async () => {
    const fixture = legacyFixture('owner');
    fixture.payments = [
      {
        payment: {
          id: paymentId,
          organizationId,
          membershipPeriodId: periodId,
          amountMinor: 12750n,
          currency: 'MAD',
          method: 'cash',
          receivedAt: new Date('2026-01-03T10:00:00.000Z'),
          recordedAt: new Date('2026-01-03T11:30:00.000Z'),
          recordedByAuthUserId: authUserId,
          collectedSiteId: siteId,
          backdateReason: null,
        },
        siteId,
        memberId,
        membershipId,
        state: 'paid',
        memberCode: 124,
        recordedByEmail: 'collector@example.test',
        reversal: {
          id: reversalId,
          organizationId,
          paymentId,
          reversedByAuthUserId: authUserId,
          reason: 'Duplicate entry',
          reversedAt: new Date('2026-01-04T09:00:00.000Z'),
        },
      },
    ];
    const { app } = await financialApp({ fixture });
    try {
      await request(app.getHttpServer())
        .get(`/payments/${paymentId}`)
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(200)
        .expect({
          id: paymentId,
          organizationId,
          membershipPeriodId: periodId,
          // Money stays an exact base-10 minor-unit string, never a JS number.
          amountMinor: '12750',
          currency: 'MAD',
          method: 'cash',
          receivedAt: '2026-01-03T10:00:00.000Z',
          recordedAt: '2026-01-03T11:30:00.000Z',
          recordedByAuthUserId: authUserId,
          collectedSiteId: siteId,
          backdateReason: null,
          siteId,
          memberId,
          membershipId,
          memberCode: '124',
          periodState: 'paid',
          receiptDetails: null,
          recordedBy: {
            id: authUserId,
            email: 'collector@example.test',
            displayName: null,
            role: null,
            identified: false,
          },
          reversal: {
            id: reversalId,
            organizationId,
            paymentId,
            reversedByAuthUserId: authUserId,
            reason: 'Duplicate entry',
            reversedAt: '2026-01-04T09:00:00.000Z',
          },
        });
    } finally {
      await app.close();
    }
  });

  it('rejects an invalid idempotency key with the validation contract', async () => {
    const { app } = await financialApp({ fixture: legacyFixture('owner') });
    try {
      await request(app.getHttpServer())
        .post('/membership-periods')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .set('Idempotency-Key', 'short')
        .send({ membershipId, periodIndex: 0 })
        .expect(400)
        .expect(validationBody);
    } finally {
      await app.close();
    }
  });

  it('rejects an unknown body field with the validation contract', async () => {
    const { app } = await financialApp({ fixture: legacyFixture('owner') });
    try {
      await request(app.getHttpServer())
        .post('/membership-periods')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .set('Idempotency-Key', 'financial-period-key-0001')
        .send({ membershipId, periodIndex: 0, unexpected: true })
        .expect(400)
        .expect(validationBody);
    } finally {
      await app.close();
    }
  });

  it('denies a custom role that holds only payments.read on the receipt list', async () => {
    const { app, harness } = await financialApp({
      fixture: customFixture(['payments.read']),
      rollout: new RbacRolloutState(['payments.read', 'periods.read']),
    });
    try {
      await request(app.getHttpServer())
        .get('/payments')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(403)
        .expect(forbiddenBody);
      // A denied call writes nothing at all.
      expect(harness.writes).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('denies a custom role that holds only periods.read on the receipt list', async () => {
    const { app, harness } = await financialApp({
      fixture: customFixture(['periods.read']),
      rollout: new RbacRolloutState(['payments.read', 'periods.read']),
    });
    try {
      await request(app.getHttpServer())
        .get('/payments')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(403)
        .expect(forbiddenBody);
      // A denied call writes nothing at all.
      expect(harness.writes).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('lets a legacy Owner read the period list', async () => {
    const fixture = legacyFixture('owner');
    fixture.periods = [
      {
        period: {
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
        },
        state: 'unpaid',
        paymentId: null,
        timezone: 'Africa/Casablanca',
        localDate: '2026-01-15',
      },
    ];
    const { app } = await financialApp({ fixture });
    try {
      await request(app.getHttpServer())
        .get('/membership-periods')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(200)
        .expect({
          items: [
            {
              id: periodId,
              organizationId,
              siteId,
              memberId,
              membershipId,
              startsOn: '2026-01-01',
              endsOnExclusive: '2026-02-01',
              dueDate: '2026-01-01',
              priceMinor: '35000',
              status: 'expected',
              exemptReason: null,
              createdAt: '2026-01-01T00:00:00.000Z',
              state: 'unpaid',
              paymentId: null,
              timezone: 'Africa/Casablanca',
              localDate: '2026-01-15',
            },
          ],
          limit: 25,
          offset: 0,
          hasMore: false,
        });
    } finally {
      await app.close();
    }
  });

  it('generates a period for a custom role holding the four generation grants', async () => {
    const fixture = customFixture([...generationActions], {
      agreement: agreement(),
      memberStatus: 'active',
      insertedPeriod: createdPeriod(),
    });
    const { app, harness } = await financialApp({
      fixture,
      rollout: generationRollout,
    });
    try {
      // The deployment activates exactly the four declared actions.
      expect(generationRollout.enabled()).toEqual(
        [...generationActions].sort((left, right) => left.localeCompare(right)),
      );

      await request(app.getHttpServer())
        .post('/membership-periods')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .set('Idempotency-Key', idempotencyKey)
        .send({ membershipId, periodIndex: 0 })
        .expect(201)
        .expect(createdPeriodBody);

      // The period, the idempotency receipt and exactly one audit event, and
      // nothing else.
      expect(harness.writes).toHaveLength(3);
      const periodInserts = harness.writes.filter(
        (write) => write.kind === 'statement',
      );
      expect(periodInserts).toHaveLength(1);
      expect(periodInserts[0].sql).toMatch(
        /INSERT INTO app\.membership_periods/,
      );
      expect(
        harness.writes.filter((write) => write.table === 'idempotency_requests'),
      ).toHaveLength(1);
      expect(
        harness.writes.filter((write) => write.table === 'audit_events'),
      ).toHaveLength(1);

      // The organization mutex is a lock, never a write.
      expect(
        harness.statements.filter((statement) =>
          /pg_advisory_xact_lock/.test(statement),
        ),
      ).toHaveLength(1);
      expect(
        harness.writes.filter((write) =>
          /pg_advisory_xact_lock/.test(write.sql ?? ''),
        ),
      ).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('replays the same actor, key and body without a second write', async () => {
    const fixture = customFixture([...generationActions], {
      agreement: agreement(),
      memberStatus: 'active',
      insertedPeriod: createdPeriod(),
    });
    const { app, harness } = await financialApp({
      fixture,
      rollout: generationRollout,
    });
    try {
      const first = await request(app.getHttpServer())
        .post('/membership-periods')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .set('Idempotency-Key', idempotencyKey)
        .send({ membershipId, periodIndex: 0 })
        .expect(201)
        .expect(createdPeriodBody);

      const writesAfterFirst = harness.writes.length;
      expect(writesAfterFirst).toBe(3);

      const second = await request(app.getHttpServer())
        .post('/membership-periods')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .set('Idempotency-Key', idempotencyKey)
        .send({ membershipId, periodIndex: 0 })
        .expect(201)
        .expect(createdPeriodBody);

      // The same period, resolved from the receipt of the first call.
      expect(second.body).toEqual(first.body);

      // No second period, no second receipt and no second audit event.
      expect(harness.writes).toHaveLength(writesAfterFirst);
      expect(
        harness.writes.filter((write) => write.kind === 'statement'),
      ).toHaveLength(1);
      expect(
        harness.writes.filter((write) => write.table === 'idempotency_requests'),
      ).toHaveLength(1);
      expect(
        harness.writes.filter((write) => write.table === 'audit_events'),
      ).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('denies a generation whose role misses one of the four grants and writes nothing', async () => {
    const fixture = customFixture(
      generationActions.filter((action) => action !== 'memberships.read'),
      {
        agreement: agreement(),
        memberStatus: 'active',
        insertedPeriod: createdPeriod(),
      },
    );
    const { app, harness } = await financialApp({
      fixture,
      rollout: generationRollout,
    });
    try {
      await request(app.getHttpServer())
        .post('/membership-periods')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .set('Idempotency-Key', idempotencyKey)
        .send({ membershipId, periodIndex: 0 })
        .expect(403)
        .expect(forbiddenBody);

      // The denial happens before the command runs: no period, no idempotency
      // receipt and no audit event exist.
      expect(harness.writes).toEqual([]);
      expect(
        harness.statements.filter((statement) => /insert/i.test(statement)),
      ).toEqual([]);
    } finally {
      await app.close();
    }
  });
});

describe('cash summary and receipt filters over HTTP (issue 62)', () => {
  it('serves the summary to a legacy Owner with the contracted zero-shape when no payment exists', async () => {
    const { app } = await financialApp({ fixture: legacyFixture('owner') });
    try {
      await request(app.getHttpServer())
        .get('/payments/summary')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(200)
        .expect('Cache-Control', 'private, no-store')
        .expect({
          currency: 'MAD',
          today: { count: 0, netAmountMinor: '0', reversedCount: 0, reversedAmountMinor: '0' },
          week: { count: 0, netAmountMinor: '0', reversedCount: 0, reversedAmountMinor: '0' },
          month: { count: 0, netAmountMinor: '0', reversedCount: 0, reversedAmountMinor: '0' },
          sites: [],
          collectors: [],
          assistants: [],
        });
    } finally {
      await app.close();
    }
  });

  it('denies the summary to a legacy Manager and to a payments.collect-only custom role with 403', async () => {
    for (const fixture of [
      legacyFixture('manager'),
      customFixture(['payments.collect']),
    ]) {
      const { app } = await financialApp({
        fixture,
        rollout: new RbacRolloutState(['payments.collect', 'payments.summary.read']),
      });
      try {
        await request(app.getHttpServer())
          .get('/payments/summary')
          .set('Authorization', 'Bearer synthetic')
          .set('X-Organization-Id', organizationId)
          .expect(403)
          .expect(forbiddenBody);
      } finally {
        await app.close();
      }
    }
  });

  it('denies a custom summary grant that is stored but not activated, and serves the activated one', async () => {
    const fixture = customFixture(['payments.summary.read']);
    const disabled = await financialApp({ fixture });
    try {
      await request(disabled.app.getHttpServer())
        .get('/payments/summary')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(403)
        .expect(forbiddenBody);
    } finally {
      await disabled.app.close();
    }

    const activated = await financialApp({
      fixture,
      rollout: new RbacRolloutState(['payments.summary.read']),
    });
    try {
      await request(activated.app.getHttpServer())
        .get('/payments/summary')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(200)
        .expect((response) => {
          expect(response.body).toMatchObject({ currency: 'MAD' });
        });
    } finally {
      await activated.app.close();
    }
  });

  it('rejects unknown query parameters on the summary with the validation contract', async () => {
    const { app } = await financialApp({ fixture: legacyFixture('owner') });
    try {
      await request(app.getHttpServer())
        .get('/payments/summary?limit=1')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(400)
        .expect(validationBody);
    } finally {
      await app.close();
    }
  });

  it('rejects an invalid receipt filter combination with the validation contract', async () => {
    const { app } = await financialApp({ fixture: legacyFixture('owner') });
    try {
      await request(app.getHttpServer())
        .get('/payments?receivedFrom=2026-01-10&receivedTo=2026-01-01')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(400)
        .expect(validationBody);
      await request(app.getHttpServer())
        .get('/payments?receivedFrom=01/2026')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(400)
        .expect(validationBody);
      await request(app.getHttpServer())
        .get('/payments?recordedByAuthUserId=not-a-uuid')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(400)
        .expect(validationBody);
      await request(app.getHttpServer())
        .get('/membership-periods?receivedFrom=2026-01-01')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(400)
        .expect(validationBody);
    } finally {
      await app.close();
    }
  });

  it('routes the receipt filters to the payments query', async () => {
    const fixture = legacyFixture('owner');
    fixture.payments = [
      {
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
        recordedByEmail: 'collector@example.test',
        reversal: null,
      },
    ];
    const { app } = await financialApp({ fixture });
    try {
      await request(app.getHttpServer())
        .get(
          `/payments?recordedByAuthUserId=${authUserId}` +
            '&receivedFrom=2026-01-01&receivedTo=2026-01-31',
        )
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(200)
        .expect((response) => {
          expect(response.body.items).toHaveLength(1);
          expect(response.body.items[0]).toMatchObject({
            id: paymentId,
            recordedBy: { id: authUserId, email: 'collector@example.test' },
          });
        });
    } finally {
      await app.close();
    }
  });
});

describe('cash route contract over HTTP (issue 60)', () => {
  it('toggles the payment PIN for an Owner and records only a real change', async () => {
    const { app, harness } = await financialApp({ fixture: legacyFixture('owner') });
    const requirePin = () =>
      request(app.getHttpServer())
        .patch('/payments/cash-pin-policy')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .send({ cashPinRequired: true })
        .expect(200)
        .expect({ cashPinRequired: true });
    const writtenTables = () =>
      harness.writes.map(({ sql }) => /INSERT INTO ([a-z_.]+)/.exec(sql ?? '')?.[1]);
    try {
      await requirePin();
      expect(writtenTables()).toEqual(['app.organization_cash_settings', 'private.audit_events']);
      await requirePin();
      expect(writtenTables()).toEqual([
        'app.organization_cash_settings',
        'private.audit_events',
        'app.organization_cash_settings',
      ]);
    } finally {
      await app.close();
    }
  });

  it('denies the PIN toggle to a Manager and to a payments.collect custom role', async () => {
    const actions = ['payments.collect'] as const;
    for (const fixture of [
      legacyFixture('manager'),
      customFixture([...actions], { siteIds: [siteId] }),
    ]) {
      const { app, harness } = await financialApp({
        fixture,
        rollout: new RbacRolloutState([...actions]),
      });
      try {
        await request(app.getHttpServer())
          .patch('/payments/cash-pin-policy')
          .set('Authorization', 'Bearer synthetic')
          .set('X-Organization-Id', organizationId)
          .send({ cashPinRequired: true })
          .expect(403)
          .expect(forbiddenBody);
        expect(harness.writes).toEqual([]);
      } finally {
        await app.close();
      }
    }
  });

  it('rejects an unknown toggle field with the validation contract', async () => {
    const { app } = await financialApp({ fixture: legacyFixture('owner') });
    try {
      await request(app.getHttpServer())
        .patch('/payments/cash-pin-policy')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .send({ cashPinRequired: true, status: 'on' })
        .expect(400)
        .expect(validationBody);
    } finally {
      await app.close();
    }
  });

  it('keeps the 5-digit PIN out of the collect and configure bodies', async () => {
    const { app } = await financialApp({ fixture: legacyFixture('owner') });
    try {
      await request(app.getHttpServer())
        .post('/payments')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .set('Idempotency-Key', 'cash-pin-contract-key-01')
        .send({ periodId, amountMinor: '35000', pin: '12345' })
        .expect(400)
        .expect(validationBody);
      await request(app.getHttpServer())
        .post('/payments/cash-code')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .send({ pin: '123456', password: 'secret' })
        .expect(400)
        .expect(validationBody);
    } finally {
      await app.close();
    }
  });

  it('collects without a PIN while the toggle is off', async () => {
    const fixture = legacyFixture('owner');
    fixture.periods = [
      {
        period: {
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
        },
        state: 'unpaid',
        paymentId: null,
        timezone: 'Africa/Casablanca',
        localDate: '2026-01-15',
      },
    ];
    fixture.payments = [
      {
        payment: {
          id: paymentId,
          organizationId,
          membershipPeriodId: periodId,
          amountMinor: 35000n,
          currency: 'MAD',
          method: 'cash',
          receivedAt: new Date('2026-01-15T10:00:00.000Z'),
          recordedAt: new Date('2026-01-15T10:00:00.000Z'),
          recordedByAuthUserId: authUserId,
          collectedSiteId: siteId,
          backdateReason: null,
        },
        siteId,
        memberId,
        membershipId,
        state: 'unpaid',
        reversal: null,
      },
    ];
    const { app, harness } = await financialApp({ fixture });
    try {
      await request(app.getHttpServer())
        .post('/payments')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .set('Idempotency-Key', 'cash-pin-contract-key-01')
        .send({ periodId, amountMinor: '35000' })
        .expect(201)
        .expect((response) => {
          expect(response.body).toMatchObject({ id: expect.stringMatching(/^[0-9a-f-]{36}$/i) });
        });
      expect(harness.writes.some((write) => write.sql?.includes('app.payments'))).toBe(true);
      expect(harness.writes.some((write) => write.sql?.includes('staff_cash_pins'))).toBe(false);
    } finally {
      await app.close();
    }
  });
});
