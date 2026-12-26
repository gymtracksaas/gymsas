import { and, eq, isNull, sql } from 'drizzle-orm';

import type { DatabaseTransaction } from '../database/database.service.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';

export async function hasActiveProvisionedOwner(
  tx: DatabaseTransaction,
  owner: { organizationId: string; membershipId: string; authUserId: string },
): Promise<boolean> {
  await tx.execute(
    sql`SELECT set_config('gymtrack.admin_readiness_organization_id', ${owner.organizationId}, true)`,
  );
  const [membership] = await tx
    .select({ id: staffMemberships.id })
    .from(staffMemberships)
    .where(
      and(
        eq(staffMemberships.id, owner.membershipId),
        eq(staffMemberships.organizationId, owner.organizationId),
        eq(staffMemberships.authUserId, owner.authUserId),
        eq(staffMemberships.role, 'owner'),
        isNull(staffMemberships.revokedAt),
      ),
    )
    .limit(1);
  return Boolean(membership);
}
