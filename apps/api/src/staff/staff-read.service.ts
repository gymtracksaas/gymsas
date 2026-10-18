import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { DatabaseService } from '../database/database.service.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { withCustomerRead } from '../customer-domain/scope/customer-scope.js';
import type { StaffMember, StaffPage } from './staff.contracts.js';
import { loadActiveSiteIds, toStaffMember } from './staff-membership.js';
import { bindStaffAdminScope, type StaffQuery } from './staff-scope.js';

@Injectable()
export class StaffReadService {
  constructor(private readonly database: DatabaseService) {}

  async list(
    user: AuthenticatedUser,
    organizationId: string,
    query: StaffQuery,
  ): Promise<StaffPage> {
    return withCustomerRead(
      this.database,
      user,
      { organizationHeader: organizationId, resource: 'staff' },
      async (tx, scope) => {
        await bindStaffAdminScope(tx, scope.organizationId);
        const rows = await tx
          .select()
          .from(staffMemberships)
          .where(eq(staffMemberships.organizationId, scope.organizationId))
          .orderBy(asc(staffMemberships.createdAt), asc(staffMemberships.id))
          .limit(query.limit + 1)
          .offset(query.offset);
        const hasMore = rows.length > query.limit;
        const page = rows.slice(0, query.limit);
        const siteIds = await loadActiveSiteIds(
          tx,
          scope.organizationId,
          page.map((row) => row.id),
        );
        return {
          items: page.map((row) =>
            toStaffMember(row, siteIds.get(row.id) ?? []),
          ),
          limit: query.limit,
          offset: query.offset,
          hasMore,
        };
      },
    );
  }

  async get(
    user: AuthenticatedUser,
    organizationId: string,
    staffMembershipId: string,
  ): Promise<StaffMember> {
    return withCustomerRead(
      this.database,
      user,
      { organizationHeader: organizationId, resource: 'staff' },
      async (tx, scope) => {
        await bindStaffAdminScope(tx, scope.organizationId);
        const [row] = await tx
          .select()
          .from(staffMemberships)
          .where(
            and(
              eq(staffMemberships.organizationId, scope.organizationId),
              eq(staffMemberships.id, staffMembershipId),
            ),
          );
        // A guessed id from another organization is indistinguishable from an
        // unknown id: the directory policy only exposes this organization.
        if (!row) throw new CustomerDomainError('NOT_FOUND');
        const siteIds = await loadActiveSiteIds(
          tx,
          scope.organizationId,
          [row.id],
        );
        return toStaffMember(row, siteIds.get(row.id) ?? []);
      },
    );
  }
}
