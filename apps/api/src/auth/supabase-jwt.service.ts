import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, customFetch, jwtVerify, type FetchImplementation } from 'jose';
import type { JWTPayload } from 'jose';
import { recordRequestMetric } from '../telemetry/telemetry.database.js';
import type { AuthenticatedUser } from './auth-user.js';

const EXPECTED_JWKS_PATH = '/auth/v1/.well-known/jwks.json';
const EXPECTED_AUDIENCE = 'authenticated';
const EXPECTED_ROLE = 'authenticated';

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

const observedJwksFetch: FetchImplementation = async (url, options) => {
  const startedAt = performance.now();
  try {
    const response = await fetch(url, options);
    if (response.status === 200) recordRequestMetric('auth_jwks_refreshes', 1);
    else recordRequestMetric('auth_jwks_fetch_errors', 1);
    return response;
  } catch (error) {
    recordRequestMetric('auth_jwks_fetch_errors', 1);
    throw error;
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
      throw new UnauthorizedException('Not authenticated');
    }

    let jwksUrl: URL;
    try {
      jwksUrl = buildJwksUrl(supabaseUrl);
    } catch {
      throw new UnauthorizedException('Not authenticated');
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
    } catch {
      throw new UnauthorizedException('Not authenticated');
    } finally {
      recordRequestMetric('auth_jwt_ms', performance.now() - startedAt);
    }

    if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
      throw new UnauthorizedException('Not authenticated');
    }

    if (payload.role !== EXPECTED_ROLE) {
      throw new UnauthorizedException('Not authenticated');
    }

    const user: AuthenticatedUser = { id: payload.sub };
    if (typeof payload.email === 'string' && payload.email.length > 0) {
      user.email = payload.email;
    }
    if (typeof payload.session_id === 'string' && payload.session_id.length > 0) {
      user.sessionId = payload.session_id;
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
    return user;
  }
}
