import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import type { DatabaseService } from '../src/database/database.service.js';
import { MembersController } from '../src/members/members.controller.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { RegisterAndCollectService } from '../src/members/register-and-collect.service.js';
import {
  customerFixture,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, atlasOne, atlasTwo, atlasOwner, atlasManager, revokedManager } = customerFixture;
const users: Record<string, string> = { owner: atlasOwner, manager: atlasManager, revoked: revokedManager };

let harness: CustomerPostgresHarness;
let database: DatabaseService;
let app: INestApplication;

const post = (token: string, body: unknown) => request(app.getHttpServer()).post('/members')
  .set('Authorization', `Bearer ${token}`).set('X-Organization-Id', atlas).send(body as object);

const member = (siteId: string, lastName: string) => ({
  siteId, firstName: 'Gate', lastName, phone: null, email: null, status: 'active',
});

async function membersNamed(lastName: string): Promise<number> {
  const [row] = await harness.admin<{ count: number }[]>`
    SELECT count(*)::int AS count FROM app.customers WHERE last_name = ${lastName}`;
  return row?.count ?? -1;
}

async function setGate(state: 'change_required' | 'revoked') {
  const issued = new Date(Date.now() - 60_000);
  await harness.admin`INSERT INTO private.credential_gates
    (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, revoked_at)
    VALUES (${atlasOwner}, 1, ${state}, ${atlas}, ${issued}, ${new Date(issued.getTime() + 72 * 3_600_000)},
      ${issued}, ${state === 'revoked' ? new Date() : null})`;
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  database = harness.database;
  const gate = new CredentialGateService(database);
  const module = await Test.createTestingModule({
    controllers: [MembersController],
    providers: [
      SupabaseJwtGuard,
      {
        provide: SupabaseJwtService,
        useValue: {
          verify: async (token: string) => {
            const userId = users[token];
            if (!userId) throw new Error('Invalid synthetic JWT');
            return { id: userId };
          },
        },
      },
      { provide: CredentialGateService, useValue: gate },
      { provide: MembersReadService, useValue: new MembersReadService(database, RbacRolloutState.disabled(), gate) },
      { provide: MembersWriteService, useValue: new MembersWriteService(database) },
      { provide: RegisterAndCollectService, useValue: new RegisterAndCollectService(database) },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180_000);

afterEach(async () => {
  vi.restoreAllMocks();
  await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
});

afterAll(async () => {
  await app?.close();
  await harness?.close();
});

describe('customer writes check the credential gate inside their own transaction', () => {
  it('creates and edits a member with one write transaction and no separate gate read', async () => {
    const reads = vi.spyOn(database, 'withIdentity');
    const writes = vi.spyOn(database, 'withIdentityWrite');
    const created = await post('owner', member(atlasOne, 'SingleWrite')).expect(201);
    expect(reads).not.toHaveBeenCalled();
    expect(writes).toHaveBeenCalledOnce();

    writes.mockClear();
    await request(app.getHttpServer()).patch(`/members/${created.body.id}`)
      .set('Authorization', 'Bearer owner').set('X-Organization-Id', atlas)
      .send({ lastName: 'SingleWriteEdited' }).expect(200);
    expect(reads).not.toHaveBeenCalled();
    expect(writes).toHaveBeenCalledOnce();
  });

  it.each([
    ['change_required', 403, 'FORBIDDEN'],
    ['revoked', 403, 'FORBIDDEN'],
  ] as const)('answers a %s gate before validating malformed input', async (state, status, code) => {
    await setGate(state);
    const malformed = await post('owner', { siteId: 'not-a-uuid', unexpected: true });
    expect(malformed.status).toBe(status);
    expect(malformed.body).toMatchObject({ code });
    const wellFormed = await post('owner', member(atlasOne, `Gated${state}`));
    expect(wellFormed.status).toBe(status);
    expect(wellFormed.body).toEqual(malformed.body);
    expect(await membersNamed(`Gated${state}`)).toBe(0);
  });

  it('answers 503 instead of 400 when the gate cannot be read for malformed input', async () => {
    vi.spyOn(database, 'withIdentity').mockRejectedValue(new Error('pool exhausted'));
    vi.spyOn(database, 'withIdentityWrite').mockRejectedValue(new Error('pool exhausted'));
    const malformed = await post('owner', { siteId: 'not-a-uuid' });
    expect(malformed.status).toBe(503);
    expect(malformed.body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    const wellFormed = await post('owner', member(atlasOne, 'Unavailable'));
    expect(wellFormed.status).toBe(503);
    expect(wellFormed.body).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(await membersNamed('Unavailable')).toBe(0);
  });

  it('keeps validation errors for an allowed identity and denies revoked or unassigned staff without writing', async () => {
    await post('owner', { siteId: 'not-a-uuid' }).expect(400);
    await post('revoked', member(atlasOne, 'RevokedStaff')).expect(403);
    await post('manager', member(atlasTwo, 'UnassignedSite')).expect(403);
    expect(await membersNamed('RevokedStaff')).toBe(0);
    expect(await membersNamed('UnassignedSite')).toBe(0);
  });

  it('sees a gate set while the identity is already signed in on the very next write', async () => {
    await post('owner', member(atlasOne, 'BeforeGate')).expect(201);
    await setGate('change_required');
    await post('owner', member(atlasOne, 'AfterGate')).expect(403);
    expect(await membersNamed('AfterGate')).toBe(0);
  });
});
