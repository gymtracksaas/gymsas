import { ConfigService } from '@nestjs/config';
import { AuthAdminService } from './auth-admin.service.js';

const principalId = '11111111-1111-4111-8111-111111111111';
const operationId = '22222222-2222-4222-8222-222222222222';
const mutationId = '33333333-3333-4333-8333-333333333333';

const legacySecret = 'server-only-secret';
const modernSecret = 'sb_secret_synthetic-test-value';
const callerToken = 'caller-jwt';

function configured(secret = legacySecret): AuthAdminService {
  return new AuthAdminService(
    new ConfigService({
      SUPABASE_URL: 'https://project.supabase.co',
      SUPABASE_SECRET_KEY: secret,
    }),
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function requested(fetchMock: ReturnType<typeof vi.fn>): [URL, RequestInit] {
  return fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
}

function expectApikeyOnly(init: RequestInit): void {
  expect(init.headers).toEqual({
    apikey: modernSecret,
    accept: 'application/json',
    'content-type': 'application/json',
  });
  expect((init.headers as Record<string, string>)['authorization']).toBeUndefined();
}

describe('the Auth administration adapter', () => {
  afterEach(() => vi.unstubAllGlobals());

  describe('configuration', () => {
    it('is not configured without the server-only secret', () => {
      const service = new AuthAdminService(
        new ConfigService({ SUPABASE_URL: 'https://project.supabase.co' }),
      );
      expect(service.isConfigured()).toBe(false);
    });

    it('is not configured without the provider URL', () => {
      const service = new AuthAdminService(
        new ConfigService({ SUPABASE_SECRET_KEY: legacySecret }),
      );
      expect(service.isConfigured()).toBe(false);
    });

    it('does not call the provider for any operation when configuration is missing', async () => {
      const configurations = [
        { SUPABASE_URL: 'https://project.supabase.co' },
        { SUPABASE_SECRET_KEY: legacySecret },
      ];
      const operations: Array<(service: AuthAdminService) => Promise<unknown>> = [
        (service) =>
          service.createPrincipal({ principalId, email: 'salma@example.ma', operationId }),
        (service) => service.findPrincipalById(principalId),
        (service) => service.setPassword(principalId, 'x'.repeat(20)),
        (service) =>
          service.setInitialCredential(principalId, 'x'.repeat(20), 1, operationId, mutationId),
        (service) => service.findCredentialGeneration(principalId),
        (service) => service.signOutGlobal(callerToken),
      ];

      for (const configuration of configurations) {
        const fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
        const service = new AuthAdminService(new ConfigService(configuration));
        for (const operation of operations) {
          await expect(operation(service)).resolves.toEqual({ kind: 'unknown' });
        }
        expect(fetchMock).not.toHaveBeenCalled();
      }
    });
  });

  describe('legacy service_role key', () => {
    it('creates the principal with the reserved id and the operation correlation', async () => {
      const fetchMock = vi.fn(async () => jsonResponse({
        id: principalId,
        email: 'salma@example.ma',
        app_metadata: { gymtrack_provisioning_operation_id: operationId },
      }));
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
      const [url, init] = requested(fetchMock);
      expect(url.toString()).toBe('https://project.supabase.co/auth/v1/admin/users');
      expect(init.method).toBe('POST');
      expect(init.headers).toEqual({
        apikey: legacySecret,
        authorization: `Bearer ${legacySecret}`,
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

    it('revokes sessions with the caller token and the server-only api key', async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetchMock);

      await expect(configured().signOutGlobal(callerToken)).resolves.toEqual({
        kind: 'signed_out',
      });
      const [url, init] = requested(fetchMock);
      expect(url.toString()).toBe(
        'https://project.supabase.co/auth/v1/logout?scope=global',
      );
      expect(init.method).toBe('POST');
      expect((init.headers as Record<string, string>)['authorization']).toBe(
        `Bearer ${callerToken}`,
      );
      expect((init.headers as Record<string, string>)['apikey']).toBe(legacySecret);
    });
  });

  describe('modern sb_secret_ key', () => {
    it('creates the principal with the secret only in apikey, never as a Bearer JWT', async () => {
      const fetchMock = vi.fn(async () => jsonResponse({
        id: principalId,
        email: 'salma@example.ma',
        app_metadata: { gymtrack_provisioning_operation_id: operationId },
      }));
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        configured(modernSecret).createPrincipal({
          principalId,
          email: 'salma@example.ma',
          operationId,
        }),
      ).resolves.toEqual({
        kind: 'created',
        principal: { id: principalId, email: 'salma@example.ma' },
      });

      const [, init] = requested(fetchMock);
      expectApikeyOnly(init);
    });

    it('reads a principal back with the secret only in apikey', async () => {
      const fetchMock = vi.fn(async () => jsonResponse({
        id: principalId,
        email: 'salma@example.ma',
        app_metadata: { gymtrack_provisioning_operation_id: operationId },
      }));
      vi.stubGlobal('fetch', fetchMock);

      await expect(configured(modernSecret).findPrincipalById(principalId)).resolves.toEqual({
        kind: 'found',
        principal: { id: principalId, email: 'salma@example.ma' },
        operationId,
      });
      expectApikeyOnly(requested(fetchMock)[1]);
    });

    it('sets a password with the secret only in apikey', async () => {
      const fetchMock = vi.fn(async () => jsonResponse({ id: principalId }));
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        configured(modernSecret).setPassword(principalId, 'synthetic-initial-password'),
      ).resolves.toEqual({ kind: 'updated' });

      const [, init] = requested(fetchMock);
      expect(init.method).toBe('PUT');
      expectApikeyOnly(init);
      expect(JSON.parse(init.body as string)).toEqual({
        password: 'synthetic-initial-password',
        email_confirm: true,
      });
    });

    it('sets the initial credential and its correlation with the secret only in apikey', async () => {
      const fetchMock = vi.fn(async () => jsonResponse({
        id: principalId,
        app_metadata: {
          gymtrack_provisioning_operation_id: operationId,
          gymtrack_credential_generation: 2,
          gymtrack_credential_mutation_id: mutationId,
        },
      }));
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        configured(modernSecret).setInitialCredential(
          principalId,
          'synthetic-initial-password',
          2,
          operationId,
          mutationId,
        ),
      ).resolves.toEqual({ kind: 'updated' });

      const [, init] = requested(fetchMock);
      expect(init.method).toBe('PUT');
      expectApikeyOnly(init);
      expect(JSON.parse(init.body as string)).toEqual({
        password: 'synthetic-initial-password',
        email_confirm: true,
        app_metadata: {
          gymtrack_provisioning_operation_id: operationId,
          gymtrack_credential_generation: 2,
          gymtrack_credential_mutation_id: mutationId,
        },
      });
    });

    it('reads the credential generation with the secret only in apikey', async () => {
      const fetchMock = vi.fn(async () => jsonResponse({
        id: principalId,
        app_metadata: {
          gymtrack_provisioning_operation_id: operationId,
          gymtrack_credential_generation: 2,
          gymtrack_credential_mutation_id: mutationId,
        },
      }));
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        configured(modernSecret).findCredentialGeneration(principalId),
      ).resolves.toEqual({
        kind: 'found',
        generation: 2,
        operationId,
        mutationId,
      });
      expectApikeyOnly(requested(fetchMock)[1]);
    });

    it('revokes sessions with the caller token, never the modern secret, as Bearer', async () => {
      const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', fetchMock);

      await expect(configured(modernSecret).signOutGlobal(callerToken)).resolves.toEqual({
        kind: 'signed_out',
      });
      const headers = requested(fetchMock)[1].headers as Record<string, string>;
      expect(headers['apikey']).toBe(modernSecret);
      expect(headers['authorization']).toBe(`Bearer ${callerToken}`);
      expect(headers['authorization']).not.toContain(modernSecret);
    });
  });

  describe('provider outcomes', () => {
    it('reports a duplicate address as a known refusal', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
        code: 422,
        error_code: 'email_exists',
        msg: 'A user with this email address has already been registered',
      }, 422)));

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
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
        id: '44444444-4444-4444-8444-444444444444',
        email: 'salma@example.ma',
      })));

      await expect(
        configured().createPrincipal({ principalId, email: 'salma@example.ma', operationId }),
      ).resolves.toEqual({ kind: 'unknown' });
    });

    it('fails closed when the provider does not persist this operation correlation', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
        id: principalId,
        email: 'salma@example.ma',
        app_metadata: {
          gymtrack_provisioning_operation_id: '55555555-5555-4555-8555-555555555555',
        },
      })));

      await expect(configured().createPrincipal({
        principalId,
        email: 'salma@example.ma',
        operationId,
      })).resolves.toEqual({ kind: 'unknown' });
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

    it('fails closed on an unconfirmed initial-credential write', async () => {
      const cases = [
        vi.fn(async () => { throw new Error('network'); }),
        vi.fn(async () => new Response('', { status: 500 })),
        vi.fn(async () => new Response('', { status: 400 })),
        vi.fn(async () => jsonResponse({ id: principalId, app_metadata: {} })),
        vi.fn(async () => jsonResponse({
          id: '66666666-6666-4666-8666-666666666666',
          app_metadata: {
            gymtrack_provisioning_operation_id: operationId,
            gymtrack_credential_generation: 2,
            gymtrack_credential_mutation_id: mutationId,
          },
        })),
      ];
      const expected = ['unknown', 'unknown', 'rejected', 'unknown', 'unknown'];
      for (const [index, fetchMock] of cases.entries()) {
        vi.stubGlobal('fetch', fetchMock);
        await expect(
          configured().setInitialCredential(
            principalId,
            'x'.repeat(20),
            2,
            operationId,
            mutationId,
          ),
        ).resolves.toEqual({ kind: expected[index] });
      }
    });

    it('reports the committed credential generation or an unknown provider outcome', async () => {
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
        id: 'different-principal', app_metadata: {
          gymtrack_credential_generation: 2,
          gymtrack_provisioning_operation_id: operationId,
          gymtrack_credential_mutation_id: mutationId,
        },
      })));
      await expect(configured().findCredentialGeneration(principalId)).resolves.toEqual({ kind: 'unknown' });

      vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
      await expect(
        configured().findCredentialGeneration(principalId),
      ).resolves.toEqual({ kind: 'absent' });

      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ id: principalId })));
      await expect(
        configured().findCredentialGeneration(principalId),
      ).resolves.toEqual({ kind: 'absent' });

      vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 500 })));
      await expect(
        configured().findCredentialGeneration(principalId),
      ).resolves.toEqual({ kind: 'unknown' });

      vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network'); }));
      await expect(
        configured().findCredentialGeneration(principalId),
      ).resolves.toEqual({ kind: 'unknown' });
    });

    it.each([
      { metadata: null, kind: 'absent' },
      { metadata: [], kind: 'absent' },
      { metadata: { gymtrack_credential_generation: '2' }, kind: 'unknown' },
      { metadata: { gymtrack_credential_generation: 0 }, kind: 'unknown' },
      { metadata: { gymtrack_credential_generation: 1.5 }, kind: 'unknown' },
    ])('does not confirm an invalid credential generation ($metadata)', async ({ metadata, kind }) => {
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
        id: principalId,
        app_metadata: metadata,
      })));
      await expect(
        configured().findCredentialGeneration(principalId),
      ).resolves.toEqual({ kind });
    });

    it('distinguishes a refused, unknown and successful global sign-out', async () => {
      const cases: Array<[Response | Error, string]> = [
        [new Response(null, { status: 500 }), 'unknown'],
        [new Response(null, { status: 401 }), 'rejected'],
        [new Response(null, { status: 403 }), 'rejected'],
        [new Error('network'), 'unknown'],
        [new Response(null, { status: 204 }), 'signed_out'],
      ];
      for (const [result, expected] of cases) {
        vi.stubGlobal('fetch', vi.fn(async () => {
          if (result instanceof Error) throw result;
          return result;
        }));
        await expect(configured().signOutGlobal(callerToken)).resolves.toEqual({
          kind: expected,
        });
      }
    });

    it('never sends a secret to a caller', async () => {
      const fetchMock = vi.fn(async () => jsonResponse({ id: principalId }));
      vi.stubGlobal('fetch', fetchMock);
      const outcome = await configured().createPrincipal({
        principalId,
        email: 'salma@example.ma',
        operationId,
      });
      expect(JSON.stringify(outcome)).not.toContain(legacySecret);
      expect(JSON.stringify(outcome)).not.toContain(modernSecret);
    });
  });
});
