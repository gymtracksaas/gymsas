import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import sharp from 'sharp';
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
let png: Buffer;
const stored = new ProfilePhotoStorageService(new ConfigService({
  SUPABASE_URL: 'https://project.example.test', SUPABASE_SECRET_KEY: 'sb_secret_synthetic',
}));

type StorageFailure = 'upload' | 'delete' | 'list';
const objects = new Map<string, { bytes: Uint8Array<ArrayBuffer>; createdAt: string }>();
const requests: string[] = [];
let failure: StorageFailure | undefined;
let afterUpload: (() => Promise<void>) | undefined;
let afterDelete: (() => Promise<void>) | undefined;
let beforeRead: (() => Promise<void>) | undefined;

async function storageFetch(url: URL, init: RequestInit): Promise<Response> {
  const path = url.pathname.replace('/storage/v1/object/', '');
  const key = path.replace('gymtrack-profile-photos/', '');
  const body = typeof init.body === 'string' ? JSON.parse(init.body) as { prefix: string; prefixes: string[] } : undefined;
  if (path.startsWith('list/')) {
    requests.push('list');
    if (failure === 'list') return new Response(null, { status: 500 });
    const prefix = `${body?.prefix}/`;
    return Response.json([...objects].filter(([name]) => name.startsWith(prefix))
      .map(([name, object]) => ({ name: name.slice(prefix.length), created_at: object.createdAt })));
  }
  if (init.method === 'DELETE') {
    requests.push('delete');
    if (failure === 'delete') return new Response(null, { status: 500 });
    for (const name of body?.prefixes ?? []) objects.delete(name);
    const hook = afterDelete;
    afterDelete = undefined;
    await hook?.();
    return Response.json([]);
  }
  if (init.method === 'POST') {
    requests.push('upload');
    if (failure === 'upload' || !(init.body instanceof Uint8Array)) return new Response(null, { status: 500 });
    objects.set(key, { bytes: new Uint8Array(init.body), createdAt: new Date().toISOString() });
    const hook = afterUpload;
    afterUpload = undefined;
    await hook?.();
    return Response.json({});
  }
  requests.push('read');
  const hook = beforeRead;
  beforeRead = undefined;
  await hook?.();
  const object = objects.get(key);
  return object
    ? new Response(object.bytes, { headers: { 'content-type': 'image/webp' } })
    : Response.json({ statusCode: '404', error: 'not_found', message: 'Object not found' }, { status: 400 });
}

const users: Record<string, string> = {
  owner: atlasOwner, manager: atlasManager, platform: platformOnly, revoked: revokedManager,
};

let harness: CustomerPostgresHarness | undefined;
let app: INestApplication;

beforeAll(async () => {
  vi.stubGlobal('fetch', storageFetch);
  png = await sharp({ create: { width: 512, height: 512, channels: 3, background: '#2f7d5b' } }).png().toBuffer();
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
  vi.unstubAllGlobals();
  if (app) await app.close();
  if (harness) await harness.close();
});

beforeEach(async () => {
  objects.clear();
  failure = undefined;
  afterUpload = undefined;
  afterDelete = undefined;
  beforeRead = undefined;
  await admin()`UPDATE app.customers SET photo_version = NULL`;
  await admin()`DELETE FROM private.account_photos`;
  requests.length = 0;
});

function admin() {
  if (!harness) throw new Error('PostgreSQL harness is unavailable');
  return harness.admin;
}

const member = `/profile-photos/members/${id(50)}`;
const otherSiteMember = `/profile-photos/members/${id(51)}`;
const me = '/profile-photos/me';

type Method = 'get' | 'put' | 'delete';
const call = (token: string, method: Method, path: string, organizationId = atlas) =>
  request(app.getHttpServer())[method](path).set('Authorization', `Bearer ${token}`).set('X-Organization-Id', organizationId);
const upload = (token: string, path = member, bytes = png) =>
  call(token, 'put', path).set('Content-Type', 'image/png').send(bytes);

async function uploaded(token: string, path = member): Promise<string> {
  const response = await upload(token, path);
  expect(response.status).toBe(200);
  const { photoVersion } = response.body as { photoVersion: string };
  requests.length = 0;
  return photoVersion;
}

