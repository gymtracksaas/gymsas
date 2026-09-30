import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { SupabaseJwtService } from './supabase-jwt.service.js';
import type { AuthenticatedUser } from './auth-user.js';

export const REQUEST_USER_KEY = 'user';

function extractBearerToken(authorization: unknown): string | null {
  if (typeof authorization !== 'string') {
    return null;
  }
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return null;
  }
  const token = match[1]?.trim();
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
