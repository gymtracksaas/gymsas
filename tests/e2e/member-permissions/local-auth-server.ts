/**
 * Minimal Supabase Auth stand-in for the local GYM-90 browser acceptance run.
 *
 * The application verifies a session in two independent places, and this
 * server satisfies both through the real, unmodified verification code:
 *
 *  - The web (`apps/web/src/lib/supabase/server.ts`) calls
 *    `supabase.auth.getClaims()`. With an RS256 token that carries a `kid`,
 *    auth-js fetches the project's JWKS and verifies the signature locally.
 *  - The API (`apps/api/src/auth/supabase-jwt.service.ts`) calls `jwtVerify()`
 *    against `createRemoteJWKSet(`${SUPABASE_URL}/auth/v1/.well-known/jwks.json`)`,
 *    with issuer `${SUPABASE_URL}/auth/v1`, audience `authenticated` and a
 *    `role` claim of `authenticated`.
 *
 * Both read the same JWKS document, so one local endpoint serves both, and
 * the password grant lets the real browser sign-in form be used unchanged.
 *
 * This is a test fixture, never a credential store: it signs tokens for the
 * synthetic fixture identities only, and the harness starts and stops it.
 */
import { createSign, generateKeyPairSync } from 'node:crypto';
import { createServer, type Server, type ServerResponse } from 'node:http';

export type FixtureIdentity = {
  /** The synthetic auth user id, which is also the JWT subject. */
  userId: string;
  email: string;
};

export type LocalAuthServer = {
  /** Base URL to use as SUPABASE_URL / NEXT_PUBLIC_SUPABASE_URL. */
  url: string;
  /** Mint a signed access token for a fixture identity. */
  tokenFor: (identity: FixtureIdentity) => string;
  close: () => Promise<void>;
};

/**
 * The fixed loopback port the local auth server listens on.
 *
 * The port is fixed rather than ephemeral because the browser bundle inlines
 * `NEXT_PUBLIC_SUPABASE_URL` at build time, while the API resolves its JWT
 * issuer from the runtime `SUPABASE_URL`. Both must name the same origin, so
 * the harness pins it and the web is built against it.
 */
export const LOCAL_AUTH_PORT = 5599;
export const LOCAL_AUTH_URL = `http://127.0.0.1:${LOCAL_AUTH_PORT}`;

const KEY_ID = 'gymtrack-local-fixture-key';
/** Any non-empty value works: the fixture server never checks the apikey. */
export const LOCAL_PUBLISHABLE_KEY = 'local-fixture-publishable-key';

function base64Url(value: Buffer | string): string {
  const base64 = Buffer.from(value).toString('base64');
  // The padding is stripped without a regular expression: an anchored
  // repetition over a long string backtracks super-linearly.
  let end = base64.length;
  while (end > 0 && base64[end - 1] === '=') end -= 1;
  return base64.slice(0, end).replace(/\+/g, '-').replace(/\//g, '_');
}

function jsonResponse(response: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
  });
  response.end(payload);
}

/**
 * Start the local auth server on the fixed loopback port.
 *
 * `identities` maps a fixture email to its synthetic auth user id, so a
 * password sign-in through the real form resolves to the seeded membership.
 */
export async function startLocalAuthServer(
  identities: ReadonlyMap<string, string>,
): Promise<LocalAuthServer> {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = publicKey.export({ format: 'jwk' }) as Record<string, unknown>;
  const jwks = { keys: [{ ...jwk, kid: KEY_ID, alg: 'RS256', use: 'sig' }] };

  const sign = (subject: string, email: string): string => {
    const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: KEY_ID }));
    const body = base64Url(
      JSON.stringify({
        sub: subject,
        email,
        role: 'authenticated',
        aud: 'authenticated',
        iss: `${LOCAL_AUTH_URL}/auth/v1`,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
        session_id: 'local-fixture-session',
      }),
    );
    const signer = createSign('RSA-SHA256');
    signer.update(`${header}.${body}`);
    signer.end();
    return `${header}.${body}.${base64Url(signer.sign(privateKey))}`;
  };

  const server: Server = createServer((request, response) => {
    // The browser sign-in form calls the auth server cross-origin. Supabase's
    // client sends `x-supabase-api-version` on its preflight, so that header
    // must be allowed explicitly.
    response.setHeader('access-control-allow-origin', request.headers.origin ?? '*');
    response.setHeader(
      'access-control-allow-headers',
      'authorization, apikey, content-type, x-supabase-api-version, x-client-info',
    );
    response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
    response.setHeader('access-control-max-age', '600');
    if (request.method === 'OPTIONS') {
      response.writeHead(204);
      response.end();
      return;
    }

    const url = new URL(request.url ?? '/', LOCAL_AUTH_URL);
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
      void readBody(request).then((raw) => {
        let email = 'unknown@example.test';
        let subject = '';
        try {
          const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
          if (typeof parsed.email === 'string') email = parsed.email;
          if (typeof parsed.subject === 'string') subject = parsed.subject;
        } catch {
          jsonResponse(response, 400, { error: 'invalid_request' });
          return;
        }
        const resolved = subject.length > 0 ? subject : identities.get(email);
        if (!resolved) {
          jsonResponse(response, 400, {
            error: 'invalid_grant',
            error_description: 'No fixture identity for this email.',
          });
          return;
        }
        const accessToken = sign(resolved, email);
        const expiresAt = Math.floor(Date.now() / 1000) + 3600;
        jsonResponse(response, 200, {
          access_token: accessToken,
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: expiresAt,
          refresh_token: `local-refresh-${resolved}`,
          user: {
            id: resolved,
            aud: 'authenticated',
            role: 'authenticated',
            email,
            app_metadata: { provider: 'email', providers: ['email'] },
            user_metadata: {},
            identities: [],
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
        });
      });
      return;
    }
    if (url.pathname === '/auth/v1/logout') {
      jsonResponse(response, 204, {});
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
    tokenFor: (identity) => sign(identity.userId, identity.email),
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function readBody(request: import('node:http').IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}
