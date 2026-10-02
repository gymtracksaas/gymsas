import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { DatabaseTransaction } from '../database/database.service.js';

@Injectable()
export class PlatformAdminService {
  async isEligible(
    tx: DatabaseTransaction,
    authUserId: string,
  ): Promise<boolean> {
    const rows = (await tx.execute(sql`
      SELECT EXISTS (
        SELECT 1
        FROM private.platform_admins
        WHERE auth_user_id = ${authUserId}
          AND revoked_at IS NULL
      ) AS eligible
    `)) as unknown as Array<{ eligible: boolean }>;

    return rows[0]?.eligible === true;
  }
}
