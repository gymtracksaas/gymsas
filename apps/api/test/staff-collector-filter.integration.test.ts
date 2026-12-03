import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import { StaffController } from '../src/staff/staff.controller.js';
import { StaffReadService } from '../src/staff/staff-read.service.js';
import { StaffWriteService } from '../src/staff/staff-write.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import { seedCustomerScopeFixture } from './support/customer-test-fixtures.js';

const { atlas, rif } = customerFixture;
const jwtUsers: Record<string, string> = {
  owner: id(11),
  manager: id(12),
  platformOnly: id(14),
};
const verifyJwt = async (token: string) => {
  const userId = jwtUsers[token];
  if (!userId) throw new Error('Invalid synthetic JWT');
  return { id: userId };
};

let harness: CustomerPostgresHarness;
let app: INestApplication;

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  const module = await Test.createTestingModule({
    controllers: [StaffController],
    providers: [
      SupabaseJwtGuard,
      PlatformAdminService,
      { provide: DatabaseService, useValue: harness.database },
      realCredentialGateProvider(harness.database),
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: StaffReadService, useValue: new StaffReadService(harness.database) },
      { provide: StaffWriteService, useValue: new StaffWriteService(harness.database) },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

describe('staff directory authUserId filter', () => {
  it('returns only the matching staff member for an owner', async () => {
    const response = await request(app.getHttpServer())
      .get(`/staff?limit=10&offset=0&authUserId=${id(12)}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', atlas)
      .expect(200);
    expect(response.body.items.map((item: { authUserId: string }) => item.authUserId)).toEqual([id(12)]);
    expect(response.body.hasMore).toBe(false);
  });

  it('returns an empty page for a nonmatching UUID', async () => {
    const response = await request(app.getHttpServer())
      .get(`/staff?limit=10&offset=0&authUserId=${id(999)}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', atlas)
      .expect(200);
    expect(response.body.items).toEqual([]);
    expect(response.body.hasMore).toBe(false);
  });

  it('normalizes UUID casing for the filter', async () => {
    const response = await request(app.getHttpServer())
      .get(`/staff?limit=10&offset=0&authUserId=${id(12).toUpperCase()}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', atlas)
      .expect(200);
    expect(response.body.items.map((item: { authUserId: string }) => item.authUserId)).toEqual([id(12)]);
  });

  it('rejects an invalid UUID filter', async () => {
    await request(app.getHttpServer())
      .get('/staff?limit=10&offset=0&authUserId=not-a-uuid')
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', atlas)
      .expect(400);
  });

  it('is denied for a manager', async () => {
    await request(app.getHttpServer())
      .get(`/staff?limit=10&offset=0&authUserId=${id(12)}`)
      .set('Authorization', 'Bearer manager')
      .set('X-Organization-Id', atlas)
      .expect(403);
  });

  it('is denied for another organization', async () => {
    await request(app.getHttpServer())
      .get(`/staff?limit=10&offset=0&authUserId=${id(12)}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', rif)
      .expect(403);
  });
});