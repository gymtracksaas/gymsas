import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { OwnerOnboardingModule } from '../src/owner-onboarding/owner-onboarding.module.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import {
  CredentialGateService,
  type CredentialGateDecision,
} from '../src/auth/credential-gate.service.js';

// Real feature module, controller, service, validation and guard. Only the
// external identity verifier/database are doubled; PostgreSQL owns state proof.
describe('Owner first-site module HTTP', () => {
  let app: INestApplication;
  let result: object;
  let decision: CredentialGateDecision;
  beforeEach(async () => {
    result = {
      state: 'completed',
      siteId: '00000000-0000-4000-8000-000000000080',
    };
    decision = { kind: 'allow' };
    const module = await Test.createTestingModule({
      imports: [DatabaseModule, OwnerOnboardingModule],
    })
      .overrideProvider(DatabaseService)
      .useValue({
        withIdentityWrite: async (_id: string, work: (tx: object) => unknown) =>
          work({ execute: async () => [{ result }] }),
      })
      .overrideProvider(SupabaseJwtService)
      .useValue({
        verify: async () => ({
          id: '00000000-0000-4000-8000-000000000001',
          issuedAt: 100,
          credentialGeneration: 1,
        }),
      })
      .overrideProvider(CredentialGateService)
      .useValue({ evaluate: async () => decision, read: async () => null })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterEach(async () => app.close());
  const path = '/owner/onboarding/first-site';
  it('creates through the wired module and returns a private completed outcome', async () => {
    const response = await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer test')
      .send({ name: 'Atlas' })
      .expect(201);
    expect(response.body).toEqual({
      state: 'completed',
      siteId: '00000000-0000-4000-8000-000000000080',
    });
    expect(response.headers['cache-control']).toBe('private, no-store');
  });
  it.each([
    { name: '' },
    { name: 'Atlas', timezone: 'Mars/Olympus' },
    { name: 'Atlas', organizationId: 'foreign' },
    { name: 'Atlas', role: 'owner' },
  ])('rejects invalid or tenant-bearing input %j', async (body) => {
    const response = await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer test')
      .send(body)
      .expect(400);
    expect(response.body.statusCode).toBe(400);
  });
  it('maps database timezone validation to a safe client error', async () => {
    result = { state: 'invalid' };
    const response = await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer test')
      .send({ name: 'Atlas', timezone: 'Europe/Paris' })
      .expect(400);
    expect(response.body.message).toBe('Invalid first site');
  });
  it('requires authentication and maps a live authorization denial', async () => {
    expect(
      (await request(app.getHttpServer()).get(path).expect(401)).body
        .statusCode,
    ).toBe(401);
    result = { state: 'denied' };
    expect(
      (
        await request(app.getHttpServer())
          .post(path)
          .set('Authorization', 'Bearer test')
          .send({ name: 'Atlas' })
          .expect(403)
      ).body.message,
    ).toBe('First-site onboarding is not available');
  });
  it.each([
    'PASSWORD_CHANGE_REQUIRED',
    'PASSWORD_CHANGE_EXPIRED',
    'CREDENTIAL_REVOKED',
    'SESSION_INVALIDATED',
  ] as const)('retains the %s gate', async (code) => {
    const status = code === 'SESSION_INVALIDATED' ? 401 : 403;
    decision = { kind: 'deny', code, status };
    const response = await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer test')
      .send({ name: 'Atlas' })
      .expect(status);
    expect(response.body.code).toBe(code);
  });
  it('shows remaining hold and refuses mutation', async () => {
    result = { state: 'blocked', reason: 'hold' };
    expect(
      (
        await request(app.getHttpServer())
          .get(path)
          .set('Authorization', 'Bearer test')
          .expect(200)
      ).body,
    ).toEqual({ state: 'blocked', reason: 'hold' });
    expect(
      (
        await request(app.getHttpServer())
          .post(path)
          .set('Authorization', 'Bearer test')
          .send({ name: 'Atlas' })
          .expect(409)
      ).body.code,
    ).toBe('FIRST_SITE_BLOCKED');
  });
});
