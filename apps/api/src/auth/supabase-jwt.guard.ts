import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { SupabaseJwtService } from './supabase-jwt.service.js';
import type { AuthenticatedUser } from './auth-user.js';

export const REQUEST_USER_KEY = 'user';

export function extractBearerToken(authorization: unknown): string | null {
  if (typeof authorization !== 'string') {
    return null;
  }
  if (authorization.slice(0, 6).toLowerCase() !== 'bearer') {
    return null;
  }
  let tokenStart = 6;
  if (!authorization.charAt(tokenStart) || authorization.charAt(tokenStart).trim() !== '') {
    return null;
  }
  while (tokenStart < authorization.length && authorization.charAt(tokenStart).trim() === '') {
    tokenStart += 1;
  }
  const token = authorization.slice(tokenStart).trim();
  return token ? token : null;
}

@Injectable()
export class SupabaseJwtGuard implements CanActivate {
  constructor(private readonly supabaseJwt: SupabaseJwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      headers?: Record<string, unknown>;
      user?: AuthenticatedUser;
    }>();

    const token = extractBearerToken(request.headers?.['authorization']);
    if (!token) {
      throw new UnauthorizedException('Not authenticated');
    }

    try {
      request.user = await this.supabaseJwt.verify(token);
    } catch (error) {
      if (error instanceof UnauthorizedException) {
        throw error;
      }
      throw new UnauthorizedException('Not authenticated');
    }
    return true;
  }
}
