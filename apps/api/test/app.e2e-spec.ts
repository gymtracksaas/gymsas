import { Test, TestingModule } from '@nestjs/testing';
import {
  Controller,
  Get,
  INestApplication,
  UseGuards,
} from '@nestjs/common';
import request from 'supertest';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { allowAllCredentialGate } from './support/credential-gate-test-double.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { MeService } from '../src/me/me.service.js';
import { PlatformAdminGuard } from '../src/platform-admin/platform-admin.guard.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { AppModule } from './../src/app.module.js';
import { DatabaseService } from './../src/database/database.service.js';

@UseGuards(SupabaseJwtGuard, PlatformAdminGuard)
@Controller('test/platform-admin')
class ProtectedPlatformAdminTestController {
  @Get()
  read() {
    return { allowed: true };
  }
}

describe('AppController (e2e)', () => {
  let app: INestApplication;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(DatabaseService)
      .useValue({
        checkReadiness: vi.fn().mockResolvedValue({
          connection: 'available',
          runtimeRoleMatchesSessionUser: true,
          runtimeRoleBypassesRls: false,
          organizationsRlsActive: true,
          runtimeRoleIsExpected: true,
          runtimeRoleIsSuperuser: false,
          runtimeRoleOwnsBusinessTables: false,
          businessTablesRlsActive: true,
          credentialGateSchemaReady: true,
<<<<<<< HEAD
          roleEditSchemaReady: true,
          staffCreationSchemaReady: true,
=======
          assignmentEditSchemaReady: true,
>>>>>>> b325d0f (feat(gym-89): preview and confirm employee role and site reassignment)
        }),
      })
      .overrideProvider(CredentialGateService)
      .useValue(allowAllCredentialGate)
      .compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('GymSaaS API');
  });

  it('/health (GET)', () => {
    return request(app.getHttpServer())
      .get('/health')
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('/v1/me/context uses verified identity and remains private/no-store', async () => {
    const identity = { id: '00000000-0000-4000-8000-000000000010' };
    vi.spyOn(app.get(SupabaseJwtService), 'verify').mockResolvedValue(identity);
    const context = vi
      .spyOn(app.get(MeService), 'getContext')
      .mockResolvedValue({
        user: identity,
        organizations: [],
        platformAdmin: true,
      });
    await request(app.getHttpServer())
      .get('/v1/me/context')
      .set('Authorization', 'Bearer synthetic-test-token')
      .query({
        userId: 'untrusted',
        role: 'owner',
        organizationId: 'untrusted',
      })
      .expect(200)
      .expect('Cache-Control', 'private, no-store')
      .expect({ user: identity, organizations: [], platformAdmin: true });
    expect(context).toHaveBeenCalledWith(identity);
    await request(app.getHttpServer()).get('/v1/me/context').expect(401);
  });

  it('/health/database reports connection, role, RLS, and credential schema checks', () => {
    return request(app.getHttpServer())
      .get('/health/database')
      .expect(200)
      .expect({
        status: 'ok',
        checks: {
          connection: 'available',
          runtimeRoleMatchesSessionUser: true,
          runtimeRoleBypassesRls: false,
          organizationsRlsActive: true,
          runtimeRoleIsExpected: true,
          runtimeRoleIsSuperuser: false,
          runtimeRoleOwnsBusinessTables: false,
          businessTablesRlsActive: true,
          credentialGateSchemaReady: true,
<<<<<<< HEAD
          roleEditSchemaReady: true,
          staffCreationSchemaReady: true,
=======
          assignmentEditSchemaReady: true,
>>>>>>> b325d0f (feat(gym-89): preview and confirm employee role and site reassignment)
        },
      });
  });

  it.each([
    { runtimeRoleMatchesSessionUser: false },
    { runtimeRoleBypassesRls: true },
    { runtimeRoleIsExpected: false },
    { runtimeRoleIsSuperuser: true },
    { runtimeRoleOwnsBusinessTables: true },
    { organizationsRlsActive: false },
    { businessTablesRlsActive: false },
    { credentialGateSchemaReady: false },
<<<<<<< HEAD
    { roleEditSchemaReady: false },
    { staffCreationSchemaReady: false },
=======
    { assignmentEditSchemaReady: false },
>>>>>>> b325d0f (feat(gym-89): preview and confirm employee role and site reassignment)
  ])('/health/database rejects unsafe readiness checks: %j', async (unsafe) => {
    const database = app.get(DatabaseService);
    vi.spyOn(database, 'checkReadiness').mockResolvedValue({
      connection: 'available',
      runtimeRoleMatchesSessionUser: true,
      runtimeRoleBypassesRls: false,
      organizationsRlsActive: true,
      runtimeRoleIsExpected: true,
      runtimeRoleIsSuperuser: false,
      runtimeRoleOwnsBusinessTables: false,
      businessTablesRlsActive: true,
      credentialGateSchemaReady: true,
<<<<<<< HEAD
      roleEditSchemaReady: true,
      staffCreationSchemaReady: true,
=======
      assignmentEditSchemaReady: true,
>>>>>>> b325d0f (feat(gym-89): preview and confirm employee role and site reassignment)
      ...unsafe,
    });

    await request(app.getHttpServer())
      .get('/health/database')
      .expect(503)
      .expect({
        error: 'Service Unavailable',
        message: 'Database is not ready',
        statusCode: 503,
      });
  });

  it('/health/database (GET) hides database connection errors', async () => {
    const database = app.get(DatabaseService);
    vi.spyOn(database, 'checkReadiness').mockRejectedValue(
      new Error('private connection detail'),
    );

    await request(app.getHttpServer())
      .get('/health/database')
      .expect(503)
      .expect({
        error: 'Service Unavailable',
        message: 'Database is not ready',
        statusCode: 503,
      });
  });

  afterEach(async () => {
    await app.close();
  });
});

