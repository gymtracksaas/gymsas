import { authenticationFailures } from '../telemetry/telemetry.request.js';
import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { REQUEST_USER_KEY } from '../auth/supabase-jwt.guard.js';
import { PlatformAdminService } from './platform-admin.service.js';

@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(
    private readonly databaseService: DatabaseService,
    private readonly platformAdminService: PlatformAdminService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      user?: AuthenticatedUser;
    }>();
    const user = request[REQUEST_USER_KEY];
    if (!user?.id) {
      throw new UnauthorizedException('Not authenticated');
    }

    const eligible = await this.databaseService.withIdentity(
      user.id,
      (tx) => this.platformAdminService.isEligible(tx, user.id),
    );
    if (!eligible) {
      authenticationFailures.set(request, 'platform_admin_denied');
      throw new ForbiddenException('Platform Admin access required');
    }

    return true;
  }
}