const memberVersion = async () => (await admin()`SELECT photo_version FROM app.customers WHERE id = ${id(50)}`)[0]?.photo_version as string | null;
const setOrganization = async (status: 'active' | 'suspended') => {
  await admin()`UPDATE app.organizations SET status = ${status} WHERE id = ${atlas}`;
};
const memberObject = (version: string) => `members/${atlas}/${id(50)}/${version}.webp`;

describe('private profile photos with restricted database authorization', () => {
  it('stores one small WebP version and revalidates it without reading storage', async () => {
    const version = await uploaded('manager');
    expect([...objects.keys()]).toEqual([memberObject(version)]);
    expect(await sharp(objects.get(memberObject(version))?.bytes).metadata()).toMatchObject({ format: 'webp', width: 256, height: 256 });
    const first = await call('manager', 'get', member);
    expect(first.status).toBe(200);
    expect(first.headers).toMatchObject({ etag: `"${version}"`, 'cache-control': 'private, no-cache', 'content-type': 'image/webp', 'x-content-type-options': 'nosniff' });
    expect(requests).toEqual(['read']);
    const unchanged = await call('manager', 'get', member).set('If-None-Match', `"${version}"`);
    expect(unchanged.status).toBe(304);
    expect(unchanged.headers).toMatchObject({ etag: `"${version}"`, 'cache-control': 'private, no-cache' });
    expect(requests).toEqual(['read']);
  });

  it('authorizes every read, including one that presents a valid version', async () => {
    const version = await uploaded('owner');
    const cached = `"${version}"`;
    expect((await call('manager', 'get', member, rif).set('If-None-Match', cached)).status).toBe(403);
    expect((await call('revoked', 'get', member).set('If-None-Match', cached)).status).toBe(403);
    expect((await call('manager', 'get', otherSiteMember).set('If-None-Match', cached)).status).toBe(404);
    expect((await call('platform', 'get', me).set('If-None-Match', cached)).status).toBe(404);
    expect(requests).toEqual([]);
  });

  it('answers a missing photo without a storage request', async () => {
    for (const path of [member, me]) {
      expect((await call('owner', 'get', path)).status).toBe(404);
      expect((await call('owner', 'delete', path)).status).toBe(204);
    }
    expect(requests).toEqual([]);
  });

  it('shows a staff account photo to an Owner of the same organization only', async () => {
    const version = await uploaded('manager', me);
    const [row] = await admin()`SELECT id FROM app.staff_memberships WHERE organization_id = ${atlas} AND auth_user_id = ${atlasManager}`;
    const path = `/profile-photos/staff/${row?.id as string}`;
    const shown = await call('owner', 'get', path);
    expect(shown.status).toBe(200);
    expect(shown.headers.etag).toBe(`"${version}"`);
    requests.length = 0;
    expect((await call('manager', 'get', path)).status).toBe(403);
    expect((await call('owner', 'get', path, rif)).status).toBe(403);
    expect(requests).toEqual([]);
  });

  it('lets an account without a gym manage only its own photo', async () => {
    const version = await uploaded('platform', me);
    expect([...objects.keys()]).toEqual([`users/${platformOnly}/${version}.webp`]);
    expect((await call('owner', 'get', me)).status).toBe(404);
    expect((await call('platform', 'delete', me)).status).toBe(204);
    expect(objects.size).toBe(0);
    expect((await call('platform', 'get', me)).status).toBe(404);
  });

  it('rejects unusable images and unauthorized writes before storage', async () => {
    expect((await upload('owner', member, Buffer.from('not an image'))).status).toBe(400);
    expect((await upload('owner', member, Buffer.concat([png.subarray(0, 40), Buffer.alloc(20)]))).status).toBe(400);
    expect((await upload('owner', member, Buffer.alloc(1_048_577))).status).toBe(413);
    expect((await upload('manager', otherSiteMember)).status).toBe(404);
    expect((await upload('revoked')).status).toBe(403);
    expect(requests).toEqual([]);
    expect(await memberVersion()).toBeNull();
  });

  it('replaces the version and removes the previous object', async () => {
    const first = await uploaded('owner');
    const second = await uploaded('owner');
    expect(second).not.toBe(first);
    expect([...objects.keys()]).toEqual([memberObject(second)]);
    expect((await call('owner', 'get', member).set('If-None-Match', `"${first}"`)).headers.etag).toBe(`"${second}"`);
  });

  it('keeps the current photo when the upload or deletion fails', async () => {
    const version = await uploaded('owner');
    failure = 'upload';
    expect((await upload('owner')).status).toBe(503);
    failure = 'delete';
    expect((await call('owner', 'delete', member)).status).toBe(503);
    failure = undefined;
    expect(await memberVersion()).toBe(version);
    expect((await call('owner', 'get', member)).status).toBe(200);
  });

  it('saves the photo when cleanup fails and removes the leftover later', async () => {
    await uploaded('owner');
    failure = 'list';
    const second = await uploaded('owner');
    failure = undefined;
    expect(objects.size).toBe(2);
    expect(await memberVersion()).toBe(second);
    for (const object of objects.values()) object.createdAt = '2026-01-01T00:00:00.000Z';
    const third = await uploaded('owner');
    expect([...objects.keys()]).toEqual([memberObject(third)]);
  });

  it('discards the new object when access is lost during the upload', async () => {
    afterUpload = () => setOrganization('suspended');
    try {
      expect((await upload('owner')).status).toBe(409);
    } finally {
      await setOrganization('active');
    }
    expect(objects.size).toBe(0);
    expect(await memberVersion()).toBeNull();
  });

  it('keeps a readable current photo after concurrent replacements', async () => {
    for (const path of [member, me]) {
      const responses = await Promise.all([1, 2, 3].map(() => upload('owner', path)));
      expect(responses.map((response) => response.status)).toEqual([200, 200, 200]);
      expect((await call('owner', 'get', path)).status).toBe(200);
    }
    expect(objects.size).toBe(2);
  });

  it('clears a leftover version when a deletion is retried after its database step failed', async () => {
    const version = await uploaded('owner');
    afterDelete = () => setOrganization('suspended');
    try {
      expect((await call('owner', 'delete', member)).status).toBe(409);
    } finally {
      await setOrganization('active');
    }
    expect(objects.size).toBe(0);
    expect(await memberVersion()).toBe(version);
    expect((await call('owner', 'get', member)).status).toBe(404);
    expect((await call('owner', 'delete', member)).status).toBe(204);
    expect(await memberVersion()).toBeNull();
  });

  it('keeps a replacement saved while the previous photo is deleted', async () => {
    for (const path of [member, me]) {
      await uploaded('owner', path);
      let second = '';
      afterDelete = async () => { second = await uploaded('owner', path); };
      expect((await call('owner', 'delete', path)).status).toBe(204);
      expect((await call('owner', 'get', path)).headers.etag).toBe(`"${second}"`);
    }
  });

  it('answers a credential-gate refusal with the shared error shape before storage', async () => {
    const issued = new Date();
    await admin()`INSERT INTO private.credential_gates
      (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
      VALUES (${atlasManager}, 1, 'change_required', ${atlas}, ${issued}, ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued})`;
    try {
      for (const path of [member, me]) {
        for (const response of [await call('manager', 'get', path), await upload('manager', path), await call('manager', 'delete', path)]) {
          expect(response.status).toBe(403);
          expect(response.body).toEqual({ statusCode: 403, error: 'Forbidden', code: 'FORBIDDEN', message: 'Access denied' });
        }
      }
    } finally {
      await admin()`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasManager}`;
    }
    expect(requests).toEqual([]);
  });

  it('serves a replacement saved while the previous photo is read', async () => {
    const first = await uploaded('owner');
    let second = '';
    beforeRead = async () => { second = await uploaded('owner'); };
    const read = await call('owner', 'get', member);
    expect(read.status).toBe(200);
    expect(read.headers.etag).toBe(`"${second}"`);
    expect(second).not.toBe(first);
  });
});
