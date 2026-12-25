import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { ProfilePhotoStorageService } from './profile-photo-storage.service.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9TWq0AAAAASUVORK5CYII=', 'base64');

afterEach(() => vi.unstubAllGlobals());

describe('private photo storage', () => {
  it('uses the server secret and a private bucket path to replace a bounded image', async () => {
    const send = vi.fn(async (_input: string | URL | Request, _init: RequestInit) => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', send);
    const storage = new ProfilePhotoStorageService(new ConfigService({
      SUPABASE_URL: 'https://project.example.test', SUPABASE_SECRET_KEY: 'sb_secret_synthetic',
    }));
    await storage.write('users/00000000-0000-4000-8000-000000000011/avatar', { bytes: png, type: 'image/png' });
    expect(send).toHaveBeenCalledTimes(1);
    const call = send.mock.calls[0];
    if (!call) throw new Error('Expected photo upload request');
    const [url, init] = call;
    const headers = new Headers(init.headers);
    expect(url instanceof URL ? url.href : url instanceof Request ? url.url : url).toBe('https://project.example.test/storage/v1/object/gymtrack-profile-photos/users/00000000-0000-4000-8000-000000000011/avatar');
    expect(init.method).toBe('POST');
    expect(headers.get('apikey')).toBe('sb_secret_synthetic');
    expect(headers.get('authorization')).toBeNull();
    expect(headers.get('x-upsert')).toBe('true');
  });

  it('fails closed when the secret is absent or the provider has no image', async () => {
    const unavailable = new ProfilePhotoStorageService(new ConfigService({ SUPABASE_URL: 'https://project.example.test' }));
    await expect(unavailable.read('users/synthetic/avatar')).rejects.toBeInstanceOf(CustomerDomainError);
    const send = vi.fn(async () => new Response(null, { status: 404 }));
    vi.stubGlobal('fetch', send);
    const storage = new ProfilePhotoStorageService(new ConfigService({
      SUPABASE_URL: 'https://project.example.test', SUPABASE_SECRET_KEY: 'sb_secret_synthetic',
    }));
    await expect(storage.read('users/synthetic/avatar')).rejects.toBeInstanceOf(CustomerDomainError);
  });
});
