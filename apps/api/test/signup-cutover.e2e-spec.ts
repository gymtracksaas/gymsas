import { type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { OwnerInvitationsModule } from '../src/owner-invitations/owner-invitations.module.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';

// Real controllers, services, guards and module imports; only external adapters stubbed.
describe('signup cutover module wiring', () => {
  let app: INestApplication;
  let eligible = true;
  const execute = vi.fn(async () => [{ eligible }]);
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        OwnerInvitationsModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue({
        db: {
          transaction: async (work: (tx: unknown) => unknown) =>
            work({ execute }),
        },
        withIdentity: async (_id: string, work: (tx: unknown) => unknown) =>
          work({ execute }),
        withAnonymousRead: async (work: (tx: unknown) => unknown) =>
          work({ execute }),
      })
      .overrideProvider(SupabaseJwtService)
      .useValue({
        verify: async () => ({ id: '00000000-0000-4000-8000-000000000001' }),
      })
      .overrideProvider(CredentialGateService)
      .useValue({
        evaluate: async () => ({ kind: 'allow' }),
        withAllowedIdentityRead: async (
          _user: { id: string },
          work: (tx: unknown) => unknown,
        ) => work({ execute }),
      })
      .overrideProvider(PlatformAdminService)
      .useValue({ isEligible: async () => true })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => app?.close());
  it('refuses new issuance even for an authenticated Platform Admin', async () => {
    const result = await request(app.getHttpServer())
      .post(
        '/v1/admin/organizations/00000000-0000-4000-8000-000000000002/owner-invitations',
      )
      .set('Authorization', 'Bearer synthetic')
      .send({ email: 'owner@example.test' })
      .expect(410);
    expect(result.body.code).toBe('LEGACY_INVITATION_ISSUANCE_RETIRED');
    expect(result.body).not.toHaveProperty('token');
  });
  it('permits anonymous eligibility checks without creating identity or access', async () => {
    eligible = true;
    await request(app.getHttpServer())
      .post('/staff-invitations/account-eligibility')
      .send({ token: 'a'.repeat(43), email: ' OWNER@Example.Test ' })
      .expect(201)
      .expect({ eligible: true });
    eligible = false;
    await request(app.getHttpServer())
      .post('/staff-invitations/account-eligibility')
      .send({ token: 'b'.repeat(43), email: 'other@example.test' })
      .expect(201)
      .expect({ eligible: false });
  });
  it.each([
    {},
    { token: 'bad', email: 'owner@example.test' },
    { token: 'a'.repeat(43), email: 'bad' },
    {
      token: 'a'.repeat(43),
      email: 'owner@example.test',
      organizationId: 'forged',
    },
  ])('rejects malformed or entitlement-bearing input: %j', async (body) => {
    await request(app.getHttpServer())
      .post('/staff-invitations/account-eligibility')
      .send(body)
      .expect(400);
  });
});
