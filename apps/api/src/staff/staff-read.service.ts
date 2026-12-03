import { HttpException, Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { DatabaseService } from '../database/database.service.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { staffRoles } from '../database/schema/staff-roles.schema.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { assertCustomerPermission, resolveScope, withCustomerRead } from '../customer-domain/scope/customer-scope.js';
import type { StaffMember, StaffPage } from './staff.contracts.js';
import { loadActiveSiteIds, toStaffMember } from './staff-membership.js';
import { bindStaffAdminScope, type StaffQuery } from './staff-scope.js';

@Injectable()
export class StaffReadService {
  constructor(
    private readonly database: DatabaseService,
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
  ) {}

  async listForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; query: StaffQuery },
  ): Promise<StaffPage> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, query } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(scope, { resource: 'staff' }, false);
        await bindStaffAdminScope(tx, scope);
        const rows = await tx
          .select({ membership: staffMemberships, customRoleName: staffRoles.name })
          .from(staffMemberships)
          .leftJoin(staffRoles, eq(staffMemberships.customRoleId, staffRoles.id))
          .where(
            query.authUserId
              ? and(eq(staffMemberships.organizationId, scope.organizationId), eq(staffMemberships.authUserId, query.authUserId))
              : eq(staffMemberships.organizationId, scope.organizationId),
          )
          .orderBy(asc(staffMemberships.createdAt), asc(staffMemberships.id))
          .limit(query.limit + 1)
          .offset(query.offset);
        const hasMore = rows.length > query.limit;
        const page = rows.slice(0, query.limit);
        const siteIds = await loadActiveSiteIds(
          tx,
          scope.organizationId,
          page.map((row) => row.membership.id),
        );
        return {
          items: page.map((row) =>
            toStaffMember(row.membership, siteIds.get(row.membership.id) ?? [], row.customRoleName),
          ),
          limit: query.limit,
          offset: query.offset,
          hasMore,
        };
      });
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw new HttpException(error.getResponse(), error.getStatus());
      throw translateCustomerDatabaseError(error);
    }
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
        await bindStaffAdminScope(tx, scope);
        const [row] = await tx
          .select({ membership: staffMemberships, customRoleName: staffRoles.name })
          .from(staffMemberships)
          .leftJoin(staffRoles, eq(staffMemberships.customRoleId, staffRoles.id))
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
          [row.membership.id],
        );
        return toStaffMember(row.membership, siteIds.get(row.membership.id) ?? [], row.customRoleName);
      },
    );
  }
}