describe('PlatformAdminGuard (e2e)', () => {
  let app: INestApplication;
  const eligibleUsers = new Set(['active-platform-admin']);
  const userForToken: Record<string, string> = {
    'non-admin-token': 'authenticated-non-admin',
    'owner-token': 'owner-only',
    'manager-token': 'manager-only',
    'platform-admin-token': 'active-platform-admin',
  };

  beforeEach(async () => {
    const moduleFixture = await Test.createTestingModule({
      controllers: [ProtectedPlatformAdminTestController],
      providers: [
        SupabaseJwtGuard,
        { provide: CredentialGateService, useValue: allowAllCredentialGate },
        PlatformAdminGuard,
        {
          provide: SupabaseJwtService,
          useValue: {
            verify: vi.fn((token: string) => {
              const id = userForToken[token];
              return id ? { id } : Promise.reject(new Error('invalid token'));
            }),
          },
        },
        {
          provide: DatabaseService,
          useValue: {
            withIdentity: vi.fn((_id, work) => work({})),
          },
        },
        {
          provide: PlatformAdminService,
          useValue: {
            isEligible: vi.fn(async (_tx: unknown, userId: string) =>
              eligibleUsers.has(userId),
            ),
          },
        },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it.each([
    ['authenticated non-admin', 'non-admin-token'],
    ['Owner-only user', 'owner-token'],
    ['Manager-only user', 'manager-token'],
  ])('returns 403 for %s', async (_description, token) => {
    await request(app.getHttpServer())
      .get('/test/platform-admin')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
  });

  it('allows an active admin and denies the same still-valid JWT after revocation', async () => {
    const endpoint = () =>
      request(app.getHttpServer())
        .get('/test/platform-admin')
        .set('Authorization', 'Bearer platform-admin-token');

    await endpoint().expect(200).expect({ allowed: true });
    eligibleUsers.delete('active-platform-admin');
    await endpoint().expect(403);
  });

  afterEach(async () => {
    await app.close();
    eligibleUsers.add('active-platform-admin');
  });
});
