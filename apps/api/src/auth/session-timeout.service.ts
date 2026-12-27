import { Injectable, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { DatabaseService } from '../database/database.service.js';
import type { AuthenticatedUser } from './auth-user.js';

@Injectable()
export class SessionTimeoutService {
  constructor(private readonly database: DatabaseService) {}

  async recordProtectedRequest(user: AuthenticatedUser): Promise<void> {
    if (!user.sessionId) throw expiredSession();
    try {
      const active = await this.database.withIdentityWrite(user.id, async (tx) => {
        const [row] = await tx.execute<{ active: boolean }>(sql`
          SELECT private.accept_session_activity(${user.sessionId}::uuid) AS active
        `);
        return row?.active === true;
      });
      if (!active) throw expiredSession();
    } catch (error) {
      if (error instanceof UnauthorizedException) throw error;
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'SESSION_STATUS_UNAVAILABLE',
        message: 'Session status is unavailable',
      });
    }
  }
}

function expiredSession(): UnauthorizedException {
  return new UnauthorizedException({
    statusCode: 401,
    code: 'SESSION_INVALIDATED',
    message: 'Session is no longer valid',
  });
}
