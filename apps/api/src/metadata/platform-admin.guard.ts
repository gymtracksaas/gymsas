import { CanActivate, ExecutionContext, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';

@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(private readonly database: DatabaseService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>();
    if (!request.user) throw new ForbiddenException('Platform admin required');
    let allowed: boolean;
    try {
      allowed = await this.database.withIdentity(request.user.id, async (tx) => {
        const rows = await tx.execute(sql`SELECT 1 FROM private.platform_admins
          WHERE auth_user_id = ${request.user!.id} AND revoked_at IS NULL LIMIT 1`);
        return rows.length > 0;
      });
    } catch {
      throw new ServiceUnavailableException('Authorization unavailable');
    }
    if (!allowed) throw new ForbiddenException('Platform admin required');
    return true;
  }
}
