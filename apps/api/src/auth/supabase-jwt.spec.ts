import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Reflector } from '@nestjs/core';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { JWTPayload } from 'jose';
import { SupabaseJwtService } from './supabase-jwt.service.js';
import { SupabaseJwtGuard } from './supabase-jwt.guard.js';
import type { CredentialGateService } from './credential-gate.service.js';

const KEY_ID = 'wave1-test-key';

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
      new SignJWT(payload)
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
      session_id: 'session-1',
    });
    const request = requestWithAuthorization(`Bearer ${token}`);
    await expect(
      guard.canActivate(executionContextFor(request)),
    ).resolves.toBe(true);
    expect(request['user']).toEqual({
      id: 'user-1',
      email: 'owner@example.com',
      sessionId: 'session-1',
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
});
