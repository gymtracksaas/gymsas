import { createSign, createVerify, generateKeyPairSync, randomBytes, randomUUID, type KeyObject } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

import { createLocalStorage, type LocalStorage } from './local-storage-server.ts';

export type FixtureIdentity = {
  userId: string;
  email: string;
};

export type SessionStore = {
  open: (userId: string, sessionId: string) => void;
  close: (sessionIds: string[]) => void;
};

export type LocalAuthServer = {
  url: string;
  storage: LocalStorage;
  tokenFor: (identity: FixtureIdentity, expiresIn?: number) => string;
  revokeSessions: (identity: FixtureIdentity) => void;
  observe: (listener: (request: { method: string; path: string }) => void) => () => void;
  close: () => Promise<void>;
};

export const LOCAL_AUTH_PORT = Number(process.env.GYMTRACK_E2E_AUTH_PORT || 5599);
export const LOCAL_AUTH_URL = `http://127.0.0.1:${LOCAL_AUTH_PORT}`;

const KEY_ID = 'gymtrack-local-fixture-key';
export const LOCAL_PUBLISHABLE_KEY = 'local-fixture-publishable-key';
export const LOCAL_ADMIN_KEY = 'local-fixture-admin-key';
export const FIXTURE_PASSWORD = 'local-fixture-password';
const FIXTURE_SESSION_MS = 30 * 60_000;

type StoredUser = {
  userId: string;
  email: string;
  password: string | null;
  confirmed: boolean;
  appMetadata: Record<string, unknown>;
  sessionEpoch: number;
};

