import { ForbiddenException, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { DatabaseTransaction } from '../database/database.service.js';

export class PlatformAdminDenied extends ForbiddenException {}

@Injectable()
export class PlatformAdminService {
  async isEligible(
    tx: DatabaseTransaction,
    authUserId: string,
  ): Promise<boolean> {
    const [row] = await tx.execute<{ eligible: boolean }>(sql`
      SELECT ${platformAdminEligibility(authUserId)} AS eligible
    `);

    return row?.eligible === true;
  }

  async require(tx: DatabaseTransaction, authUserId: string): Promise<void> {
    if (!(await this.isEligible(tx, authUserId))) {
      throw new PlatformAdminDenied('Platform Admin access required');
    }
  }
}

export function platformAdminEligibility(authUserId: string) {
  return sql`EXISTS (
        SELECT 1
        FROM private.platform_admins
        WHERE auth_user_id = ${authUserId}
          AND revoked_at IS NULL
      )
  `;
}
