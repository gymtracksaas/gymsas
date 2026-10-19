import { Injectable } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import { auditEvents } from '../database/schema/audit-events.schema.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import type { DeactivateStaffOutcome, StaffMember } from './staff.contracts.js';
import { loadActiveSiteIds, toStaffMember } from './staff-membership.js';
import { bindStaffAdminScope } from './staff-scope.js';

type StaffMembershipRow = typeof staffMemberships.$inferSelect;

@Injectable()
export class StaffWriteService {
  constructor(private readonly database: DatabaseService) {}

  /**
   * Deactivate a Manager staff account in the caller's own organization.
   *
   * Access is stopped by setting `revoked_at`, the signal `resolveScope`, the
   * me-context read and every staff-scoped RLS policy already honor, so a
   * still-valid JWT is denied on its next protected request. The write and its
   * audit event share one transaction and one organization mutex.
   */
  async deactivate(
    user: AuthenticatedUser,
    organizationId: string,
    staffMembershipId: string,
  ): Promise<DeactivateStaffOutcome> {
    return withCustomerWrite(
      this.database,
      user,
      { organizationHeader: organizationId, resource: 'staff' },
      async (tx, scope) => {
        await bindStaffAdminScope(tx, scope);
        const [existing] = await tx
          .select()
          .from(staffMemberships)
          .where(
            and(
              eq(staffMemberships.organizationId, scope.organizationId),
              eq(staffMemberships.id, staffMembershipId),
            ),
          );
        if (!existing) throw new CustomerDomainError('NOT_FOUND');

        // Self / sole protected Owner: an organization has at most one active
        // Owner, so an Owner row in the caller's own organization is the
        // caller. It is refused here and again by the RLS policy's
        // `role IS DISTINCT FROM 'owner'` condition. Round 1 Q12/Q13: no
        // transfer.
        if (existing.role === 'owner')
          throw new CustomerDomainError('FORBIDDEN');

        // Already deactivated: a safe no-op with the same observable outcome.
        if (existing.revokedAt !== null) {
          return {
            staff: await this.materialize(tx, scope.organizationId, existing),
            changed: false,
          };
        }

        // Deactivation targets every non-Owner staff row (legacy Manager and
        // custom-role alike). The predicate is NULL-safe: custom-role staff
        // carry `role IS NULL`, and `role <> 'owner'` would evaluate to NULL for
        // them, silently matching zero rows and reporting a misleading
        // `changed: false`. The RLS policy uses the same `IS DISTINCT FROM`
        // predicate, so the application and database agree.
        const [updated] = await tx
          .update(staffMemberships)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(staffMemberships.organizationId, scope.organizationId),
              eq(staffMemberships.id, staffMembershipId),
              sql`${staffMemberships.role} IS DISTINCT FROM 'owner'`,
              isNull(staffMemberships.revokedAt),
            ),
          )
          .returning();

        if (!updated) {
          // A concurrent deactivation won the row. Re-read and report the same
          // terminal state instead of failing or re-enabling access.
          const [current] = await tx
            .select()
            .from(staffMemberships)
            .where(
              and(
                eq(staffMemberships.organizationId, scope.organizationId),
                eq(staffMemberships.id, staffMembershipId),
              ),
            );
          if (!current) throw new CustomerDomainError('NOT_FOUND');
          return {
            staff: await this.materialize(tx, scope.organizationId, current),
            changed: false,
          };
        }

        await tx.insert(auditEvents).values({
          actorAuthUserId: user.id,
          eventType: 'staff_membership.deactivated',
          organizationId: scope.organizationId,
          resourceType: 'staff_membership',
          resourceId: updated.id,
          metadata: { role: updated.role },
        });

        return {
          staff: await this.materialize(tx, scope.organizationId, updated),
          changed: true,
        };
      },
    );
  }

  private async materialize(
    tx: DatabaseTransaction,
    organizationId: string,
    row: StaffMembershipRow,
  ): Promise<StaffMember> {
    const siteIds = await loadActiveSiteIds(tx, organizationId, [row.id]);
    return toStaffMember(row, siteIds.get(row.id) ?? []);
  }
}
