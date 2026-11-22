import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { AdminProvisioningService } from '../src/admin-provisioning/admin-provisioning.service.js';
import { AdminLifecycleService } from '../src/admin-lifecycle/admin-lifecycle.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { allowAllCredentialGate } from './support/credential-gate-test-double.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';

describe('Admin provisioning routes (e2e)', () => {
  let app: INestApplication;
  const tokens: Record<string, string> = {
    admin: 'platform-admin',
    owner: 'owner-only',
    manager: 'manager-only',
    user: 'ordinary-user',
    revokedAdmin: 'revoked-platform-admin',
  };
  const service = {
    listOrganizations: vi.fn().mockResolvedValue([]),
    listOrganizationSummaries: vi.fn().mockResolvedValue({ page: 1, hasMore: false, items: [] }),
    createOrganization: vi.fn().mockResolvedValue({ id: 'org' }),
    getOrganization: vi.fn().mockResolvedValue({ id: 'org' }),
    updateOrganization: vi.fn().mockResolvedValue({ id: 'org' }),
    listSites: vi.fn().mockResolvedValue([]),
    createSite: vi.fn().mockResolvedValue({ id: 'site' }),
    getSite: vi.fn().mockResolvedValue({ id: 'site' }),
    updateSite: vi.fn().mockResolvedValue({ id: 'site' }),
  };
  const lifecycleService = {
    getReadiness: vi.fn().mockResolvedValue({ siteCount: 1, activeOwnerCount: 1, ready: true, missing: [] }),
    activate: vi.fn().mockResolvedValue({ id: 'org', status: 'active' }),
    suspend: vi.fn().mockResolvedValue({ id: 'org', status: 'suspended' }),
  };

  beforeEach(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DatabaseService)
      .useValue({
        checkReadiness: vi.fn(),
        withIdentity: vi.fn((_id: string, work: (tx: object) => unknown) =>
          work({}),
        ),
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
      .overrideProvider(AdminProvisioningService)
      .useValue(service)
      .overrideProvider(AdminLifecycleService)
      .useValue(lifecycleService)
      .compile();
    app = module.createNestApplication();
    await app.init();
  });

  it('protects Admin provisioning and lifecycle routes with verified identity and live Platform Admin eligibility', async () => {
    const cases: Array<[string, string, unknown?]> = [
      ['get', '/v1/admin/organizations'],
      ['get', '/v1/admin/organizations/summary'],
      ['post', '/v1/admin/organizations', { name: 'A', slug: 'a' }],
      ['get', '/v1/admin/organizations/org'],
      ['patch', '/v1/admin/organizations/org', { name: 'B' }],
      ['get', '/v1/admin/organizations/org/sites'],
      ['post', '/v1/admin/organizations/org/sites', { name: 'Site' }],
      ['get', '/v1/admin/organizations/org/sites/site'],
      ['patch', '/v1/admin/organizations/org/sites/site', { name: 'Site 2' }],
      ['get', '/v1/admin/organizations/org/readiness'],
      ['post', '/v1/admin/organizations/org/activate'],
      ['post', '/v1/admin/organizations/org/suspend'],
    ];
    for (const [method, path, body] of cases) {
      const unauth = request(app.getHttpServer())[method as 'get'](path);
      await unauth.expect(401);
      for (const role of ['owner', 'manager', 'user', 'revokedAdmin']) {
        const denied = request(app.getHttpServer())
          [method as 'get'](path)
          .set('Authorization', `Bearer ${role}`);
        if (body) denied.send(body);
        await denied.expect(403);
      }
      const allowed = request(app.getHttpServer())
        [method as 'get'](path)
        .set('Authorization', 'Bearer admin');
      if (body) allowed.send(body);
      await allowed
        .expect((response) => expect([200, 201]).toContain(response.status))
        .expect('Cache-Control', 'private, no-store');
    }
  });

  it('passes directory filters from the URL to the summary service', async () => {
    await request(app.getHttpServer())
      .get('/v1/admin/organizations/summary')
      .query({ page: '2', query: 'Rabat & Co', status: 'active' })
      .set('Authorization', 'Bearer admin')
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(service.listOrganizationSummaries).toHaveBeenLastCalledWith(
      'platform-admin',
      {
        page: '2',
        query: 'Rabat & Co',
        status: 'active',
      },
    );
  });

  afterEach(async () => app.close());
});
