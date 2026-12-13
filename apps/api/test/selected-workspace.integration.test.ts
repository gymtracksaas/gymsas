import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { MeService } from '../src/me/me.service.js';
import { MembersController } from '../src/members/members.controller.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { RegisterAndCollectService } from '../src/members/register-and-collect.service.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas } = customerFixture;
let harness: CustomerPostgresHarness | undefined;
let database: DatabaseService;
let app: INestApplication;

const jwtUsers: Record<string, string> = {
  owner: id(11),
  manager: id(10),
  revokedManager: id(15),
  noStaff: id(19),
};

const api = (token: string, workspace: boolean, organizationId = atlas) => ({
  get: (path: string) => {
    const call = request(app.getHttpServer()).get(path)
      .set('Authorization', 'Bearer ' + token).set('X-Organization-Id', organizationId);
    return workspace ? call.set('x-gymtrack-workspace', 'selected') : call;
  },
  post: (path: string) => request(app.getHttpServer()).post(path)
    .set('Authorization', 'Bearer ' + token).set('X-Organization-Id', organizationId)
    .set('x-gymtrack-workspace', 'selected'),
});

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  database = harness.database;
  const gate = new CredentialGateService(database);
  const module = await Test.createTestingModule({
    controllers: [MembersController],
    providers: [
      SupabaseJwtGuard,
      { provide: SupabaseJwtService, useValue: { verify: async (token: string) => {
        const userId = jwtUsers[token];
        if (!userId) throw new Error('Invalid synthetic JWT');
        return { id: userId };
      } } },
      { provide: CredentialGateService, useValue: gate },
      { provide: RbacRolloutState, useValue: RbacRolloutState.disabled() },
      { provide: MembersReadService, useValue: new MembersReadService(database, RbacRolloutState.disabled(), gate) },
      { provide: MembersWriteService, useValue: new MembersWriteService(database) },
      { provide: RegisterAndCollectService, useValue: new RegisterAndCollectService(database) },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

describe('selected-workspace projection on customer reads', () => {
  it('keeps the existing body and headers when the projection is not requested', async () => {
    const plain = await api('owner', false).get('/members?limit=5&offset=0');
    expect(plain.status).toBe(200);
    expect(plain.headers['x-gymtrack-workspace']).toBeUndefined();
    expect(Array.isArray(plain.body.items)).toBe(true);
    expect(plain.body.workspace).toBeUndefined();
  });

  it.each(['owner', 'manager'])('wraps the same %s read with the workspace that /v1/me/context reports', async (token) => {
    const plain = await api(token, false).get('/members?limit=5&offset=0');
    const projected = await api(token, true).get('/members?limit=5&offset=0');
    expect(projected.status).toBe(200);
    expect(projected.headers['x-gymtrack-workspace']).toBe('selected');
    expect(projected.headers.vary).toMatch(/x-gymtrack-workspace/i);
    expect(projected.body.data).toEqual(plain.body);

    const context = await new MeService(new CredentialGateService(database)).getContext({ id: jwtUsers[token]! });
    const expected = context.organizations.find((organization) => organization.id === atlas);
    expect(projected.body.workspace).toEqual({
      user: { id: jwtUsers[token] },
      organization: expected,
      organizationCount: context.organizations.length,
      platformAdmin: context.platformAdmin,
    });
  });

  it('projects detail reads too', async () => {
    const list = await api('owner', false).get('/members?limit=1&offset=0');
    const memberId = list.body.items[0].id as string;
    const detail = await api('owner', true).get(`/members/${memberId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.id).toBe(memberId);
    expect(detail.body.workspace.organization.id).toBe(atlas);
  });

  it.each(['revokedManager', 'noStaff'])('denies %s without exposing a workspace', async (token) => {
    const denied = await api(token, true).get('/members?limit=5&offset=0');
    expect(denied.status).toBe(403);
    expect(denied.headers['x-gymtrack-workspace']).toBeUndefined();
    expect(denied.body.workspace).toBeUndefined();
  });

  it('never projects a workspace for an organization the caller does not belong to', async () => {
    const foreign = await api('owner', true, id(2)).get('/members?limit=5&offset=0');
    expect(foreign.status).toBe(403);
    expect(foreign.body.workspace).toBeUndefined();
  });

  it('ignores the projection on writes', async () => {
    const created = await api('owner', true).post('/members').send({ siteId: customerFixture.atlasOne, firstName: 'Ws', lastName: 'Write' });
    expect(created.status).toBe(201);
    expect(created.headers['x-gymtrack-workspace']).toBeUndefined();
    expect(created.body.workspace).toBeUndefined();
    expect(created.body.firstName).toBe('Ws');
  });
});
