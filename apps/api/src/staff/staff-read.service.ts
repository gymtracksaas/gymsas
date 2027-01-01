import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { DatabaseService, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { accountPhotos } from '../database/schema/account-photos.schema.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { staffRoles } from '../database/schema/staff-roles.schema.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { assertCustomerPermission, readCustomerScope, resolveScope } from '../customer-domain/scope/customer-scope.js';
import type { StaffMember, StaffPage } from './staff.contracts.js';
import { loadActiveSiteIds, toStaffMember } from './staff-membership.js';
import { bindStaffAdminScope, type StaffQuery } from './staff-scope.js';
import { literalPrefixPattern } from '../customer-domain/validation/query.js';

const labelWhitespace = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

function staffSearchPredicate(search: string) {
  const pattern = `%${literalPrefixPattern(search)}`;
  const userId = sql`${staffMemberships.authUserId}::text`;
  const label = sql`coalesce(
    nullif(btrim(${staffMemberships.displayName}, ${labelWhitespace}), ''),
    nullif(btrim(${staffMemberships.contactEmail}, ${labelWhitespace}), ''),
    ${userId}
  )`;
  return sql`(${label} ilike ${pattern} escape '!' or ${userId} ilike ${pattern} escape '!' or (case when ${staffMemberships.role} = 'owner' then 'Propriétaire Owner' else 'Assistant' end) ilike ${pattern} escape '!')`;
}

@Injectable()
export class StaffReadService {
  constructor(
    database: DatabaseService,
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
  ) {}

  async listForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; query: StaffQuery },
    budget?: IdentityReadBudget,
  ): Promise<StaffPage> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, query } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(scope, { resource: 'staff' }, false);
        await bindStaffAdminScope(tx, scope);
        await reserveReadStatement(tx, budget);
        const rows = await tx
          .select({ membership: staffMemberships, customRoleName: staffRoles.name })
          .from(staffMemberships)
          .leftJoin(staffRoles, eq(staffMemberships.customRoleId, staffRoles.id))
          .where(
            and(
              eq(staffMemberships.organizationId, scope.organizationId),
              query.authUserId ? eq(staffMemberships.authUserId, query.authUserId) : undefined,
              query.search ? staffSearchPredicate(query.search) : undefined,
              query.excludeOwner ? sql`${staffMemberships.role} is distinct from 'owner'` : undefined,
              query.activeOnly ? isNull(staffMemberships.revokedAt) : undefined,
            ),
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
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async get(
    user: AuthenticatedUser,
    input: () => { organizationId: string; staffMembershipId: string },
    budget?: IdentityReadBudget,
  ): Promise<StaffMember> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, staffMembershipId } = input();
        return readCustomerScope(
          tx,
          user,
          {
            organizationHeader: organizationId,
            resource: 'staff',
          },
          async (tx, scope) => {
            await bindStaffAdminScope(tx, scope);
            await reserveReadStatement(tx, budget);
            const [row] = await tx
              .select({ membership: staffMemberships, customRoleName: staffRoles.name, photoVersion: accountPhotos.photoVersion, hasOpenCash:sql<boolean>`EXISTS(SELECT 1 FROM app.cash_sessions s WHERE s.organization_id=${staffMemberships.organizationId} AND s.person_auth_user_id=${staffMemberships.authUserId} AND s.closed_at IS NULL)` })
              .from(staffMemberships)
              .leftJoin(staffRoles, eq(staffMemberships.customRoleId, staffRoles.id))
              .leftJoin(accountPhotos, eq(accountPhotos.authUserId, staffMemberships.authUserId))
              .where(
                and(
                  eq(staffMemberships.organizationId, scope.organizationId),
                  eq(staffMemberships.id, staffMembershipId),
                ),
              );
            if (!row) throw new CustomerDomainError('NOT_FOUND');
            const siteIds = await loadActiveSiteIds(
              tx,
              scope.organizationId,
              [row.membership.id],
            );
            return {...toStaffMember(row.membership, siteIds.get(row.membership.id) ?? [], row.customRoleName, row.photoVersion),hasOpenCash:row.hasOpenCash};
          },
        );
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }
}
