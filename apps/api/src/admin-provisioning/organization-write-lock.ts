import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import { eq, sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import { organizations } from '../database/schema/organizations.schema.js';

// Shared serialization seam for later lifecycle and membership mutations.
export async function acquireOrganizationMutex(
  tx: DatabaseTransaction,
  organizationId: string,
): Promise<void> {
  await runObservedDatabaseTransaction('organization_mutex', async () => tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${organizationId}::uuid::text, 230026))`,
  ));
}

export async function lockOrganizationForAdminWrite(
  tx: DatabaseTransaction,
  organizationId: string,
): Promise<typeof organizations.$inferSelect | undefined> {
  await acquireOrganizationMutex(tx, organizationId);
  const [organization] = await tx
    .select()
    .from(organizations)
    .where(eq(organizations.id, organizationId))
    .for('update');
  return organization;
}
