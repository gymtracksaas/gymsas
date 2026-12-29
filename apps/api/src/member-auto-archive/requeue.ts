import type { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';

export function autoArchiveEnabled(config: ConfigService | undefined): boolean {
  return config?.get<unknown>('AUTO_ARCHIVE_ENABLED') === 'true';
}

export async function requeueMembersForAutoArchive(
  tx: DatabaseTransaction,
  config: ConfigService | undefined,
  organizationId: string,
  customerIds: readonly string[],
): Promise<void> {
  if (!autoArchiveEnabled(config)) return;
  const ids = [...new Set(customerIds)];
  if (ids.length === 0) return;
  await tx.execute(sql`
    SELECT private.requeue_member_auto_archive(
      ${organizationId}::uuid,
      string_to_array(${ids.join(',')}::text, ',')::uuid[]
    )
  `);
}
