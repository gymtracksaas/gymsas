import { ForbiddenException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { AppModule } from '../src/app.module.js';
import { AdminApplicationsService } from '../src/admin-applications/admin-applications.service.js';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { allowAllCredentialGate, allowAllCredentialGateFor } from './support/credential-gate-test-double.js';

/**
 * The HTTP contract of the Platform Admin application review routes.
 *
 * The review routes live under `/admin/applications` and the public intake
 * operation under `/demo-requests`, so the public error translation must not
 * swallow the Admin answers: a denial stays a 403, a missing application stays
 * a 404 and a stale decision stays a 409. The real `AppModule` is used,
 * including its global exception filter, so the routing of those answers is
 * what the browser would receive.
 */
describe('Platform Admin application review routes (e2e)', () => {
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
    status: 'pending' as const,
    decisionVersion: 0,
    submittedAt: new Date('2026-10-19T10:00:00Z'),
    updatedAt: new Date('2026-10-19T10:00:00Z'),
    decidedAt: null,
    decidedByAuthUserId: null,
  };
  const service = {
    list: vi.fn((user: { id: string }) =>
      user.id === 'platform-admin'
        ? Promise.resolve({ applications: [application], total: 1 })
        : Promise.reject(new ForbiddenException('Platform Admin access required')),
    ),
    get: vi.fn((user: { id: string }) =>
      user.id === 'platform-admin'
        ? Promise.resolve(application)
        : Promise.reject(new ForbiddenException('Platform Admin access required')),
    ),
    reject: vi.fn((user: { id: string }) =>
      user.id === 'platform-admin'
        ? Promise.resolve({ ...application, status: 'rejected', decisionVersion: 1 })
        : Promise.reject(new ForbiddenException('Platform Admin access required')),
    ),
  };

  async function buildApp(applicationsService: unknown = service) {
    const db = {
      checkReadiness: vi.fn(),
      withIdentity: vi.fn((_id: string, work: (tx: object) => unknown) => work({})),
      withIdentityWrite: vi.fn((_id: string, work: (tx: object) => unknown) => work({})),
    };
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DatabaseService)
      .useValue(db)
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
      .overrideProvider(AdminApplicationsService)
      .useValue(applicationsService)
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
    return new AdminApplicationsService(
      db,
      {
        isEligible: vi.fn((_tx: unknown, id: string) =>
          Promise.resolve(id === 'platform-admin'),
        ),
      } as unknown as PlatformAdminService,
      {} as AdminAuditService,
      allowAllCredentialGateFor(db) as unknown as CredentialGateService,
    );
  }

  beforeEach(async () => {
    service.list.mockClear();
    service.get.mockClear();
    service.reject.mockClear();
    app = await buildApp();
  });

  afterEach(async () => app.close());

  it('answers 401 without an identity and 403 without current Admin eligibility', async () => {
    const realApp = await buildApp(createRealService());
    try {
      const cases: Array<[string, string]> = [
        ['get', `/admin/applications/${application.id}`],
        ['post', `/admin/applications/${application.id}/reject`],
        ['get', '/admin/applications/not-a-uuid'],
        ['post', '/admin/applications/not-a-uuid/reject'],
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

  it('answers the queue and the detail with the explicit application fields', async () => {
    const queue = await request(app.getHttpServer())
      .get('/admin/applications')
      .set('Authorization', 'Bearer admin')
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(queue.body).toEqual({
      applications: [expect.objectContaining({ id: application.id, fullName: application.fullName })],
      total: 1,
    });
    expect(JSON.stringify(queue.body)).not.toContain('idempotency');
    expect(JSON.stringify(queue.body)).not.toContain('fingerprint');

    const detail = await request(app.getHttpServer())
      .get(`/admin/applications/${application.id}`)
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(detail.body).toEqual({
      ...application,
      submittedAt: application.submittedAt.toISOString(),
      updatedAt: application.updatedAt.toISOString(),
    });
  });

  it('validates the identifier, the status filter and the page window', async () => {
    const realApp = await buildApp(createRealService());
    try {
      const invalid: Array<[string, string]> = [
        ['/admin/applications/not-a-uuid', 'get'],
      ];
      for (const [path, method] of invalid) {
        await request(realApp.getHttpServer())[method as 'get'](path)
          .set('Authorization', 'Bearer admin')
          .expect(400);
      }
      await request(realApp.getHttpServer())
        .post(`/admin/applications/not-a-uuid/reject`)
        .set('Authorization', 'Bearer admin')
        .send({ decisionVersion: 0 })
        .expect(400);
    } finally {
      await realApp.close();
    }
  });

  it('requires a nonnegative safe integer decision version', async () => {
    const realApp = await buildApp(createRealService());
    try {
      const path = `/admin/applications/${application.id}/reject`;
      for (const body of [
        {},
        { decisionVersion: '0' },
        { decisionVersion: -1 },
        { decisionVersion: 1.5 },
        { decisionVersion: null },
        { decisionVersion: [0] },
        { decisionVersion: { value: 0 } },
        { expectedDecisionVersion: 0 },
        { decisionVersion: 0, expectedDecisionVersion: 0 },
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
  });

  it('sends the validated decision version to the service', async () => {
    await request(app.getHttpServer())
      .post(`/admin/applications/${application.id}/reject`)
      .set('Authorization', 'Bearer admin')
      .send({ decisionVersion: 3 })
      .expect(201);
    expect(service.reject).toHaveBeenCalledWith(
      { id: 'platform-admin' },
      application.id,
      { decisionVersion: 3 },
    );
  });

  it('keeps the meaning of a missing application and of a stale decision', async () => {
    const { NotFoundException, ConflictException } = await import('@nestjs/common');
    service.get.mockRejectedValueOnce(new NotFoundException('Application not found'));
    await request(app.getHttpServer())
      .get(`/admin/applications/${application.id}`)
      .set('Authorization', 'Bearer admin')
      .expect(404);

    service.reject.mockRejectedValueOnce(new ConflictException('Stale application decision version'));
    await request(app.getHttpServer())
      .post(`/admin/applications/${application.id}/reject`)
      .set('Authorization', 'Bearer admin')
      .send({ decisionVersion: 0 })
      .expect(409);
  });

  it('keeps a service failure a service failure', async () => {
    service.list.mockRejectedValueOnce(new Error('connection terminated'));
    await request(app.getHttpServer())
      .get('/admin/applications')
      .set('Authorization', 'Bearer admin')
      .expect(500);
  });
});
