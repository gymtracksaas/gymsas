import { authenticationFailures } from '../telemetry/telemetry.request.js';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Reflector } from '@nestjs/core';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { JWTPayload } from 'jose';
import { setActiveTelemetryRuntime, type TelemetryRuntime } from '../telemetry/telemetry.runtime.js';
import { SupabaseJwtService } from './supabase-jwt.service.js';
import { SupabaseJwtGuard } from './supabase-jwt.guard.js';
import type { CredentialGateService } from './credential-gate.service.js';

const KEY_ID = 'wave1-test-key';
const SESSION_ID = '00000000-0000-4000-8000-000000000001';

function stubConfigService(supabaseUrl: string): ConfigService {
  return {
    get: (key: string) =>
      key === 'SUPABASE_URL' ? supabaseUrl : undefined,
  } as unknown as ConfigService;
}

function requestWithAuthorization(
  authorization: string | undefined,
): Record<string, unknown> {
  const request: Record<string, unknown> = { headers: {} };
  if (authorization !== undefined) {
    (request['headers'] as Record<string, unknown>)['authorization'] =
      authorization;
  }
  return request;
}

function executionContextFor(request: Record<string, unknown>) {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => function handler() {},
    getClass: () => class TestController {},
  } as unknown as Parameters<SupabaseJwtGuard['canActivate']>[0];
}

