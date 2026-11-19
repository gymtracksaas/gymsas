import { ConfigService } from '@nestjs/config';
import { CurrentAuthAccountService } from './current-auth-account.service.js';

const userId = '00000000-0000-4000-8000-000000001101';

describe('CurrentAuthAccountService', () => {
  const config = new ConfigService({
    SUPABASE_URL: 'https://project.supabase.co',
    SUPABASE_PUBLISHABLE_KEY: 'public-test-key',
  });
  const service = new CurrentAuthAccountService(config);

  afterEach(() => vi.unstubAllGlobals());

  it('uses the caller JWT and publishable key to read the confirmed current account', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      id: userId,
      email: ' New.Owner@Example.Test ',
      email_confirmed_at: '2026-10-02T12:00:00Z',
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(service.getCurrentAccount('synthetic-user-jwt', userId)).resolves.toEqual({
      id: userId,
      email: 'new.owner@example.test',
      confirmed: true,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe('https://project.supabase.co/auth/v1/user');
    expect(init.headers).toEqual({
      apikey: 'public-test-key',
      authorization: 'Bearer synthetic-user-jwt',
      accept: 'application/json',
    });
  });

  it('returns an unconfirmed account as unconfirmed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      id: userId,
      email: 'new.owner@example.test',
      email_confirmed_at: null,
    }), { status: 200 })));

    await expect(service.getCurrentAccount('synthetic-user-jwt', userId)).resolves.toMatchObject({
      id: userId,
      confirmed: false,
    });
  });

  it.each([
    ['missing configuration', new ConfigService(), vi.fn()],
    ['network failure', config, vi.fn(async () => { throw new Error('network'); })],
    ['non-success response', config, vi.fn(async () => new Response(null, { status: 503 }))],
    ['invalid JSON response', config, vi.fn(async () => new Response('{', { status: 200 }))],
    ['different Auth identity', config, vi.fn(async () => new Response(JSON.stringify({
      id: '00000000-0000-4000-8000-000000001102',
      email: 'new.owner@example.test',
      email_confirmed_at: '2026-10-02T12:00:00Z',
    }), { status: 200 }))],
  ])('fails closed on %s', async (_case, testConfig, fetchMock) => {
    const currentService = new CurrentAuthAccountService(testConfig);
    vi.stubGlobal('fetch', fetchMock);

    await expect(currentService.getCurrentAccount('synthetic-user-jwt', userId))
      .rejects.toMatchObject({ response: { code: 'AUTH_UNAVAILABLE' } });
  });
});
