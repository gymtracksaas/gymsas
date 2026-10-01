import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { OrganizationsRepository } from '../src/organizations/organizations.repository.js';
import { SitesRepository } from '../src/sites/sites.repository.js';

describe('metadata CRUD routes (e2e)', () => {
  const userId = '00000000-0000-4000-8000-000000000010';
  const orgId = '00000000-0000-4000-8000-000000000020';
  const siteId = '00000000-0000-4000-8000-000000000030';
  const org = { id: orgId, name: 'Atlas', slug: 'atlas', timezone: 'Africa/Casablanca' };
  const site = { id: siteId, organizationId: orgId, name: 'Rabat', timezone: 'Africa/Casablanca' };
  let app: INestApplication;
  let admin = true;

  beforeEach(async () => {
    admin = true;
    const database = {
      withIdentity: vi.fn((_userId, work) => work({ execute: vi.fn().mockImplementation(() => admin ? [{ one: 1 }] : []) })),
      withIdentityWrite: vi.fn((_userId, work) => work({})),
      checkReadiness: vi.fn(),
    };
    const organizations = {
      create: vi.fn().mockResolvedValue(org),
      findAll: vi.fn().mockResolvedValue([org]),
      findById: vi.fn().mockResolvedValue(org),
      update: vi.fn().mockResolvedValue(org),
      slugExists: vi.fn().mockResolvedValue(false),
    };
    const sites = {
      create: vi.fn().mockResolvedValue(site),
      findAllByOrganization: vi.fn().mockResolvedValue([site]),
      findById: vi.fn().mockResolvedValue(site),
      update: vi.fn().mockResolvedValue(site),
    };
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DatabaseService).useValue(database)
      .overrideProvider(OrganizationsRepository).useValue(organizations)
      .overrideProvider(SitesRepository).useValue(sites)
      .compile();
    app = module.createNestApplication();
    vi.spyOn(app.get(SupabaseJwtService), 'verify').mockResolvedValue({ id: userId });
    await app.init();
  });

  afterEach(async () => { await app.close(); });

  it('exposes all eight authenticated CRUD routes without delete', async () => {
    const server = app.getHttpServer();
    const auth = { Authorization: 'Bearer synthetic-token' };
    await request(server).post('/organizations').set(auth).send({ name: 'Atlas', slug: 'atlas' }).expect(201);
    await request(server).get('/organizations').set(auth).expect(200).expect([org]);
    await request(server).get(`/organizations/${orgId}`).set(auth).expect(200).expect(org);
    await request(server).patch(`/organizations/${orgId}`).set(auth).send({ name: 'Atlas' }).expect(200);
    await request(server).post(`/organizations/${orgId}/sites`).set(auth).send({ name: 'Rabat' }).expect(201);
    await request(server).get(`/organizations/${orgId}/sites`).set(auth).expect(200).expect([site]);
    await request(server).get(`/organizations/${orgId}/sites/${siteId}`).set(auth).expect(200).expect(site);
    await request(server).patch(`/organizations/${orgId}/sites/${siteId}`).set(auth).send({ name: 'Rabat' }).expect(200);
    await request(server).delete(`/organizations/${orgId}`).set(auth).expect(404);
  });

  it('requires authentication and checks current admin eligibility for writes', async () => {
    const server = app.getHttpServer();
    await request(server).get('/organizations').expect(401);
    await request(server).post('/organizations').send({ name: 'Atlas', slug: 'atlas' }).expect(401);
    admin = false;
    await request(server).post('/organizations').set('Authorization', 'Bearer synthetic-token')
      .send({ name: 'Atlas', slug: 'atlas' }).expect(403);
    await request(server).get('/organizations').set('Authorization', 'Bearer synthetic-token').expect(200);
  });

  it('rejects immutable fields through HTTP', async () => {
    const server = app.getHttpServer();
    await request(server).patch(`/organizations/${orgId}`)
      .set('Authorization', 'Bearer synthetic-token').send({ status: 'active' }).expect(400);
    await request(server).patch(`/organizations/${orgId}/sites/${siteId}`)
      .set('Authorization', 'Bearer synthetic-token').send({ organizationId: userId }).expect(400);
  });
});
