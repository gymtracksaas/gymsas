import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { AuthenticatedUser } from '../../auth/auth-user.js';
import type {
  DatabaseService,
  DatabaseTransaction,
} from '../../database/database.service.js';
import {
  organizations,
  siteAssignments,
  staffMemberships,
} from '../../database/schema/index.js';
import { acquireOrganizationMutex } from '../../admin-provisioning/organization-write-lock.js';
import { CustomerDomainError } from '../errors/customer-domain.error.js';
import { organizationHeader, uuid } from '../validation/scalars.js';

export type CustomerResource =
  | 'members'
  | 'membership-plans'
  | 'memberships'
  // Owner staff administration (GYM-85) shares this live-membership scope
  // resolution and the organization mutex, but is Owner-only for reads and
  // writes alike. It is not a customer resource; the staff module owns its
  // persistence.
  | 'staff';
export type CustomerScope = {
  organizationId: string;
  role: 'owner' | 'manager';
  siteIds: readonly string[];
  organizationStatus: 'active' | 'suspended' | 'provisioning';
};

async function resolveScope(
  tx: DatabaseTransaction,
  authUserId: string,
  organizationId: string,
): Promise<CustomerScope> {
  const [membership] = await tx
    .select({ id: staffMemberships.id, role: staffMemberships.role })
    .from(staffMemberships)
    .where(
      and(
        eq(staffMemberships.organizationId, organizationId),
        eq(staffMemberships.authUserId, authUserId),
        isNull(staffMemberships.revokedAt),
      ),
    );
  if (
    !membership ||
    (membership.role !== 'owner' && membership.role !== 'manager')
  )
    throw new CustomerDomainError('FORBIDDEN');
  const [organization] = await tx
    .select({ status: organizations.status })
    .from(organizations)
    .where(eq(organizations.id, organizationId));
  if (!organization) throw new CustomerDomainError('FORBIDDEN');
  const assignments =
    membership.role === 'manager'
      ? await tx
          .select({ siteId: siteAssignments.siteId })
          .from(siteAssignments)
          .where(
            and(
              eq(siteAssignments.organizationId, organizationId),
              eq(siteAssignments.staffMembershipId, membership.id),
              isNull(siteAssignments.revokedAt),
            ),
          )
      : [];
  return {
    organizationId,
    role: membership.role,
    organizationStatus: organization.status,
    siteIds: assignments.map((entry) => entry.siteId),
  };
}

export function assertCustomerPermission(
  scope: CustomerScope,
  resource: CustomerResource,
  write: boolean,
  siteId?: string,
): void {
  // Staff administration is Owner-only regardless of read or write (Round 1
  // Q5/Q14). Managers, Platform Admins without an Owner membership, and
  // deactivated staff never reach the staff directory or Deactivate path.
  if (resource === 'staff' && scope.role !== 'owner')
    throw new CustomerDomainError('FORBIDDEN');
  if (write && resource === 'membership-plans' && scope.role !== 'owner')
    throw new CustomerDomainError('FORBIDDEN');
  if (write && scope.organizationStatus !== 'active')
    throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
  if (
    resource !== 'membership-plans' &&
    siteId !== undefined &&
    scope.role === 'manager' &&
    !scope.siteIds.includes(siteId)
  )
    throw new CustomerDomainError('FORBIDDEN');
}

export function customerPredicate(
  scope: CustomerScope,
  columns: { organizationId: PgColumn; siteId?: PgColumn },
): SQL {
  const organization = eq(columns.organizationId, scope.organizationId);
  if (columns.siteId === undefined || scope.role === 'owner')
    return organization;
  return and(
    organization,
    scope.siteIds.length === 0
      ? sql`false`
      : inArray(columns.siteId, [...scope.siteIds]),
  )!;
}

export type CustomerOperation = {
  organizationHeader: unknown;
  resource: CustomerResource;
  siteId?: unknown;
};
function operationIdentity(
  user: AuthenticatedUser | undefined,
  operation: CustomerOperation,
) {
  if (!user) throw new CustomerDomainError('UNAUTHENTICATED');
  return {
    authUserId: uuid(user.id),
    organizationId: organizationHeader(operation.organizationHeader),
    siteId: operation.siteId === undefined ? undefined : uuid(operation.siteId),
  };
}

// Identity comes only from SupabaseJwtGuard + CurrentUser, never from a request body.
export async function withCustomerRead<T>(
  database: DatabaseService,
  user: AuthenticatedUser | undefined,
  operation: CustomerOperation,
  work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>,
): Promise<T> {
  const identity = operationIdentity(user, operation);
  return database.withIdentity(identity.authUserId, async (tx) => {
    const scope = await resolveScope(
      tx,
      identity.authUserId,
      identity.organizationId,
    );
    assertCustomerPermission(scope, operation.resource, false, identity.siteId);
    return work(tx, scope);
  });
}

export async function withCustomerWrite<T>(
  database: DatabaseService,
  user: AuthenticatedUser | undefined,
  operation: CustomerOperation,
  work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>,
): Promise<T> {
  const identity = operationIdentity(user, operation);
  return database.withIdentityWrite(identity.authUserId, async (tx) => {
    await acquireOrganizationMutex(tx, identity.organizationId);
    const scope = await resolveScope(
      tx,
      identity.authUserId,
      identity.organizationId,
    );
    assertCustomerPermission(scope, operation.resource, true, identity.siteId);
    return work(tx, scope);
  });
}
