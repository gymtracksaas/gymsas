import { Test } from '@nestjs/testing';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { allowAllCredentialGate, allowAllCredentialGateFor } from './support/credential-gate-test-double.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { ConfigModule } from '@nestjs/config';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { MembersModule } from '../src/members/members.module.js';
import { MembersController } from '../src/members/members.controller.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { RegisterAndCollectService } from '../src/members/register-and-collect.service.js';
import { MembershipDeadlinesModule } from '../src/membership-deadlines/membership-deadlines.module.js';
import { MembershipDeadlinesController } from '../src/membership-deadlines/membership-deadlines.controller.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { RenewalService } from '../src/membership-deadlines/renewal.service.js';
import {
  financialHarness,
  type FinancialFixture,
} from '../src/payments/financial-test-support.js';

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const siteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const originalId = '22222222-2222-4222-8222-222222222222';
const memberId = '11111111-1111-4111-8111-111111111111';
const planId = '66666666-6666-4666-8666-666666666666';
const authUserId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const validationBody = {
  statusCode: 400,
  error: 'Bad Request',
  code: 'VALIDATION_ERROR',
  message: 'Invalid request',
};

function ownerFixture(overrides: Partial<FinancialFixture> = {}): FinancialFixture {
  return {
    membership: { id: 'owner', authUserId, organizationId, role: 'owner', customRoleId: null },
    organizationId,
    organizationStatus: 'active',
    grantedPermissionKeys: [],
    siteIds: [],
    periods: [],
    payments: [],
    agreement: {
      id: originalId, organizationId, siteId, customerId: memberId, membershipPlanId: planId,
      startDate: '2020-01-01', endDate: '2020-02-01', priceMinor: 25000n, intervalMonths: 1,
      calendarRuleId: 'calendar_anniversary_v1', currency: 'MAD', status: 'active',
      createdAt: new Date('2020-01-01T00:00:00Z'), updatedAt: new Date('2020-01-01T00:00:00Z'),
    },
    memberStatus: 'active',
    previousCommand: null,
    insertedPeriod: null,
    failInsertTable: null,
    plans: [{ id: planId, organizationId, name: 'Mensuel', durationMonths: 1, price: '250.00', isActive: true }],
    siteRows: [{ id: siteId, organizationId, name: 'Atlas One', timezone: 'Africa/Casablanca' }],
    customerRows: [],
    ...overrides,
  };
}

async function contractApp(fixture: FinancialFixture) {
  const harness = financialHarness(fixture);
  const verify = vi.fn(async () => ({ id: authUserId }));
  const module = await Test.createTestingModule({
    controllers: [MembersController, MembershipDeadlinesController],
    providers: [
      SupabaseJwtGuard,
      { provide: CredentialGateService, useValue: allowAllCredentialGateFor(harness.database) },
      { provide: SupabaseJwtService, useValue: { verify } },
      { provide: DatabaseService, useValue: harness.database },
      { provide: RbacRolloutState, useValue: RbacRolloutState.disabled() },
      MembersReadService,
      MembersWriteService,
      RegisterAndCollectService,
      MembershipDeadlinesService,
      RenewalService,
    ],
  }).compile();
  const app = module.createNestApplication();
  await app.init();
  return { app, harness };
}

describe('issue 61 route contracts over HTTP', () => {
  it('rejects a missing Idempotency-Key on register-and-collect before any statement', async () => {
    const { app, harness } = await contractApp(ownerFixture());
    try {
      await request(app.getHttpServer())
        .post('/members/register-and-collect')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .send({ siteId, firstName: 'Salma', lastName: 'Bennis', planId })
        .expect(400)
        .expect(validationBody);
      expect(harness.writes).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('rejects an unknown register-and-collect body field with the validation contract', async () => {
    const { app, harness } = await contractApp(ownerFixture());
    try {
      await request(app.getHttpServer())
        .post('/members/register-and-collect')
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .set('Idempotency-Key', 'register-contract-key-0001')
        .send({ siteId, firstName: 'Salma', lastName: 'Bennis', planId, status: 'active' })
        .expect(400)
        .expect(validationBody);
      expect(harness.writes).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('requires the Idempotency-Key only when a renewal collects cash', async () => {
    const { app, harness } = await contractApp(ownerFixture());
    try {
      await request(app.getHttpServer())
        .post(`/membership-deadlines/${originalId}/renewal`)
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .send({ planId, startDate: '2020-02-02', endDate: '2020-03-01', price: '250.00', collectCash: true })
        .expect(400)
        .expect(validationBody);
      expect(harness.writes).toEqual([]);
    } finally {
      await app.close();
    }
  });

  it('returns the extended renewal options beside the legacy start and plans fields', async () => {
    const { app } = await contractApp(ownerFixture());
    try {
      const result = await request(app.getHttpServer())
        .get(`/membership-deadlines/${originalId}/renewal`)
        .set('Authorization', 'Bearer synthetic')
        .set('X-Organization-Id', organizationId)
        .expect(200);
      expect(Object.keys(result.body).sort()).toEqual([
        'contiguousStart', 'defaultStart', 'expiredOn', 'isLate', 'planId', 'plans', 'start', 'todayStart',
      ]);
      expect(result.body.isLate).toBe(true);
      expect(result.body.expiredOn).toBe('2020-02-01');
      expect(result.body.start).toBe(result.body.defaultStart);
      expect(result.body.contiguousStart).toBe('2020-02-02');
      expect(result.body.plans).toEqual([{
        id: planId, organizationId, name: 'Mensuel', durationMonths: 1, price: '250.00', isActive: true,
        quote: expect.objectContaining({ totalMinor: '25000' }), offers: [],
      }]);
    } finally {
      await app.close();
    }
  });
});

describe('MembersModule and MembershipDeadlinesModule wiring (issue 61)', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;

  afterEach(() => {
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
  });

  it('resolves the register-and-collect and renewal services with their rollout state', async () => {
    process.env.DATABASE_URL = 'postgresql://gymtrack_runtime@127.0.0.1:1/postgres';
    const module = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), DatabaseModule, MembersModule],
    }).compile();
    const app = module.createNestApplication();
    await app.init();
    try {
      expect(app.get(RegisterAndCollectService)).toBeInstanceOf(RegisterAndCollectService);
      expect(app.get(MembersController)).toBeInstanceOf(MembersController);
    } finally {
      await app.close();
    }
    const deadlines = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }), DatabaseModule, MembershipDeadlinesModule],
    }).compile();
    const deadlinesApp = deadlines.createNestApplication();
    await deadlinesApp.init();
    try {
      expect(deadlinesApp.get(RenewalService)).toBeInstanceOf(RenewalService);
      expect(deadlinesApp.get(MembershipDeadlinesController)).toBeInstanceOf(MembershipDeadlinesController);
      expect(deadlinesApp.get(RbacRolloutState)).toBeInstanceOf(RbacRolloutState);
    } finally {
      await deadlinesApp.close();
    }
  });

  it('keeps SupabaseJwtGuard constructible beside the new service', async () => {
    process.env.DATABASE_URL = 'postgresql://gymtrack_runtime@127.0.0.1:1/postgres';
    const module = await Test.createTestingModule({
      providers: [
        SupabaseJwtGuard,
        { provide: CredentialGateService, useValue: allowAllCredentialGate },
        { provide: SupabaseJwtService, useValue: { verify: async () => ({ id: authUserId }) } },
      ],
    }).compile();
    expect(module.get(SupabaseJwtGuard)).toBeInstanceOf(SupabaseJwtGuard);
  });
});
