import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import { vi } from 'vitest';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { ProfilePhotosController } from '../src/profile-photos/profile-photos.controller.js';
import { ProfilePhotosService } from '../src/profile-photos/profile-photos.service.js';
import { ProfilePhotoStorageService } from '../src/profile-photos/profile-photo-storage.service.js';
import { customerFixture, id, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';

const { atlas, rif, atlasOwner, atlasManager, platformOnly, revokedManager } = customerFixture;
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9TWq0AAAAASUVORK5CYII=', 'base64');
const stored = new ProfilePhotoStorageService(new ConfigService({}));
const read = vi.spyOn(stored, 'read').mockResolvedValue({ bytes: png, type: 'image/png' });
const write = vi.spyOn(stored, 'write').mockResolvedValue(undefined);
const remove = vi.spyOn(stored, 'remove').mockResolvedValue(undefined);
const users: Record<string, string> = {
  owner: atlasOwner, manager: atlasManager, platform: platformOnly, revoked: revokedManager,
};

let harness: CustomerPostgresHarness | undefined;
let app: INestApplication;

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  const gate = new CredentialGateService(harness.database);
  const module = await Test.createTestingModule({
    controllers: [ProfilePhotosController],
    providers: [
      SupabaseJwtGuard,
      { provide: SupabaseJwtService, useValue: { verify: async (token: string) => {
        const userId = users[token];
        if (!userId) throw new Error('Invalid synthetic JWT');
        return { id: userId };
      } } },
      { provide: CredentialGateService, useValue: gate },
      { provide: ProfilePhotoStorageService, useValue: stored },
      { provide: ProfilePhotosService, useValue: new ProfilePhotosService(harness.database, stored, RbacRolloutState.disabled()) },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

beforeEach(() => {
  vi.clearAllMocks();
});

const api = (token: string, organizationId = atlas) => request(app.getHttpServer())
  .get(`/profile-photos/members/${id(50)}`).set('Authorization', `Bearer ${token}`)
  .set('X-Organization-Id', organizationId);

describe('private profile photos with restricted database authorization', () => {
  it('reads only a visible member and never calls storage for another organization or site', async () => {
    expect((await api('manager')).status).toBe(200);
    expect(read).toHaveBeenCalledWith(`members/${atlas}/${id(50)}/avatar`);
    vi.clearAllMocks();
    expect((await api('manager', rif)).status).toBe(403);
    expect((await request(app.getHttpServer()).get(`/profile-photos/members/${id(51)}`)
      .set('Authorization', 'Bearer manager').set('X-Organization-Id', atlas)).status).toBe(404);
    expect(read).not.toHaveBeenCalled();
  });

  it('denies revoked membership and manager staff directory access before touching storage', async () => {
    expect((await api('revoked')).status).toBe(403);
    expect((await request(app.getHttpServer()).get(`/profile-photos/staff/${id(32)}`)
      .set('Authorization', 'Bearer manager').set('X-Organization-Id', atlas)).status).toBe(403);
    expect(read).not.toHaveBeenCalled();
  });

  it('lets an authenticated account manage only its own photo', async () => {
    const own = await request(app.getHttpServer()).put('/profile-photos/me')
      .set('Authorization', 'Bearer platform').set('Content-Type', 'image/png').send(png);
    expect(own.status).toBe(204);
    expect(write).toHaveBeenCalledWith(`users/${platformOnly}/avatar`, { bytes: png, type: 'image/png' });
    expect((await request(app.getHttpServer()).delete('/profile-photos/me')
      .set('Authorization', 'Bearer platform')).status).toBe(204);
    expect(remove).toHaveBeenCalledWith(`users/${platformOnly}/avatar`);
  });

  it('rejects a spoofed image and an unauthorized member write before storage', async () => {
    const bad = await request(app.getHttpServer()).put(`/profile-photos/members/${id(50)}`)
      .set('Authorization', 'Bearer owner').set('X-Organization-Id', atlas)
      .set('Content-Type', 'image/png').send(Buffer.from('not an image'));
    expect(bad.status).toBe(400);
    const denied = await request(app.getHttpServer()).put(`/profile-photos/members/${id(51)}`)
      .set('Authorization', 'Bearer manager').set('X-Organization-Id', atlas)
      .set('Content-Type', 'image/png').send(png);
    expect(denied.status).toBe(404);
    expect(write).not.toHaveBeenCalled();
  });
});
