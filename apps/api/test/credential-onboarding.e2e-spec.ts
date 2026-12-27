import {
  Controller,
  Get,
  type INestApplication,
  ServiceUnavailableException,
  UseGuards,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { CredentialGateExempt } from '../src/auth/credential-gate.decorator.js';
import type { CredentialGateDecision } from '../src/auth/credential-gate.service.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { CredentialOnboardingService } from '../src/credentials/credential-onboarding.service.js';
import { CredentialsController } from '../src/credentials/credentials.controller.js';

/**
 * The HTTP contract of the credential choke point and the two allowlisted
 * routes (GYM-79).
 *
 * The guard is the real one. The gate reader and the onboarding service are
 * doubles, so the suite proves default deny, the tiny allowlist, the answer
 * codes and the absence of secret material — not the database policy, which the
 * real-PostgreSQL integration suite owns.
 */

@UseGuards(SupabaseJwtGuard)
@Controller('test/business')
class BusinessController {
  @Get()
  read() {
    return { reached: true };
  }
}

@UseGuards(SupabaseJwtGuard)
@CredentialGateExempt()
@Controller('test/onboarding-only')
class AllowlistedController {
  @Get()
  read() {
    return { reached: true };
  }
}

const USER = { id: '00000000-0000-4000-8000-00000000a001' };

describe('the credential gate HTTP choke point (e2e)', () => {
  let app: INestApplication;
  const evaluate = vi.fn<() => Promise<CredentialGateDecision>>();
  const isSessionActive = vi.fn<() => Promise<boolean>>();

  beforeEach(async () => {
    evaluate.mockReset();
    evaluate.mockResolvedValue({ kind: 'allow' });
    isSessionActive.mockReset();
    isSessionActive.mockResolvedValue(true);
    const module = await Test.createTestingModule({
      controllers: [BusinessController, AllowlistedController],
      providers: [
        SupabaseJwtGuard,
        {
          provide: SupabaseJwtService,
          useValue: { verify: vi.fn(async () => USER) },
        },
        { provide: CredentialGateService, useValue: { evaluate, isSessionActive } },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterEach(async () => app.close());

  it('requires a verified token on every protected route', async () => {
    await request(app.getHttpServer()).get('/test/business').expect(401);
    await request(app.getHttpServer()).get('/test/onboarding-only').expect(401);
  });

  it('denies a gated identity on a business route and allows only the allowlist', async () => {
    evaluate.mockResolvedValue({
      kind: 'deny',
      status: 403,
      code: 'PASSWORD_CHANGE_REQUIRED',
    });

    const denied = await request(app.getHttpServer())
      .get('/test/business')
      .set('Authorization', 'Bearer synthetic')
      .expect(403);
    expect(denied.body).toMatchObject({
      statusCode: 403,
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    // Only the fixed envelope: no row detail, credential or provider text.
    expect(Object.keys(denied.body).sort((a, b) => a.localeCompare(b))).toEqual(['code', 'message', 'statusCode']);

    evaluate.mockClear();
    await request(app.getHttpServer())
      .get('/test/onboarding-only')
      .set('Authorization', 'Bearer synthetic')
      .expect(200);
    // An allowlisted route does not even read the gate.
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('refuses an expired session even on an allowlisted route', async () => {
    isSessionActive.mockResolvedValue(false);
    const answer = await request(app.getHttpServer())
      .get('/test/onboarding-only')
      .set('Authorization', 'Bearer synthetic')
      .expect(401);
    expect(answer.body.code).toBe('SESSION_INVALIDATED');
  });

  it('keeps expired and revoked gates closed with distinct safe codes', async () => {
    for (const code of ['PASSWORD_CHANGE_EXPIRED', 'CREDENTIAL_REVOKED'] as const) {
      evaluate.mockResolvedValue({ kind: 'deny', status: 403, code });
      const answer = await request(app.getHttpServer())
        .get('/test/business')
        .set('Authorization', 'Bearer synthetic')
        .expect(403);
      expect(answer.body.code).toBe(code);
    }
  });

  it('refuses a token cut off by a completed change with 401', async () => {
    evaluate.mockResolvedValue({
      kind: 'deny',
      status: 401,
      code: 'SESSION_INVALIDATED',
    });
    await request(app.getHttpServer())
      .get('/test/business')
      .set('Authorization', 'Bearer synthetic')
      .expect(401);
  });

  it('fails closed with 503 when the gate cannot be read', async () => {
    evaluate.mockRejectedValue(new Error('database down'));
    const answer = await request(app.getHttpServer())
      .get('/test/business')
      .set('Authorization', 'Bearer synthetic')
      .expect(503);
    expect(answer.body.code).toBe('CREDENTIAL_STATUS_UNAVAILABLE');
  });
});

describe('the credential onboarding routes (e2e)', () => {
  let app: INestApplication;
  const evaluate = vi.fn<() => Promise<CredentialGateDecision>>();
  const status = {
    credentialState: 'change_required',
    canChangePassword: true,
    nextStep: 'change_password',
    organizationStatus: 'provisioning',
    expiresAt: '2026-10-23T12:00:00.000Z',
  };
  const onboarding = {
    getStatus: vi.fn(async () => status),
    changePassword: vi.fn(async () => ({ changed: true, sessionValidAfter: 1_800_000_000 })),
    resumePasswordChange: vi.fn(async () => ({ changed: true, sessionValidAfter: 1_800_000_000 })),
  };

  beforeEach(async () => {
    evaluate.mockReset();
    evaluate.mockResolvedValue({ kind: 'allow' });
    onboarding.resumePasswordChange.mockReset();
    onboarding.resumePasswordChange.mockResolvedValue({ changed: true, sessionValidAfter: 1_800_000_000 });
    onboarding.getStatus.mockClear();
    onboarding.changePassword.mockClear();
    onboarding.changePassword.mockResolvedValue({ changed: true, sessionValidAfter: 1_800_000_000 });
    const module = await Test.createTestingModule({
      controllers: [CredentialsController],
      providers: [
        SupabaseJwtGuard,
        {
          provide: SupabaseJwtService,
          useValue: { verify: vi.fn(async () => USER) },
        },
        { provide: CredentialGateService, useValue: { evaluate, isSessionActive: async () => true } },
        { provide: CredentialOnboardingService, useValue: onboarding },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterEach(async () => app.close());

  it('serves the minimal onboarding status privately while gated', async () => {
    evaluate.mockResolvedValue({
      kind: 'deny',
      status: 403,
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    await request(app.getHttpServer())
      .get('/v1/me/onboarding')
      .set('Authorization', 'Bearer synthetic')
      .expect(200)
      .expect('Cache-Control', 'private, no-store')
      .expect(status);
    expect(onboarding.getStatus).toHaveBeenCalledWith(USER);
  });

  it('relays the change command with the caller token and no extra fields', async () => {
    evaluate.mockResolvedValue({
      kind: 'deny',
      status: 403,
      code: 'PASSWORD_CHANGE_REQUIRED',
    });
    await request(app.getHttpServer())
      .post('/v1/me/password-change')
      .set('Authorization', 'Bearer synthetic')
      .send({ newPassword: 'a-new-long-password' })
      .expect(201, { changed: true, sessionValidAfter: 1_800_000_000 });
    expect(onboarding.changePassword).toHaveBeenCalledWith(
      USER,
      'synthetic',
      { newPassword: 'a-new-long-password' },
    );
  });

  it('requires verified identity for resume and rejects supplied identity or mutation fields', async () => {
    await request(app.getHttpServer()).post('/v1/me/password-change/resume').send({}).expect(401);
    for (const body of [{ authUserId: USER.id }, { generation: 1 }, { mutationId: 'supplied' }, []]) {
      await request(app.getHttpServer()).post('/v1/me/password-change/resume')
        .set('Authorization', 'Bearer synthetic').send(body).expect(400);
    }
    expect(onboarding.resumePasswordChange).not.toHaveBeenCalled();
    await request(app.getHttpServer()).post('/v1/me/password-change/resume')
      .set('Authorization', 'Bearer synthetic').send({}).expect(201, { changed: true, sessionValidAfter: 1_800_000_000 })
      .expect('Cache-Control', 'private, no-store');
    expect(onboarding.resumePasswordChange).toHaveBeenCalledWith(USER);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it('maps an unconfirmed provider outcome to 503 without echoing the password', async () => {
    onboarding.changePassword.mockRejectedValue(
      new ServiceUnavailableException({
        statusCode: 503,
        code: 'PASSWORD_CHANGE_UNCONFIRMED',
        message: 'The password change could not be confirmed; try again',
      }),
    );
    const answer = await request(app.getHttpServer())
      .post('/v1/me/password-change')
      .set('Authorization', 'Bearer synthetic')
      .send({ newPassword: 'synthetic-secret-value' })
      .expect(503);
    expect(answer.body.code).toBe('PASSWORD_CHANGE_UNCONFIRMED');
    expect(JSON.stringify(answer.body)).not.toContain('synthetic-secret-value');
  });
});
