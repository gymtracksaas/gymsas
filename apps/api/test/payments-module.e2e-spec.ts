import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import {
  MembershipPeriodsController,
  PaymentsController,
} from '../src/payments/financial.controller.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { FinancialWriteService } from '../src/payments/financial-write.service.js';
import {
  financialHarness,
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

function customFixture(grantedPermissionKeys: string[]): FinancialFixture {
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
  };
}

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
    controllers: [MembershipPeriodsController, PaymentsController],
    providers: [
      SupabaseJwtGuard,
      { provide: SupabaseJwtService, useValue: { verify } },
      {
        provide: FinancialReadService,
        useValue: new FinancialReadService(harness.database, rollout),
      },
      {
        provide: FinancialWriteService,
        useValue: new FinancialWriteService(harness.database, rollout),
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
    const { app } = await financialApp({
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
    } finally {
      await app.close();
    }
  });

  it('denies a custom role that holds only periods.read on the receipt list', async () => {
    const { app } = await financialApp({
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
});
