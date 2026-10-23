import { ConfigService } from '@nestjs/config';
import { AuthAdminService } from './auth-admin.service.js';

const principalId = '11111111-1111-4111-8111-111111111111';
const operationId = '22222222-2222-4222-8222-222222222222';

function configured(): AuthAdminService {
  return new AuthAdminService(
    new ConfigService({
      SUPABASE_URL: 'https://project.supabase.co',
      SUPABASE_SECRET_KEY: 'server-only-secret',
    }),
  );
}

describe('the Auth administration adapter', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is not configured without the server-only secret', () => {
    const service = new AuthAdminService(
      new ConfigService({ SUPABASE_URL: 'https://project.supabase.co' }),
    );
    expect(service.isConfigured()).toBe(false);
  });

  it('creates the principal with the reserved id and the operation correlation', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      id: principalId,
      email: 'salma@example.ma',
      app_metadata: { gymtrack_provisioning_operation_id: operationId },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      configured().createPrincipal({
        principalId,
        email: 'salma@example.ma',
        operationId,
      }),
    ).resolves.toEqual({
      kind: 'created',
      principal: { id: principalId, email: 'salma@example.ma' },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe('https://project.supabase.co/auth/v1/admin/users');
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      apikey: 'server-only-secret',
      authorization: 'Bearer server-only-secret',
      accept: 'application/json',
      'content-type': 'application/json',
    });
    expect(typeof init.body).toBe('string');
    const body = JSON.parse(init.body as string) as Record<string, unknown>;
    expect(body.id).toBe(principalId);
    expect(body.email).toBe('salma@example.ma');
    expect(body.app_metadata).toEqual({
      gymtrack_provisioning_operation_id: operationId,
    });
    // The submitted address is never confirmed by the approval path.
    expect(body.email_confirm).toBeUndefined();
    expect(body.password).toBeUndefined();
  });

  it('reports a duplicate address as a known refusal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      code: 422,
      error_code: 'email_exists',
      msg: 'A user with this email address has already been registered',
    }), { status: 422 })));

    await expect(
      configured().createPrincipal({ principalId, email: 'salma@example.ma', operationId }),
    ).resolves.toEqual({ kind: 'email_exists' });
  });

  it('treats a network failure, a server failure and an unreadable body as unknown', async () => {
    const cases = [
      vi.fn(async () => { throw new Error('network'); }),
      vi.fn(async () => new Response('', { status: 500 })),
      vi.fn(async () => new Response('{', { status: 200 })),
    ];
    for (const fetchMock of cases) {
      vi.stubGlobal('fetch', fetchMock);
      await expect(
        configured().createPrincipal({ principalId, email: 'salma@example.ma', operationId }),
      ).resolves.toEqual({ kind: 'unknown' });
    }
  });

  it('fails closed when the provider ignores the reserved id', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      id: '33333333-3333-4333-8333-333333333333',
      email: 'salma@example.ma',
    }), { status: 200 })));

    await expect(
      configured().createPrincipal({ principalId, email: 'salma@example.ma', operationId }),
    ).resolves.toEqual({ kind: 'unknown' });
  });

  it('reads a principal back by its reserved id and reports the operation correlation', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      id: principalId,
      email: 'salma@example.ma',
      app_metadata: { gymtrack_provisioning_operation_id: operationId },
    }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(configured().findPrincipalById(principalId)).resolves.toEqual({
      kind: 'found',
      principal: { id: principalId, email: 'salma@example.ma' },
      operationId,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe(
      `https://project.supabase.co/auth/v1/admin/users/${principalId}`,
    );
    expect(init.method).toBe('GET');
  });

  it('reports an absent principal and an unreadable provider apart', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    await expect(configured().findPrincipalById(principalId)).resolves.toEqual({
      kind: 'absent',
    });

    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await expect(configured().findPrincipalById(principalId)).resolves.toEqual({
      kind: 'unknown',
    });
  });

  it('never sends a secret to a caller', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: principalId }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const outcome = await configured().createPrincipal({
      principalId,
      email: 'salma@example.ma',
      operationId,
    });
    expect(JSON.stringify(outcome)).not.toContain('server-only-secret');
  });

  it('sets the initial password and confirms the approved address in one admin call', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: principalId }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      configured().setPassword(principalId, 'synthetic-initial-password'),
    ).resolves.toEqual({ kind: 'updated' });

    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe(
      `https://project.supabase.co/auth/v1/admin/users/${principalId}`,
    );
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({
      password: 'synthetic-initial-password',
      email_confirm: true,
    });
    // The secret is a header, never part of the returned outcome.
    expect(JSON.stringify(await configured().setPassword(principalId, 'x'.repeat(20)))).not.toContain(
      'server-only-secret',
    );
  });

  it('fails closed when the provider does not persist this operation correlation', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      id: principalId,
      email: 'salma@example.ma',
      app_metadata: { gymtrack_provisioning_operation_id: '33333333-3333-4333-8333-333333333333' },
    }), { status: 200 })));

    await expect(configured().createPrincipal({
      principalId,
      email: 'salma@example.ma',
      operationId,
    })).resolves.toEqual({ kind: 'unknown' });
  });

  it('distinguishes a known password refusal from an unknown provider outcome', async () => {
    const cases: Array<[number, string]> = [
      [400, 'rejected'],
      [422, 'rejected'],
      [429, 'rejected'],
      [500, 'unknown'],
      [503, 'unknown'],
    ];
    for (const [status, expected] of cases) {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('provider body', { status })));
      await expect(configured().setPassword(principalId, 'x'.repeat(20))).resolves.toEqual({
        kind: expected,
      });
    }
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network'); }));
    await expect(configured().setPassword(principalId, 'x'.repeat(20))).resolves.toEqual({
      kind: 'unknown',
    });
  });

  it('revokes sessions with the caller token and the server-only api key', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(configured().signOutGlobal('caller-jwt')).resolves.toEqual({
      kind: 'signed_out',
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe(
      'https://project.supabase.co/auth/v1/logout?scope=global',
    );
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['authorization']).toBe(
      'Bearer caller-jwt',
    );
    expect((init.headers as Record<string, string>)['apikey']).toBe(
      'server-only-secret',
    );
  });
});
