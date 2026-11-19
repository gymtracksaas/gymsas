import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { allowAllCredentialGate } from './support/credential-gate-test-double.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { OwnerInvitationAcceptanceController } from '../src/owner-invitations/owner-invitation-acceptance.controller.js';
import { OwnerInvitationAcceptanceService } from '../src/owner-invitations/owner-invitation-acceptance.service.js';

describe('Owner invitation acceptance routes (e2e)', () => {
  let app: INestApplication;
  const accountIds: Record<string, string> = {
    invitee: '00000000-0000-4000-8000-000000001101',
    wrongUser: '00000000-0000-4000-8000-000000001102',
    unconfirmed: '00000000-0000-4000-8000-000000001103',
  };
  const acceptance = {
    resolve: vi.fn().mockResolvedValue({
      organization: {
        id: '00000000-0000-4000-8000-000000000201',
        name: 'Invitation org',
        status: 'provisioning',
      },
      targetEmail: 'new.owner@example.test',
      targetRole: 'owner',
      expiresAt: '2026-10-06T12:00:00.000Z',
    }),
    accept: vi.fn().mockResolvedValue({
      organizationId: '00000000-0000-4000-8000-000000000201',
      membershipId: '00000000-0000-4000-8000-000000000301',
      role: 'owner',
    }),
  };

  beforeEach(async () => {
    acceptance.resolve.mockClear();
    acceptance.accept.mockClear();
    const module = await Test.createTestingModule({
      controllers: [OwnerInvitationAcceptanceController],
      providers: [
        SupabaseJwtGuard,
        { provide: CredentialGateService, useValue: allowAllCredentialGate },
        {
          provide: SupabaseJwtService,
          useValue: {
            verify: vi.fn((token: string) => accountIds[token]
              ? Promise.resolve({ id: accountIds[token] })
              : Promise.reject(new Error('invalid token'))),
          },
        },
        { provide: OwnerInvitationAcceptanceService, useValue: acceptance },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  it.each(['resolve', 'accept'] as const)('requires authentication and a body token for %s', async (action) => {
    const url = `/v1/staff-invitations/${action}`;
    await request(app.getHttpServer()).post(url).send({ token: 'a'.repeat(43) }).expect(401);

    await request(app.getHttpServer()).post(url)
      .set('Authorization', 'Bearer invitee').send({}).expect(400);
    await request(app.getHttpServer()).post(url)
      .set('Authorization', 'Bearer invitee').query({ token: 'a'.repeat(43) }).expect(400);
    await request(app.getHttpServer()).post(url)
      .set('Authorization', 'Bearer invitee')
      .send({ token: 'a'.repeat(43), email: 'untrusted@example.test' }).expect(400);
  });

  it('forwards only the verified JWT identity and body token, with private no-store responses', async () => {
    const token = 'A'.repeat(43);
    const resolved = await request(app.getHttpServer())
      .post('/v1/staff-invitations/resolve')
      .set('Authorization', 'bEaReR    invitee')
      .query({ token: 'query-token-must-be-ignored' })
      .send({ token })
      .expect(201)
      .expect('Cache-Control', 'private, no-store');
    expect(resolved.body).toMatchObject({
      organization: { id: '00000000-0000-4000-8000-000000000201', status: 'provisioning' },
      targetEmail: 'new.owner@example.test',
      targetRole: 'owner',
    });
    expect(JSON.stringify(resolved.body)).not.toContain(token);
    expect(resolved.body).not.toHaveProperty('tokenHash');
    expect(resolved.body).not.toHaveProperty('token_hash');
    expect(acceptance.resolve).toHaveBeenCalledWith(
      'invitee', accountIds.invitee, token,
    );

    const accepted = await request(app.getHttpServer())
      .post('/v1/staff-invitations/accept')
      .set('Authorization', 'Bearer invitee')
      .send({ token })
      .expect(201)
      .expect('Cache-Control', 'private, no-store');
    expect(accepted.body).toEqual({
      organizationId: '00000000-0000-4000-8000-000000000201',
      membershipId: '00000000-0000-4000-8000-000000000301',
      role: 'owner',
    });
    expect(JSON.stringify(accepted.body)).not.toContain(token);
    expect(accepted.body).not.toHaveProperty('tokenHash');
    expect(acceptance.accept).toHaveBeenCalledWith(
      'invitee', accountIds.invitee, token,
    );
  });

  afterEach(async () => app.close());
});
