import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { JWTPayload } from 'jose';
import type { AuthenticatedUser } from './auth-user.js';

const EXPECTED_JWKS_PATH = '/auth/v1/.well-known/jwks.json';

function buildJwksUrl(supabaseUrl: string): URL {
  const normalized = supabaseUrl.replace(/\/+$/, '');
  return new URL(`${normalized}${EXPECTED_JWKS_PATH}`);
}

function expectedIssuer(supabaseUrl: string): string {
  return `${supabaseUrl.replace(/\/+$/, '')}/auth/v1`;
}

function projectRefFromSupabaseUrl(supabaseUrl: string): string | null {
  try {
    const host = new URL(supabaseUrl).hostname;
    const firstLabel = host.split('.')[0];
    return firstLabel ? firstLabel : null;
  } catch {
    return null;
  }
}

function isAudienceAcceptable(aud: unknown, projectRef: string | null): boolean {
  if (aud === undefined || aud === null || aud === '') {
    return true;
  }
  const values = Array.isArray(aud) ? aud : [aud];
  if (values.length === 0) {
    return true;
  }
  // Supabase access tokens commonly carry aud: 'authenticated'.
  // Some setups carry the project ref instead. Accept either.
  // Anything else is treated as a clear mismatch.
  return values.some((value) => value === 'authenticated' || (projectRef !== null && value === projectRef));
}

/**
 * Verifies Supabase Auth access JWTs against the Supabase project's JWKS.
 *
 * Identity only: returns the subject/email/session. Role/org resolution
 * happens elsewhere (e.g. MeModule) and must not be added here.
 *
 * Audience assumption: Supabase issues access tokens with either
 * `aud: 'authenticated'` or the project ref. Tokens carrying a different
 * audience are rejected; tokens without an audience are accepted because
 * jose only enforces `aud` when the caller opts in.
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
      this.jwks = createRemoteJWKSet(jwksUrl);
    }

    const issuer = expectedIssuer(supabaseUrl);
    let payload: JWTPayload;
    try {
      const verified = await jwtVerify(token, this.jwks, { issuer });
      payload = verified.payload;
    } catch {
      throw new UnauthorizedException('Not authenticated');
    }

    if (typeof payload.sub !== 'string' || payload.sub.length === 0) {
      throw new UnauthorizedException('Not authenticated');
    }

    if (!isAudienceAcceptable(payload.aud, projectRefFromSupabaseUrl(supabaseUrl))) {
      throw new UnauthorizedException('Not authenticated');
    }

    const user: AuthenticatedUser = { id: payload.sub };
    if (typeof payload.email === 'string' && payload.email.length > 0) {
      user.email = payload.email;
    }
    if (typeof payload.session_id === 'string' && payload.session_id.length > 0) {
      user.sessionId = payload.session_id;
    }
    return user;
  }
}
