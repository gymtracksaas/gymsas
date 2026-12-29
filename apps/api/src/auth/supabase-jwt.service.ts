import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, customFetch, errors, jwtVerify, type FetchImplementation } from 'jose';
import type { JWTPayload } from 'jose';
import { recordRequestMetric } from '../telemetry/telemetry.database.js';
import type { AuthenticatedUser } from './auth-user.js';

const EXPECTED_JWKS_PATH = '/auth/v1/.well-known/jwks.json';
const EXPECTED_AUDIENCE = 'authenticated';
const EXPECTED_ROLE = 'authenticated';
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function normalizeSupabaseUrl(supabaseUrl: string): string {
  let end = supabaseUrl.length;
  while (end > 0 && supabaseUrl[end - 1] === '/') end -= 1;
  return supabaseUrl.slice(0, end);
}

function buildJwksUrl(supabaseUrl: string): URL {
  const normalized = normalizeSupabaseUrl(supabaseUrl);
  return new URL(`${normalized}${EXPECTED_JWKS_PATH}`);
}

function expectedIssuer(supabaseUrl: string): string {
  return `${normalizeSupabaseUrl(supabaseUrl)}/auth/v1`;
}

class JwksUnavailable extends Error {}

export class VerificationFailure extends UnauthorizedException {
  constructor(readonly category: 'expired_token' | 'invalid_token') {
    super('Not authenticated');
  }
}

export class VerificationUnavailable extends ServiceUnavailableException {
  constructor(readonly category: 'jwks_unavailable' | 'verification_unavailable') {
    super({
      statusCode: 503,
      code: 'AUTH_SERVICE_UNAVAILABLE',
      message: 'Authentication service is unavailable',
    });
  }
}

function isPasswordMethod(entry: unknown): boolean {
  if (typeof entry === 'string') return entry === 'password';
  return typeof entry === 'object' && entry !== null && 'method' in entry &&
    entry.method === 'password';
}

const observedJwksFetch: FetchImplementation = async (url, options) => {
  const startedAt = performance.now();
  try {
    const response = await fetch(url, options);
    if (response.status !== 200) throw new JwksUnavailable();
    const keys: unknown = await response.json();
    const parsedResponse = Response.json(keys);
    recordRequestMetric('auth_jwks_refreshes', 1);
    return parsedResponse;
  } catch {
    recordRequestMetric('auth_jwks_fetch_errors', 1);
    throw new JwksUnavailable();
  } finally {
    recordRequestMetric('auth_jwks_fetch_ms', performance.now() - startedAt);
  }
};

/**
 * Verifies Supabase Auth access JWTs against the Supabase project's JWKS.
 *
 * Identity only: returns the subject/email/session. Role/org resolution
 * happens elsewhere (e.g. MeModule) and must not be added here.
 *
 * Tight contract for the Wave 1 login flow: jose enforces issuer and
 * audience, and tokens whose `role` claim is not 'authenticated' are
 * rejected (service-role or other privileged keys must never satisfy a
 * user-identity check).
 */
@Injectable()
export class SupabaseJwtService {
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null;

  constructor(private readonly configService: ConfigService) {}

  async verify(token: string): Promise<AuthenticatedUser> {
    const supabaseUrl = this.configService.get<string>('SUPABASE_URL');
    if (!supabaseUrl) {
      throw new VerificationUnavailable('verification_unavailable');
    }

    let jwksUrl: URL;
    try {
      jwksUrl = buildJwksUrl(supabaseUrl);
    } catch {
      throw new VerificationUnavailable('verification_unavailable');
    }

    if (!this.jwks) {
      this.jwks = createRemoteJWKSet(jwksUrl, { [customFetch]: observedJwksFetch });
    }

    const issuer = expectedIssuer(supabaseUrl);
    const startedAt = performance.now();
    let payload: JWTPayload;
    try {
      const verified = await jwtVerify(token, this.jwks, {
        issuer,
        audience: EXPECTED_AUDIENCE,
      });
      payload = verified.payload;
    } catch (error) {
      if (error instanceof errors.JWTExpired) throw new VerificationFailure('expired_token');
      if (error instanceof JwksUnavailable || error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid) {
        throw new VerificationUnavailable('jwks_unavailable');
      }
      if (error instanceof errors.JOSEError) {
        throw new VerificationFailure('invalid_token');
      }
      throw new VerificationUnavailable('verification_unavailable');
    } finally {
      recordRequestMetric('auth_jwt_ms', performance.now() - startedAt);
    }

    if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
      throw new VerificationFailure('invalid_token');
    }

    if (payload.role !== EXPECTED_ROLE) {
      throw new VerificationFailure('invalid_token');
    }

    if (typeof payload.session_id !== 'string' || !SESSION_ID.test(payload.session_id)) {
      throw new VerificationFailure('invalid_token');
    }

    const user: AuthenticatedUser = { id: payload.sub, sessionId: payload.session_id };
    if (typeof payload.email === 'string' && payload.email.length > 0) {
      user.email = payload.email;
    }
    if (typeof payload.iat === 'number' && Number.isFinite(payload.iat)) {
      user.issuedAt = payload.iat;
    }
    const appMetadata = payload['app_metadata'];
    if (appMetadata && typeof appMetadata === 'object' && !Array.isArray(appMetadata) &&
      Object.hasOwn(appMetadata, 'gymtrack_credential_generation') &&
      'gymtrack_credential_generation' in appMetadata) {
      const generation = appMetadata.gymtrack_credential_generation;
      if (typeof generation === 'number' && Number.isSafeInteger(generation) && generation > 0) {
        user.credentialGeneration = generation;
      }
    }
    const methods: unknown = payload['amr'];
    if (Array.isArray(methods) && !methods.some(isPasswordMethod)) {
      user.withoutPasswordSignIn = true;
    }
    return user;
  }
}
