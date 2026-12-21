import { ForbiddenException, GoneException } from '@nestjs/common';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { OwnerInvitationsController } from '../src/owner-invitations/owner-invitations.controller.js';
import { OwnerInvitationsService } from '../src/owner-invitations/owner-invitations.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { allowAllCredentialGate } from './support/credential-gate-test-double.js';

describe('Owner invitation routes (e2e)', () => {
  let app: INestApplication;
  const users: Record<string, string> = {
    admin: 'platform-admin',
    owner: 'owner-only',
    manager: 'manager-only',
    revoked: 'revoked-admin',
    ordinary: 'ordinary-user',
  };
  const service = {
    listPending: vi.fn((user: { id: string }) =>
      user.id === 'platform-admin'
        ? Promise.resolve([
            {
              id: '00000000-0000-4000-8000-000000000001',
              targetEmail: 'owner@example.com',
              targetRole: 'owner',
              expiresAt: '2026-10-05T00:00:00.000Z',
              createdAt: '2026-10-02T00:00:00.000Z',
            },
          ])
        : Promise.reject(new ForbiddenException('Platform Admin access required')),
    ),
    issueOrReplace: vi.fn((user: { id: string }) =>
      user.id === 'platform-admin'
        ? Promise.reject(new GoneException('Legacy issuance retired'))
        : Promise.reject(new ForbiddenException('Platform Admin access required')),
    ),
    revoke: vi.fn((user: { id: string }) =>
      user.id === 'platform-admin'
        ? Promise.resolve({
            id: '00000000-0000-4000-8000-000000000001',
            revokedAt: '2026-10-02T00:00:00.000Z',
          })
        : Promise.reject(new ForbiddenException('Platform Admin access required')),
    ),
  };

  beforeEach(async () => {
    const module = await Test.createTestingModule({
      controllers: [OwnerInvitationsController],
      providers: [
        {
          provide: OwnerInvitationsService,
          useValue: service,
        },
        {
          provide: DatabaseService,
          useValue: {
            withIdentity: vi.fn((_id: string, work: (tx: object) => unknown) =>
              work({}),
            ),
          },
        },
        { provide: CredentialGateService, useValue: allowAllCredentialGate },
        {
          provide: PlatformAdminService,
          useValue: {
            isEligible: vi.fn((_tx: unknown, id: string) =>
              Promise.resolve(id === 'platform-admin'),
            ),
          },
        },
        {
          provide: SupabaseJwtService,
          useValue: {
            verify: vi.fn((token: string) =>
              users[token]
                ? Promise.resolve({ id: users[token] })
                : Promise.reject(new Error('invalid token')),
            ),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  it('requires verified identity and current Platform Admin eligibility for all invitation routes', async () => {
    const cases: Array<[string, string, object?]> = [
      [
        'get',
        '/v1/admin/organizations/00000000-0000-4000-8000-000000000002/owner-invitations',
      ],
      [
        'post',
        '/v1/admin/organizations/00000000-0000-4000-8000-000000000002/owner-invitations',
        { email: 'owner@example.com' },
      ],
      [
        'post',
        '/v1/admin/owner-invitations/00000000-0000-4000-8000-000000000001/revoke',
      ],
    ];

    for (const [method, path, body] of cases) {
      await request(app.getHttpServer())[method as 'get'](path).expect(401);
      for (const token of ['owner', 'manager', 'ordinary', 'revoked']) {
        const denied = request(app.getHttpServer())
          [method as 'get'](path)
          .set('Authorization', `Bearer ${token}`);
        if (body) denied.send(body);
        await denied.expect(403);
      }
      const allowed = request(app.getHttpServer())
        [method as 'get'](path)
        .set('Authorization', 'Bearer admin');
      if (body) allowed.send(body);
      await allowed
        .expect(method === 'get' ? 200 : path.endsWith('/revoke') ? 201 : 410)
        .expect('Cache-Control', 'private, no-store');
    }
  });

  it('returns pending metadata without a token or digest field', async () => {
    const response = await request(app.getHttpServer())
      .get('/v1/admin/organizations/00000000-0000-4000-8000-000000000002/owner-invitations')
      .set('Authorization', 'Bearer admin')
      .expect(200);
    expect(response.body[0]).not.toHaveProperty('token');
    expect(response.body[0]).not.toHaveProperty('tokenHash');
    expect(response.body[0]).not.toHaveProperty('token_hash');
  });

  afterEach(async () => app.close());
});
