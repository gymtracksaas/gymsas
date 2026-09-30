import { ExecutionContext, createParamDecorator } from '@nestjs/common';
import { REQUEST_USER_KEY } from './supabase-jwt.guard.js';
import type { AuthenticatedUser } from './auth-user.js';

export const CurrentUser = createParamDecorator(
  (
    key: keyof AuthenticatedUser | undefined,
    ctx: ExecutionContext,
  ): AuthenticatedUser | AuthenticatedUser[keyof AuthenticatedUser] | undefined => {
    const request = ctx.switchToHttp().getRequest<Record<string, unknown>>();
    const user = request[REQUEST_USER_KEY] as AuthenticatedUser | undefined;
    if (!user) {
      return undefined;
    }
    if (key !== undefined) {
      return user[key];
    }
    return user;
  },
);
