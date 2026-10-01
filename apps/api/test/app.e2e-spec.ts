import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { MeService } from '../src/me/me.service.js';
import { AppModule } from './../src/app.module.js';
import { DatabaseService } from './../src/database/database.service.js';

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
        }),
      })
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
      .mockResolvedValue({ user: identity, organizations: [] });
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
      .expect({ user: identity, organizations: [] });
    expect(context).toHaveBeenCalledWith(identity);
    await request(app.getHttpServer()).get('/v1/me/context').expect(401);
  });

  it('/health/database reports only connection, role, and RLS checks', () => {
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
