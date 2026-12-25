import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { ProfilePhotoStorageService } from './profile-photo-storage.service.js';

const photo = { prefix: 'users/synthetic', version: 'current' };
const base = 'https://project.example.test/storage/v1/object';
const unavailable = new CustomerDomainError('SERVICE_UNAVAILABLE');

function connect(...responses: Response[]) {
  const send = vi.fn(async (_url: URL, _init: RequestInit) => {
    const response = responses.shift();
    if (!response) throw new Error('Unexpected storage request');
    return response;
  });
  vi.stubGlobal('fetch', send);
  const storage = new ProfilePhotoStorageService(new ConfigService({
    SUPABASE_URL: 'https://project.example.test', SUPABASE_SECRET_KEY: 'sb_secret_synthetic',
  }));
  return { send, storage };
}

afterEach(() => vi.unstubAllGlobals());

describe('private photo storage', () => {
  it('uploads a new immutable version with the server secret', async () => {
    const { send, storage } = connect(Response.json({}));
    await storage.write(photo, Buffer.from('webp'));
    const [url, init] = send.mock.calls[0] ?? [];
    const headers = new Headers(init?.headers);
    expect(url?.href).toBe(`${base}/gymtrack-profile-photos/users/synthetic/current.webp`);
    expect(init?.method).toBe('POST');
    expect(headers.get('apikey')).toBe('sb_secret_synthetic');
    expect(headers.get('authorization')).toBeNull();
    expect(headers.get('x-upsert')).toBe('false');
    expect(headers.get('content-type')).toBe('image/webp');
  });

  it.each([
    [404, { code: 'NoSuchKey', message: 'Object not found' }],
    [400, { statusCode: '404', error: 'not_found', message: 'Object not found' }],
  ])('recognizes a missing object answered with HTTP %i', async (status, body) => {
    await expect(connect(Response.json(body, { status })).storage.read(photo)).resolves.toBeNull();
  });

  it('never reports a missing bucket, a bad object or a provider failure as a missing photo', async () => {
    const failures = [
      Response.json({ statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' }, { status: 400 }),
      Response.json({ code: 'NoSuchBucket' }, { status: 404 }),
      new Response(null, { status: 500 }),
      new Response('text', { headers: { 'content-type': 'text/html' } }),
      new Response(new Uint8Array(50_001), { headers: { 'content-type': 'image/webp' } }),
    ];
    for (const failure of failures) await expect(connect(failure).storage.read(photo)).rejects.toEqual(unavailable);
    const unconfigured = new ProfilePhotoStorageService(new ConfigService({ SUPABASE_URL: 'https://project.example.test' }));
    await expect(unconfigured.read(photo)).rejects.toEqual(unavailable);
  });

  it('removes the replaced and abandoned versions but keeps the current and recent uploads', async () => {
    const recent = new Date().toISOString();
    const { send, storage } = connect(Response.json([
      { name: 'current.webp', created_at: '2026-01-01T00:00:00.000Z' },
      { name: 'replaced.webp', created_at: recent },
      { name: 'concurrent.webp', created_at: recent },
      { name: 'abandoned.webp', created_at: '2026-01-01T00:00:00.000Z' },
    ]), Response.json([]));
    await storage.removeStale(photo.prefix, 'current', 'replaced');
    expect(send.mock.calls.map(([url]) => url.href)).toEqual([`${base}/list/gymtrack-profile-photos`, `${base}/gymtrack-profile-photos`]);
    expect(send.mock.calls[1]?.[1]).toMatchObject({
      method: 'DELETE',
      body: JSON.stringify({ prefixes: ['users/synthetic/replaced.webp', 'users/synthetic/abandoned.webp'] }),
    });
  });
});