function base64Url(value: Buffer | string): string {
  const base64 = Buffer.from(value).toString('base64');
  let end = base64.length;
  while (end > 0 && base64[end - 1] === '=') end -= 1;
  return base64.slice(0, end).replace(/\+/g, '-').replace(/\//g, '_');
}

function base64UrlDecode(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonResponse(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  response.end(payload);
}

async function readJson(request: IncomingMessage): Promise<{ ok: true; body: unknown } | { ok: false }> {
  const chunks: Buffer[] = [];
  try {
    for await (const chunk of request) {
      if (!Buffer.isBuffer(chunk)) return { ok: false };
      chunks.push(chunk);
    }
    return { ok: true, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) };
  } catch {
    return { ok: false };
  }
}

export async function startLocalAuthServer(
  identities: ReadonlyMap<string, string>,
  onCreateUser?: (identity: FixtureIdentity) => void,
  sessionStore?: SessionStore,
): Promise<LocalAuthServer> {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' });
  const jwks = { keys: [{ ...jwk, kid: KEY_ID, alg: 'RS256', use: 'sig' }] };

  const users = new Map<string, StoredUser>();
  const byEmail = new Map<string, string>();
  for (const [email, userId] of identities) {
    users.set(userId, {
      userId,
      email,
      password: FIXTURE_PASSWORD,
      confirmed: true,
      appMetadata: {},
      sessionEpoch: 0,
    });
    byEmail.set(email.toLowerCase(), userId);
  }

  const recordFor = (user: StoredUser): Record<string, unknown> => ({
    id: user.userId,
    aud: 'authenticated',
    role: 'authenticated',
    email: user.email,
    email_confirmed_at: user.confirmed ? new Date().toISOString() : null,
    app_metadata: { provider: 'email', providers: ['email'], ...user.appMetadata },
    user_metadata: {},
    identities: [],
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  });

  const revokedSessions = new Set<string>();
  const openSessions = new Map<string, string>();
  const fixtureSessions = new Map<string, { id: string; openedAt: number }>();

  const openSession = (userId: string, sessionId: string): void => {
    if (openSessions.has(sessionId)) return;
    sessionStore?.open(userId, sessionId);
    openSessions.set(sessionId, userId);
  };

  const closeSessions = (matches: (userId: string, sessionId: string) => boolean): void => {
    const closing = [...openSessions].filter(([sessionId, userId]) => matches(userId, sessionId)).map(([sessionId]) => sessionId);
    if (closing.length === 0) return;
    sessionStore?.close(closing);
    for (const sessionId of closing) openSessions.delete(sessionId);
  };

  const revokeUserSessions = (user: StoredUser): void => {
    user.sessionEpoch += 1;
    closeSessions((userId) => userId === user.userId);
  };

  const fixtureSession = (userId: string): string => {
    const known = fixtureSessions.get(userId);
    if (known && Date.now() - known.openedAt < FIXTURE_SESSION_MS) return known.id;
    const created = { id: randomUUID(), openedAt: Date.now() };
    fixtureSessions.set(userId, created);
    return created.id;
  };

  const recoveryTokens = new Map<string, string>();
  const recoverySessions = new Set<string>();

  const sign = (user: StoredUser, expiresIn = 3600, sessionId = fixtureSession(user.userId)): string => {
    openSession(user.userId, sessionId);
    const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KEY_ID }));
    const body = base64Url(
      JSON.stringify({
        sub: user.userId,
        email: user.email,
        role: 'authenticated',
        aud: 'authenticated',
        iss: `${LOCAL_AUTH_URL}/auth/v1`,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + expiresIn,
        session_id: sessionId,
        amr: [{ method: recoverySessions.has(sessionId) ? 'otp' : 'password' }],
        app_metadata: { ...user.appMetadata },
      }),
    );
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${body}`);
    signer.end();
    return `${header}.${body}.${base64Url(signer.sign(privateKey))}`;
  };

  const refreshTokenFor = (user: StoredUser, sessionId: string): string =>
    `local-refresh.${user.userId}.${user.sessionEpoch}.${sessionId}`;

  const verifySignature = (publicKeyValue: KeyObject, signingInput: string, signature: string): boolean => {
    try {
      const verifier = createVerify('RSA-SHA256');
      verifier.update(signingInput);
      verifier.end();
      return verifier.verify(publicKeyValue, base64UrlDecode(signature));
    } catch {
      return false;
    }
  };

  const bearerSession = (request: IncomingMessage): { user: StoredUser; sessionId: string } | null => {
    const header = request.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return null;
    const parts = header.slice('Bearer '.length).split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
    if (!verifySignature(publicKey, `${parts[0]}.${parts[1]}`, parts[2])) return null;
    let payload: unknown;
    try {
      payload = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
    } catch {
      return null;
    }
    if (!isRecord(payload)) return null;
    if (payload['aud'] !== 'authenticated' || payload['role'] !== 'authenticated') return null;
    if (payload['iss'] !== `${LOCAL_AUTH_URL}/auth/v1`) return null;
    if (typeof payload['exp'] !== 'number' || payload['exp'] * 1000 <= Date.now()) return null;
    if (typeof payload['sub'] !== 'string' || typeof payload['session_id'] !== 'string') return null;
    const user = users.get(payload['sub']);
    return user ? { user, sessionId: payload['session_id'] } : null;
  };

  const bearerUser = (request: IncomingMessage): StoredUser | null => bearerSession(request)?.user ?? null;

  const refreshSession = (value: unknown): { user: StoredUser; sessionId: string } | null => {
    if (typeof value !== 'string') return null;
    const [prefix, userId, epoch, sessionId, ...rest] = value.split('.');
    if (prefix !== 'local-refresh' || !userId || !sessionId || rest.length > 0) return null;
    const user = users.get(userId);
    if (!user || Number(epoch) !== user.sessionEpoch || revokedSessions.has(sessionId)) return null;
    return { user, sessionId };
  };

  const sessionFor = (user: StoredUser, sessionId: string = randomUUID()): Record<string, unknown> => {
    const accessToken = sign(user, 3600, sessionId);
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    return {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: expiresAt,
      refresh_token: refreshTokenFor(user, sessionId),
      user: recordFor(user),
    };
  };

  const invalidGrant = (response: ServerResponse): void => {
    jsonResponse(response, 400, {
      error: 'invalid_grant',
      error_description: 'Invalid login credentials.',
    });
  };

  const storage = createLocalStorage();
  const observers = new Set<(request: { method: string; path: string }) => void>();
  const server: Server = createServer((request, response) => {
    response.setHeader('access-control-allow-origin', request.headers.origin ?? '*');
    response.setHeader(
      'access-control-allow-headers',
      'authorization, apikey, content-type, x-supabase-api-version, x-client-info',
    );
    response.setHeader('access-control-allow-methods', 'GET, POST, PUT, OPTIONS');
    response.setHeader('access-control-max-age', '600');
    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }

    const url = new URL(request.url ?? '/', LOCAL_AUTH_URL);
    if (storage.handle(request, response, url, LOCAL_ADMIN_KEY)) return;
    const observedGrant = url.pathname === '/auth/v1/token' ? url.searchParams.get('grant_type') : null;
    const observedPath = observedGrant === 'password' || observedGrant === 'refresh_token'
      ? `${url.pathname}?grant_type=${observedGrant}`
      : url.pathname;
    for (const listener of observers) {
      try {
        listener({ method: request.method ?? 'GET', path: observedPath });
      } catch {
        observers.delete(listener);
      }
    }
    if (url.pathname === '/auth/v1/.well-known/jwks.json') {
      jsonResponse(response, 200, jwks);
      return;
    }
    if (url.pathname === '/auth/v1/token') {
      const grant = url.searchParams.get('grant_type');
      if (grant !== 'password' && grant !== 'refresh_token') {
        jsonResponse(response, 400, {
          error: 'unsupported_grant_type',
          error_description: 'Only password and refresh_token are supported.',
        });
        return;
      }
      void readJson(request).then((parsed) => {
        if (!parsed.ok || !isRecord(parsed.body)) {
          jsonResponse(response, 400, { error: 'invalid_request' });
          return;
        }
        if (grant === 'refresh_token') {
          const session = refreshSession(parsed.body['refresh_token']);
          if (!session) {
            jsonResponse(response, 400, {
              error: 'invalid_grant',
              error_code: 'refresh_token_not_found',
              error_description: 'Invalid Refresh Token: Refresh Token Not Found',
            });
            return;
          }
          jsonResponse(response, 200, sessionFor(session.user, session.sessionId));
          return;
        }
        const email = parsed.body['email'];
        const password = parsed.body['password'];
        if (typeof email !== 'string' || typeof password !== 'string') {
          invalidGrant(response);
          return;
        }
        const userId = byEmail.get(email.toLowerCase());
        const user = userId ? users.get(userId) : undefined;
        if (!user || user.password === null || user.password !== password) {
          invalidGrant(response);
          return;
        }
        jsonResponse(response, 200, sessionFor(user));
      });
      return;
    }
    if (url.pathname === '/auth/v1/user') {
      const user = bearerUser(request);
      if (!user) {
        jsonResponse(response, 401, { error: 'unauthorized' });
        return;
      }
      if (request.method === 'PUT') {
        void readJson(request).then((parsed) => {
          const password = parsed.ok && isRecord(parsed.body) ? parsed.body['password'] : undefined;
          if (typeof password !== 'string') {
            jsonResponse(response, 400, { error: 'invalid_request' });
            return;
          }
          if (password === user.password) {
            jsonResponse(response, 422, { error_code: 'same_password', msg: 'Same password' });
            return;
          }
          user.password = password;
          jsonResponse(response, 200, recordFor(user));
        });
        return;
      }
      jsonResponse(response, 200, recordFor(user));
      return;
    }
    if (
      request.method === 'POST' &&
      (url.pathname === '/auth/v1/admin/generate_link' || url.pathname === '/auth/v1/verify')
    ) {
      if (request.headers['apikey'] !== LOCAL_ADMIN_KEY) {
        jsonResponse(response, 401, { error: 'unauthorized' });
        return;
      }
      void readJson(request).then((parsed) => {
        if (!parsed.ok || !isRecord(parsed.body) || parsed.body['type'] !== 'recovery') {
          jsonResponse(response, 400, { error: 'invalid_request' });
          return;
        }
        if (url.pathname === '/auth/v1/verify') {
          const tokenHash = parsed.body['token_hash'];
          const owner = typeof tokenHash === 'string' ? recoveryTokens.get(tokenHash) : undefined;
          const user = owner ? users.get(owner) : undefined;
          if (typeof tokenHash !== 'string' || !user) {
            jsonResponse(response, 403, { error_code: 'otp_expired', msg: 'Token has expired or is invalid' });
            return;
          }
          recoveryTokens.delete(tokenHash);
          const sessionId = randomUUID();
          recoverySessions.add(sessionId);
          jsonResponse(response, 200, sessionFor(user, sessionId));
          return;
        }
        const email = parsed.body['email'];
        const userId = typeof email === 'string' ? byEmail.get(email.toLowerCase()) : undefined;
        const user = userId ? users.get(userId) : undefined;
        if (!user) {
          jsonResponse(response, 404, { error_code: 'user_not_found', msg: 'User with this email not found' });
          return;
        }
        for (const [tokenHash, owner] of recoveryTokens) {
          if (owner === user.userId) recoveryTokens.delete(tokenHash);
        }
        const hashedToken = randomBytes(28).toString('hex');
        recoveryTokens.set(hashedToken, user.userId);
        jsonResponse(response, 200, {
          ...recordFor(user),
          hashed_token: hashedToken,
          verification_type: 'recovery',
        });
      });
      return;
    }
    if (url.pathname === '/auth/v1/logout') {
      const session = bearerSession(request);
      if (!session) {
        jsonResponse(response, 401, { error: 'unauthorized' });
        return;
      }
      if (url.searchParams.get('scope') === 'local') {
        revokedSessions.add(session.sessionId);
        closeSessions((_userId, sessionId) => sessionId === session.sessionId);
      } else {
        revokeUserSessions(session.user);
      }
      jsonResponse(response, 200, {});
      return;
    }
    if (url.pathname === '/auth/v1/admin/users' && request.method === 'POST') {
      if (request.headers['apikey'] !== LOCAL_ADMIN_KEY) {
        jsonResponse(response, 401, { error: 'unauthorized' });
        return;
      }
      void readJson(request).then((parsed) => {
        if (!parsed.ok || !isRecord(parsed.body)) {
          jsonResponse(response, 400, { error: 'invalid_request' });
          return;
        }
        const id = typeof parsed.body['id'] === 'string' ? parsed.body['id'] : randomUUID();
        const email = parsed.body['email'];
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ||
          typeof email !== 'string' || email.length === 0) {
          jsonResponse(response, 400, { error: 'invalid_request' });
          return;
        }
        const existing = users.get(id);
        if (existing) {
          jsonResponse(response, 200, recordFor(existing));
          return;
        }
        if (byEmail.has(email.toLowerCase())) {
          jsonResponse(response, 422, { error_code: 'email_exists', msg: 'Email already registered' });
          return;
        }
        const metadata = isRecord(parsed.body['app_metadata']) ? { ...parsed.body['app_metadata'] } : {};
        const created: StoredUser = {
          userId: id,
          email,
          password: null,
          confirmed: parsed.body['email_confirm'] === true,
          appMetadata: metadata,
          sessionEpoch: 0,
        };
        try {
          onCreateUser?.({ userId: id, email });
        } catch {
          jsonResponse(response, 500, { error: 'fixture_identity_write_failed' });
          return;
        }
        users.set(id, created);
        byEmail.set(email.toLowerCase(), id);
        jsonResponse(response, 200, recordFor(created));
      });
      return;
    }
    if (url.pathname.startsWith('/auth/v1/admin/users/')) {
      if (request.headers['apikey'] !== LOCAL_ADMIN_KEY) {
        jsonResponse(response, 401, { error: 'unauthorized' });
        return;
      }
      const rawId = url.pathname.slice('/auth/v1/admin/users/'.length);
      if (!rawId || rawId.includes('/')) {
        jsonResponse(response, 404, { error: 'not_found' });
        return;
      }
      const userId = decodeURIComponent(rawId);
      const user = users.get(userId);
      if (!user) {
        jsonResponse(response, 404, { error: 'not_found' });
        return;
      }
      if (request.method === 'GET') {
        jsonResponse(response, 200, recordFor(user));
        return;
      }
      if (request.method === 'PUT') {
        void readJson(request).then((parsed) => {
          if (!parsed.ok || !isRecord(parsed.body)) {
            jsonResponse(response, 400, { error: 'invalid_request' });
            return;
          }
          if ('password' in parsed.body) {
            if (typeof parsed.body['password'] !== 'string') {
              jsonResponse(response, 400, { error: 'invalid_request' });
              return;
            }
            user.password = parsed.body['password'];
            revokeUserSessions(user);
          }
          if (parsed.body['email_confirm'] === true) user.confirmed = true;
          if (isRecord(parsed.body['app_metadata'])) {
            user.appMetadata = { ...user.appMetadata, ...parsed.body['app_metadata'] };
          }
          jsonResponse(response, 200, recordFor(user));
        });
        return;
      }
      jsonResponse(response, 404, { error: 'not_found' });
      return;
    }
    jsonResponse(response, 404, { error: 'not_found' });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(LOCAL_AUTH_PORT, '127.0.0.1', resolve);
  });

  return {
    url: LOCAL_AUTH_URL,
    storage,
    observe: (listener) => {
      observers.add(listener);
      return () => {
        observers.delete(listener);
      };
    },
    revokeSessions: (identity) => {
      const user = users.get(identity.userId);
      if (!user) throw new Error('Unknown fixture identity');
      revokeUserSessions(user);
    },
    tokenFor: (identity, expiresIn) => {
      const known = identity.userId ? users.get(identity.userId) : undefined;
      if (known) return sign(known, expiresIn);
      return sign({
        userId: identity.userId,
        email: identity.email,
        password: null,
        confirmed: true,
        appMetadata: {},
        sessionEpoch: 0,
      }, expiresIn);
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
