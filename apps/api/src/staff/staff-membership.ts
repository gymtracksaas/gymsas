import { and, eq, inArray, isNull, type SQL } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import { siteAssignments } from '../database/schema/site-assignments.schema.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import type { StaffMember } from './staff.contracts.js';

type StaffMembershipRow = typeof staffMemberships.$inferSelect;

/** Map a membership row plus its active site assignments to the public shape. */
export function toStaffMember(
  row: StaffMembershipRow,
  siteIds: readonly string[],
  customRoleName: string | null = null,
  photoVersion?: string | null,
): StaffMember {
  return {
    id: row.id,
    organizationId: row.organizationId,
    authUserId: row.authUserId,
    displayName: row.displayName,
    contactEmail: row.contactEmail,
    customRoleId: row.customRoleId,
    customRoleName,
    role: row.role,
    status: row.revokedAt === null ? 'active' : 'deactivated',
    revokedAt: row.revokedAt === null ? null : row.revokedAt.toISOString(),
    siteIds: [...siteIds],
    assignmentRevision: row.assignmentRevision,
    createdAt: row.createdAt.toISOString(),
    ...(photoVersion === undefined ? {} : { photoVersion }),
  };
}

/** Active (non-revoked) site assignments for the given memberships in one organization. */
export async function loadActiveSiteIds(
  tx: DatabaseTransaction,
  organizationId: string,
  membershipIds: readonly string[],
): Promise<Map<string, string[]>> {
  const byMembership = new Map<string, string[]>(
    membershipIds.map((id) => [id, []]),
  );
  if (membershipIds.length === 0) return byMembership;
  const predicates: SQL[] = [
    eq(siteAssignments.organizationId, organizationId),
    inArray(siteAssignments.staffMembershipId, [...membershipIds]),
    isNull(siteAssignments.revokedAt),
  ];
  const rows = await tx
    .select({
      staffMembershipId: siteAssignments.staffMembershipId,
      siteId: siteAssignments.siteId,
    })
    .from(siteAssignments)
    .where(and(...predicates));
  for (const row of rows) {
    byMembership.get(row.staffMembershipId)?.push(row.siteId);
  }
  return byMembership;
}
