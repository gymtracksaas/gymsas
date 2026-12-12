import { ForbiddenException, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { AdminProvisioningService } from '../src/admin-provisioning/admin-provisioning.service.js';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { AdminLifecycleService } from '../src/admin-lifecycle/admin-lifecycle.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { CredentialGateReadException, CredentialGateService } from '../src/auth/credential-gate.service.js';
import { allowAllCredentialGate, allowAllCredentialGateFor } from './support/credential-gate-test-double.js';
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
    listOrganizationSummaries: vi.fn(({ id: userId }: { id: string }, { page }: { page?: string }) =>
      userId === 'platform-admin'
        ? Promise.resolve({ page: Number(page ?? 1), hasMore: false, items: [] })
        : Promise.reject(new ForbiddenException('Platform Admin access required')),
    ),
    getOrganizationWorkspace: vi.fn(({ id: userId }: { id: string }) =>
      userId === 'platform-admin'
        ? Promise.resolve({
            organization: { id: 'org' },
            sites: [],
            readiness: {
              siteCount: 0,
              activeOwnerCount: 0,
              ready: false,
              missing: ['site_required', 'active_owner_required'],
            },
            invitations: [],
          })
        : Promise.reject(new ForbiddenException('Platform Admin access required')),
    ),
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

  async function buildApp(
    credentialGate: unknown,
    provisioning: unknown = service,
  ) {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DatabaseService)
      .useValue({
        checkReadiness: vi.fn(),
        withIdentity: vi.fn((_id: string, work: (tx: object) => unknown) =>
          work({}),
        ),
      })
      .overrideProvider(CredentialGateService)
      .useValue(credentialGate)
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
      .useValue(provisioning)
      .overrideProvider(AdminLifecycleService)
      .useValue(lifecycleService)
      .compile();
    const created = module.createNestApplication();
    await created.init();
    return created;
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    app = await buildApp(allowAllCredentialGate);
  });

  it('protects Admin provisioning and lifecycle routes with verified identity and live Platform Admin eligibility', async () => {
    const cases: Array<[string, string, unknown?]> = [
      ['get', '/v1/admin/organizations'],
      ['get', '/v1/admin/organizations/summary'],
      ['post', '/v1/admin/organizations', { name: 'A', slug: 'a' }],
      ['get', '/v1/admin/organizations/org'],
      ['get', '/v1/admin/organizations/org/workspace'],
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

  it('announces legacy list deprecation while preserving the array response', async () => {
    await request(app.getHttpServer())
      .get('/v1/admin/organizations')
      .set('Authorization', 'Bearer admin')
      .expect('Deprecation', '@1796428800')
      .expect(
        'Link',
        '<https://gitlab.com/trackgym101/gymsas/-/blob/develop/docs/api-notes.md#deprecated-admin-organization-list>; rel="deprecation"',
      )
      .expect('Cache-Control', 'private, no-store')
      .expect(200, []);
    expect(service.listOrganizations).toHaveBeenCalledExactlyOnceWith(
      'platform-admin',
    );
  });

  it('passes directory filters from the URL to the summary service', async () => {
    const response = await request(app.getHttpServer())
      .get('/v1/admin/organizations/summary')
      .query({ page: '2', query: 'Rabat & Co', status: 'active' })
      .set('Authorization', 'Bearer admin')
      .expect(200, { page: 2, hasMore: false, items: [] })
      .expect('Cache-Control', 'private, no-store');
    expect(response.headers).not.toHaveProperty('deprecation');
    expect(service.listOrganizationSummaries).toHaveBeenLastCalledWith(
      { id: 'platform-admin' },
      {
        page: '2',
        query: 'Rabat & Co',
        status: 'active',
      },
    );
  });

  it('returns the whole organization workspace from one Admin request', async () => {
    const response = await request(app.getHttpServer())
      .get('/v1/admin/organizations/org/workspace')
      .set('Authorization', 'Bearer admin')
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(response.body).toEqual({
      organization: { id: 'org' },
      sites: [],
      readiness: {
        siteCount: 0,
        activeOwnerCount: 0,
        ready: false,
        missing: ['site_required', 'active_owner_required'],
      },
      invitations: [],
    });
    expect(service.getOrganizationWorkspace).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: 'platform-admin' }),
      'org',
    );
  });

  it('authorizes the workspace before validating the organization identifier', async () => {
    const withIdentity = vi.fn(
      (_id: string, work: (tx: object) => unknown) => work({}),
    );
    const realService = (eligible: boolean) =>
      new AdminProvisioningService(
        { withIdentity } as unknown as DatabaseService,
        {} as AdminAuditService,
        {
          isEligible: vi.fn(async () => eligible),
        } as unknown as PlatformAdminService,
        allowAllCredentialGateFor({ withIdentity } as unknown as DatabaseService) as unknown as CredentialGateService,
      );
    const unauthorized = await buildApp(
      allowAllCredentialGate,
      realService(false),
    );
    const authorized = await buildApp(
      allowAllCredentialGate,
      realService(true),
    );
    try {
      const denied = await request(unauthorized.getHttpServer())
        .get('/v1/admin/organizations/not-a-uuid/workspace')
        .set('Authorization', 'Bearer owner')
        .expect(403);
      expect(denied.body.message).toBe('Platform Admin access required');
      await request(authorized.getHttpServer())
        .get('/v1/admin/organizations/not-a-uuid/workspace')
        .set('Authorization', 'Bearer admin')
        .expect(400);
    } finally {
      await unauthorized.close();
      await authorized.close();
    }
  });

  it('authorizes the summary before validating the page query', async () => {
    const withIdentity = vi.fn(
      (_id: string, work: (tx: object) => unknown) => work({ execute: async () => [{ allowed: true, organizationStatus: null }] }),
    );
    const realService = (eligible: boolean) =>
      new AdminProvisioningService(
        { withIdentity } as unknown as DatabaseService,
        {} as AdminAuditService,
        {
          isEligible: vi.fn(async () => eligible),
        } as unknown as PlatformAdminService,
      );
    const unauthorized = await buildApp(
      allowAllCredentialGate,
      realService(false),
    );
    const authorized = await buildApp(
      allowAllCredentialGate,
      realService(true),
    );
    try {
      const denied = await request(unauthorized.getHttpServer())
        .get('/v1/admin/organizations/summary')
        .query({ page: '0' })
        .set('Authorization', 'Bearer owner')
        .expect(403);
      expect(denied.body.message).toBe('Platform Admin access required');
      const invalid = await request(authorized.getHttpServer())
        .get('/v1/admin/organizations/summary')
        .query({ page: '0' })
        .set('Authorization', 'Bearer admin')
        .expect(400);
      expect(invalid.body.message).toBe('Invalid page');
    } finally {
      await unauthorized.close();
      await authorized.close();
    }
  });

  it('denies Admin organization reads at the credential gate before Admin authorization', async () => {
    const isEligible = vi.fn();
    const gate = {
      withAllowedIdentityRead: vi.fn(async () => {
        throw new CredentialGateReadException({ statusCode: 403, code: 'PASSWORD_CHANGE_REQUIRED' }, 403);
      }),
      evaluate: vi.fn(async () => ({
        kind: 'deny',
        status: 403,
        code: 'PASSWORD_CHANGE_REQUIRED',
      })),
    };
    const gated = await buildApp(gate, new AdminProvisioningService(
      {} as DatabaseService, {} as AdminAuditService,
      { isEligible } as unknown as PlatformAdminService, gate as unknown as CredentialGateService,
    ));
    try {
      for (const path of [
        '/v1/admin/organizations',
        '/v1/admin/organizations/summary',
        '/v1/admin/organizations/org/workspace',
      ]) {
        const response = await request(gated.getHttpServer())
          .get(path)
          .set('Authorization', 'Bearer admin')
          .expect(403);
        expect(response.body).toMatchObject({
          statusCode: 403,
          code: 'PASSWORD_CHANGE_REQUIRED',
        });
      }
      expect(gate.withAllowedIdentityRead).toHaveBeenCalledTimes(2);
      expect(isEligible).not.toHaveBeenCalled();
    } finally {
      await gated.close();
    }
  });

  afterEach(async () => app.close());
});
