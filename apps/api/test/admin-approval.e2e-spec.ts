import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module.js';
import { AdminApprovalService } from '../src/admin-approval/admin-approval.service.js';
import { approvalConflict } from '../src/admin-approval/admin-approval.errors.js';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { AuthAdminService } from '../src/auth-admin/auth-admin.service.js';
import { CredentialIssuanceService } from '../src/credentials/credential-issuance.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { allowAllCredentialGate, allowAllCredentialGateFor } from './support/credential-gate-test-double.js';

/**
 * The HTTP contract of the Platform Admin approval routes (GYM-78).
 *
 * The real `AppModule` is used, including its global exception filter, so the
 * routing of the answers is what the browser receives. The service is the
 * only stub: the database and the provider are never contacted.
 */
describe('Platform Admin approval routes (e2e)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {
    admin: 'platform-admin',
    owner: 'owner-only',
    manager: 'manager-only',
    user: 'ordinary-user',
    revokedAdmin: 'revoked-platform-admin',
  };
  const application = {
    id: '2b1f0f0a-1c2d-4e3f-8a9b-0c1d2e3f4a5b',
    fullName: 'Salma El Amrani',
    email: 'salma@example.ma',
    phone: '+212612345678',
    gymName: 'Atlas Gym',
    status: 'approved' as const,
    decisionVersion: 1,
    submittedAt: new Date('2026-10-19T10:00:00Z'),
    updatedAt: new Date('2026-10-19T10:00:00Z'),
    decidedAt: new Date('2026-10-20T09:00:00Z'),
    decidedByAuthUserId: 'platform-admin',
  };
  const provisioning = {
    operationId: '7c3d1a90-1f2e-4a5b-8c9d-0e1f2a3b4c5d',
    status: 'finalized' as const,
    stage: 'finalized' as const,
    attempt: 1,
    fence: 1,
    leaseExpiresAt: null,
    organizationId: '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d',
    ownerCreated: true,
    siteCount: 0,
    failureCode: null,
    updatedAt: new Date('2026-10-20T09:00:01Z'),
  };
  const view = { application, provisioning };
  const service = {
    approve: vi.fn((user: { id: string }) =>
      user.id === 'platform-admin'
        ? Promise.resolve(view)
        : Promise.reject(new ForbiddenException('Platform Admin access required')),
    ),
    getProvisioning: vi.fn((user: { id: string }) =>
      user.id === 'platform-admin'
        ? Promise.resolve(view)
        : Promise.reject(new ForbiddenException('Platform Admin access required')),
    ),
    retryProvisioning: vi.fn((user: { id: string }) =>
      user.id === 'platform-admin'
        ? Promise.resolve(view)
        : Promise.reject(new ForbiddenException('Platform Admin access required')),
    ),
  };

  async function buildApp(approvalService: unknown = service) {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DatabaseService)
      .useValue({
        checkReadiness: vi.fn(),
        withIdentity: vi.fn((_id: string, work: (tx: object) => unknown) => work({})),
        withIdentityWrite: vi.fn((_id: string, work: (tx: object) => unknown) => work({})),
      })
      .overrideProvider(CredentialGateService)
      .useValue(allowAllCredentialGate)
      .overrideProvider(PlatformAdminService)
      .useValue({
        isEligible: vi.fn((_tx: unknown, id: string) =>
          Promise.resolve(id === 'platform-admin'),
        ),
      })
      .overrideProvider(SupabaseJwtService)
      .useValue({
        verify: vi.fn((token: string) =>
          tokens[token]
            ? Promise.resolve({ id: tokens[token] })
            : Promise.reject(new Error('invalid token')),
        ),
      })
      .overrideProvider(AdminApprovalService)
      .useValue(approvalService)
      .compile();
    const created = module.createNestApplication();
    await created.init();
    return created;
  }

  function createRealService() {
    const db = {
      withIdentity: vi.fn((_id: string, work: (tx: object) => unknown) => work({})),
      withIdentityWrite: vi.fn((_id: string, work: (tx: object) => unknown) => work({})),
    } as unknown as DatabaseService;
    return new AdminApprovalService(
      db,
      {
        isEligible: vi.fn((_tx: unknown, id: string) =>
          Promise.resolve(id === 'platform-admin'),
        ),
      } as unknown as PlatformAdminService,
      {} as AdminAuditService,
      { isConfigured: vi.fn(() => true) } as unknown as AuthAdminService,
      {} as CredentialIssuanceService,
      allowAllCredentialGateFor(db) as unknown as CredentialGateService,
    );
  }

  beforeEach(async () => {
    service.approve.mockClear();
    service.getProvisioning.mockClear();
    service.retryProvisioning.mockClear();
    app = await buildApp();
  });

  afterEach(async () => app.close());

  it('answers 401 without an identity and 403 without current Admin eligibility', async () => {
    const realApp = await buildApp(createRealService());
    try {
      const cases: Array<[string, string]> = [
        ['post', `/admin/applications/${application.id}/approve`],
        ['get', `/admin/applications/${application.id}/provisioning`],
        ['post', `/admin/applications/${application.id}/provisioning/retry`],
        ['post', '/admin/applications/not-a-uuid/approve'],
      ];
      for (const [method, path] of cases) {
        await request(realApp.getHttpServer())[method as 'get'](path).expect(401);
        for (const role of ['owner', 'manager', 'user', 'revokedAdmin']) {
          await request(realApp.getHttpServer())[method as 'get'](path)
            .set('Authorization', `Bearer ${role}`)
            .send(method === 'post' ? { decisionVersion: 0 } : undefined)
            .expect(403);
        }
      }
    } finally {
      await realApp.close();
    }
  });

  it('accepts exactly one decision version and sends the validated value', async () => {
    const realApp = await buildApp(createRealService());
    const path = `/admin/applications/${application.id}/approve`;
    try {
      for (const body of [
        {},
        { decisionVersion: '0' },
        { decisionVersion: -1 },
        { decisionVersion: 1.5 },
        { decisionVersion: null },
        { decisionVersion: [0] },
        { expectedDecisionVersion: 0 },
        { decisionVersion: 0, expectedDecisionVersion: 0 },
        { decisionVersion: 0, organizationId: '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d' },
        { decisionVersion: 0, role: 'owner' },
      ]) {
        await request(realApp.getHttpServer())
          .post(path)
          .set('Authorization', 'Bearer admin')
          .send(body)
          .expect(400);
      }
    } finally {
      await realApp.close();
    }

    await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer admin')
      .send({ decisionVersion: 3 })
      .expect(201);
    expect(service.approve).toHaveBeenCalledWith(
      { id: 'platform-admin' },
      application.id,
      { decisionVersion: 3 },
    );
  });

  it('rejects a malformed application identifier', async () => {
    const realApp = await buildApp(createRealService());
    try {
      await request(realApp.getHttpServer())
        .post('/admin/applications/not-a-uuid/approve')
        .set('Authorization', 'Bearer admin')
        .send({ decisionVersion: 0 })
        .expect(400);
      await request(realApp.getHttpServer())
        .get('/admin/applications/not-a-uuid/provisioning')
        .set('Authorization', 'Bearer admin')
        .expect(400);
    } finally {
      await realApp.close();
    }
  });

  it('answers the approval with the recorded application and provisioning state', async () => {
    const response = await request(app.getHttpServer())
      .post(`/admin/applications/${application.id}/approve`)
      .set('Authorization', 'Bearer admin')
      .send({ decisionVersion: 1 })
      .expect(201);
    expect(response.body).toEqual({
      application: {
        ...application,
        submittedAt: application.submittedAt.toISOString(),
        updatedAt: application.updatedAt.toISOString(),
        decidedAt: application.decidedAt.toISOString(),
      },
      provisioning: {
        ...provisioning,
        leaseExpiresAt: null,
        updatedAt: provisioning.updatedAt.toISOString(),
      },
    });
  });

  it('never carries a receipt column, a credential or a principal id', async () => {
    const response = await request(app.getHttpServer())
      .get(`/admin/applications/${application.id}/provisioning`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    const body = JSON.stringify(response.body);
    expect(body).not.toContain('idempotency');
    expect(body).not.toContain('fingerprint');
    expect(body).not.toContain('password');
    expect(body).not.toContain('credential');
    expect(body).not.toContain('token');
    expect(body).not.toContain('authUserId');
    expect(body).not.toContain('membershipId');
    expect(body).not.toContain('reservedPrincipalId');
  });

  it('keeps a missing application and a stale decision apart', async () => {
    const { NotFoundException } = await import('@nestjs/common');
    service.approve.mockRejectedValueOnce(new NotFoundException('Application not found'));
    await request(app.getHttpServer())
      .post(`/admin/applications/${application.id}/approve`)
      .set('Authorization', 'Bearer admin')
      .send({ decisionVersion: 0 })
      .expect(404);

    service.approve.mockRejectedValueOnce(approvalConflict('APPLICATION_DECISION_STALE'));
    const stale = await request(app.getHttpServer())
      .post(`/admin/applications/${application.id}/approve`)
      .set('Authorization', 'Bearer admin')
      .send({ decisionVersion: 0 })
      .expect(409);
    expect(stale.body.code).toBe('APPLICATION_DECISION_STALE');
  });

  it('carries the sanitized code of every approval conflict', async () => {
    const codes = [
      'APPLICATION_DECISION_STALE',
      'APPLICATION_ALREADY_DECIDED',
      'APPROVAL_IN_PROGRESS',
      'APPROVAL_RECONCILIATION_REQUIRED',
      'APPROVAL_HELD',
    ] as const;
    for (const code of codes) {
      service.retryProvisioning.mockRejectedValueOnce(approvalConflict(code));
      const response = await request(app.getHttpServer())
        .post(`/admin/applications/${application.id}/provisioning/retry`)
        .set('Authorization', 'Bearer admin')
        .expect(409);
      expect(response.body.code).toBe(code);
      expect(response.body.statusCode).toBe(409);
    }
  });

  it('keeps a service failure a service failure', async () => {
    service.approve.mockRejectedValueOnce(new Error('connection terminated'));
    await request(app.getHttpServer())
      .post(`/admin/applications/${application.id}/approve`)
      .set('Authorization', 'Bearer admin')
      .send({ decisionVersion: 0 })
      .expect(500);
  });
});