describe('Supabase JWT authorization boundary', () => {
  let baseUrl: string;
  let issuer: string;
  let privateKey: CryptoKey;
  let sign: (payload: JWTPayload) => Promise<string>;
  let service: SupabaseJwtService;
  let guard: SupabaseJwtGuard;
  let closeServer: () => Promise<void>;
  beforeAll(async () => {
    const keyPair = await generateKeyPair('ES256');
    privateKey = keyPair.privateKey;
    const publicJwk = { ...(await exportJWK(keyPair.publicKey)), kid: KEY_ID };

    const server = createServer((req, res) => {
      if (req.url === '/auth/v1/.well-known/jwks.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ keys: [publicJwk] }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    closeServer = () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );

    baseUrl = `http://127.0.0.1:${port}`;
    issuer = `${baseUrl}/auth/v1`;
    sign = (payload: JWTPayload) =>
      new SignJWT({ session_id: SESSION_ID, ...payload })
        .setProtectedHeader({ alg: 'ES256', kid: KEY_ID })
        .setIssuer(issuer)
        .setIssuedAt()
        .setExpirationTime('1h')
        .sign(privateKey);

    service = new SupabaseJwtService(stubConfigService(baseUrl));
    guard = new SupabaseJwtGuard(
      service,
      {
        evaluate: async () => ({ kind: 'allow' }),
      } as unknown as CredentialGateService,
      { getAllAndOverride: () => undefined } as unknown as Reflector,
    );
  });

  afterAll(async () => {
    await closeServer();
  });

  it.each([
    [undefined, 'missing_bearer'],
    ['Basic private', 'malformed_bearer'],
    ['Bearer private', 'invalid_token'],
  ])('classifies %s without changing the rejection', async (header, category) => {
    const request = requestWithAuthorization(header);
    await expect(guard.canActivate(executionContextFor(request))).rejects.toMatchObject({
      response: new UnauthorizedException('Not authenticated').getResponse(),
    });
    expect(authenticationFailures.get(request)).toBe(category);
  });

  it('recognizes a signed expired token', async () => {
    const token = await new SignJWT({ sub: 'private', role: 'authenticated' })
      .setProtectedHeader({ alg: 'ES256', kid: KEY_ID })
      .setIssuer(issuer).setAudience('authenticated').setExpirationTime(1).sign(privateKey);
    const request = requestWithAuthorization('Bearer ' + token);
    await expect(guard.canActivate(executionContextFor(request))).rejects.toBeInstanceOf(UnauthorizedException);
    expect(authenticationFailures.get(request)).toBe('expired_token');
  });

  it('A: rejects a request with no Authorization header (401)', async () => {
    const request = requestWithAuthorization(undefined);
    await expect(
      guard.canActivate(executionContextFor(request)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(request['user']).toBeUndefined();
  });

  it('B: rejects a malformed bearer token (401)', async () => {
    const request = requestWithAuthorization('Bearer not-a-jwt');
    await expect(
      guard.canActivate(executionContextFor(request)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(request['user']).toBeUndefined();
  });

  it('normalizes a long trailing slash suffix without changing JWKS or issuer', async () => {
    const token = await sign({ aud: 'authenticated', role: 'authenticated', sub: 'user-1' });
    const normalizedService = new SupabaseJwtService(stubConfigService(baseUrl + '/'.repeat(100000)));
    await expect(normalizedService.verify(token)).resolves.toMatchObject({ id: 'user-1' });
  });

  it('C: rejects a token from the wrong issuer (401)', async () => {
    const token = await new SignJWT({
      aud: 'authenticated',
      role: 'authenticated',
      sub: 'user-1',
    })
      .setProtectedHeader({ alg: 'ES256', kid: KEY_ID })
      .setIssuer('https://wrong-project.supabase.co/auth/v1')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(privateKey);
    const request = requestWithAuthorization(`Bearer ${token}`);
    await expect(
      guard.canActivate(executionContextFor(request)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(request['user']).toBeUndefined();
  });

  it('D: rejects a token with the wrong audience (401)', async () => {
    const token = await sign({
      aud: 'someone-else',
      role: 'authenticated',
      sub: 'user-1',
    });
    const request = requestWithAuthorization(`Bearer ${token}`);
    await expect(
      guard.canActivate(executionContextFor(request)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(request['user']).toBeUndefined();
  });

  it('E: accepts a valid token and attaches request.user', async () => {
    const token = await sign({
      aud: 'authenticated',
      role: 'authenticated',
      sub: 'user-1',
      email: 'owner@example.com',
    });
    const request = requestWithAuthorization(`Bearer ${token}`);
    await expect(
      guard.canActivate(executionContextFor(request)),
    ).resolves.toBe(true);
    expect(request['user']).toEqual({
      id: 'user-1',
      email: 'owner@example.com',
      sessionId: SESSION_ID,
      issuedAt: expect.any(Number),
    });
  });

  it.each([
    { metadata: { gymtrack_credential_generation: 3 }, expected: 3 },
    { metadata: { gymtrack_credential_generation: '3' }, expected: undefined },
    { metadata: { gymtrack_credential_generation: 0 }, expected: undefined },
    { metadata: { gymtrack_credential_generation: 1.5 }, expected: undefined },
    { metadata: { gymtrack_credential_generation: Number.MAX_SAFE_INTEGER + 1 }, expected: undefined },
    { metadata: [3], expected: undefined },
    { metadata: null, expected: undefined },
  ])('parses credential generation only from a valid metadata field ($metadata)', async ({ metadata, expected }) => {
    const token = await sign({
      aud: 'authenticated',
      role: 'authenticated',
      sub: 'user-1',
      app_metadata: metadata,
    });
    const user = await service.verify(token);
    expect(user.credentialGeneration).toBe(expected);
  });

  it.each([
    { amr: [{ method: 'password', timestamp: 1 }], expected: undefined },
    { amr: [{ method: 'otp' }, { method: 'password' }], expected: undefined },
    { amr: ['password'], expected: undefined },
    { amr: undefined, expected: undefined },
    { amr: [{ method: 'otp', timestamp: 1 }], expected: true },
    { amr: [{ method: 'recovery' }], expected: true },
  ])('marks a session that was opened without a password ($amr)', async ({ amr, expected }) => {
    const token = await sign({ aud: 'authenticated', role: 'authenticated', sub: 'user-1', amr });
    const user = await service.verify(token);
    expect(user.withoutPasswordSignIn).toBe(expected);
  });

  it('F: rejects a validly signed token whose role is not authenticated (401)', async () => {
    const token = await sign({
      aud: 'authenticated',
      role: 'service_role',
      sub: 'user-1',
    });
    const request = requestWithAuthorization(`Bearer ${token}`);
    await expect(
      guard.canActivate(executionContextFor(request)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(request['user']).toBeUndefined();
  });

  it('F: rejects a validly signed token with a missing role (401)', async () => {
    const token = await sign({ aud: 'authenticated', sub: 'user-1' });
    await expect(service.verify(token)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it.each([undefined, '', 'session-1', 7, null])('G: rejects a token without a valid session (%s)', async (sessionId) => {
    const token = await sign({ aud: 'authenticated', role: 'authenticated', sub: 'user-1', session_id: sessionId });
    await expect(service.verify(token)).rejects.toMatchObject({ category: 'invalid_token', status: 401 });
  });
});

describe('JWKS fetch instrumentation', () => {
  let baseUrl: string;
  let privateKey: CryptoKey;
  let issuer: string;
  let requests: { count: number };
  let close: () => Promise<void>;
  let publicJwk: Record<string, unknown>;

  beforeAll(async () => {
    const keyPair = await generateKeyPair('ES256');
    privateKey = keyPair.privateKey;
    publicJwk = { ...(await exportJWK(keyPair.publicKey)), kid: KEY_ID };
    const server = createServer((req, res) => {
      if (req.url !== '/auth/v1/.well-known/jwks.json') {
        res.writeHead(404);
        res.end();
        return;
      }
      requests.count += 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: [publicJwk] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
    issuer = `${baseUrl}/auth/v1`;
    close = () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    requests = { count: 0 };
  });

  afterAll(async () => {
    await close();
    setActiveTelemetryRuntime(undefined);
  });

  beforeEach(() => {
    requests.count = 0;
  });

  function metrics() {
    const totals: Record<string, number> = {};
    const runtime: TelemetryRuntime = {
      reportUnexpectedError: () => undefined,
      traceDatabaseOperation: async (_operation, work) => work(() => undefined),
      recordRequestMetric: (name, value) => {
        totals[name] = (totals[name] ?? 0) + value;
      },
    };
    setActiveTelemetryRuntime(runtime);
    return totals;
  }

  function signToken(sub: string, kid = KEY_ID) {
    return new SignJWT({ aud: 'authenticated', role: 'authenticated', sub, session_id: SESSION_ID })
      .setProtectedHeader({ alg: 'ES256', kid })
      .setIssuer(issuer)
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(privateKey);
  }

  it('counts zero network fetches for a malformed token on a cold cache', async () => {
    const totals = metrics();
    const fresh = new SupabaseJwtService(stubConfigService(baseUrl));
    await expect(fresh.verify('not-a-jwt')).rejects.toBeInstanceOf(UnauthorizedException);
    expect(requests.count).toBe(0);
    expect(totals['auth_jwks_refreshes'] ?? 0).toBe(0);
    expect(totals['auth_jwks_fetch_ms'] ?? 0).toBe(0);
  });

  it('counts one real fetch and its duration for the first valid token', async () => {
    const totals = metrics();
    const fresh = new SupabaseJwtService(stubConfigService(baseUrl));
    await expect(fresh.verify(await signToken('user-1'))).resolves.toMatchObject({ id: 'user-1' });
    expect(requests.count).toBe(1);
    expect(totals['auth_jwks_refreshes']).toBe(1);
    expect(totals['auth_jwks_fetch_ms']).toBeGreaterThan(0);
    expect(totals['auth_jwks_fetch_errors'] ?? 0).toBe(0);
  });

  it('deduplicates concurrent cold-cache verifications into one fetch', async () => {
    const totals = metrics();
    const fresh = new SupabaseJwtService(stubConfigService(baseUrl));
    const tokens = await Promise.all(['a', 'b', 'c', 'd'].map((sub) => signToken(`user-${sub}`)));
    await Promise.all(tokens.map((token) => fresh.verify(token)));
    expect(requests.count).toBe(1);
    expect(totals['auth_jwks_refreshes']).toBe(1);
  });

  it('counts a fetch for an unknown key id and still rejects', async () => {
    const totals = metrics();
    const fresh = new SupabaseJwtService(stubConfigService(baseUrl));
    await expect(fresh.verify(await signToken('user-1', 'unknown-key'))).rejects.toMatchObject({ category: 'invalid_token', status: 401 });
    expect(requests.count).toBeGreaterThanOrEqual(1);
    expect(totals['auth_jwks_refreshes']).toBeGreaterThanOrEqual(1);
    expect(totals['auth_jwks_fetch_errors'] ?? 0).toBe(0);
  });

  it.each([
    [503, 'Unavailable'],
    [200, '<html>Unavailable</html>'],
  ] as const)('rejects an unusable JWKS response (HTTP %i) as a dependency failure', async (status, body) => {
    const totals = metrics();
    const failingServer = createServer((_req, res) => {
      res.writeHead(status, { 'content-type': 'text/html' });
      res.end(body);
    });
    await new Promise<void>((resolve) => failingServer.listen(0, '127.0.0.1', resolve));
    const { port } = failingServer.address() as AddressInfo;
    try {
      const failing = new SupabaseJwtService(stubConfigService(`http://127.0.0.1:${port}`));
      await expect(failing.verify(await signToken('user-1'))).rejects.toMatchObject({ category: 'jwks_unavailable', status: 503 });
      expect(totals['auth_jwks_fetch_errors']).toBe(1);
      expect(totals['auth_jwks_refreshes'] ?? 0).toBe(0);
    } finally {
      await new Promise<void>((resolve) => failingServer.close(() => resolve()));
    }
  });

  it('throws 503 in the guard on JWKS outage and preserves jwks_unavailable category', async () => {
    const failingServer = createServer((_req, res) => {
      res.writeHead(503, { 'content-type': 'text/plain' });
      res.end('down');
    });
    await new Promise<void>((resolve) => failingServer.listen(0, '127.0.0.1', resolve));
    const { port } = failingServer.address() as AddressInfo;
    try {
      const failingService = new SupabaseJwtService(stubConfigService(`http://127.0.0.1:${port}`));
      const failingGuard = new SupabaseJwtGuard(
        failingService,
        { evaluate: async () => ({ kind: 'allow' }) } as unknown as CredentialGateService,
        { getAllAndOverride: () => undefined } as unknown as Reflector,
      );
      const req = requestWithAuthorization(`Bearer ${await signToken('user-1')}`);
      await expect(failingGuard.canActivate(executionContextFor(req))).rejects.toBeInstanceOf(ServiceUnavailableException);
      expect(authenticationFailures.get(req)).toBe('jwks_unavailable');
    } finally {
      await new Promise<void>((resolve) => failingServer.close(() => resolve()));
    }
  });
});
