import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { DatabaseService } from '../database/database.service.js';
import { customers } from '../database/schema/customers.schema.js';
import { memberInsert, memberUpdate, toMember } from '../customer-domain/index.js';
import type { Member } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import { createMember, patchMember } from '../customer-domain/validation/resources.js';
import { customerPredicate, deferredInput, withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import { requireMemberSite } from './member-site-access.js';

/**
 * Member writes for legacy Owner/Manager staff and, since GYM-90, for custom
 * roles holding the exact action permission. `POST /members` declares
 * `members.create` (site-scoped to the requested site) and
 * `PATCH /members/:memberId` declares `members.update`; a role holding only
 * `members.read` can never reach either route.
 *
 * Both routes additionally require `members.read` (`alsoRequire`): the
 * contracted echo reads the affected row back through the SELECT policy, which
 * stays keyed on `members.read` only. A write grant never implies general
 * read, so a write-only role is denied fail-closed with FORBIDDEN (decided
 * product behavior for the write-without-read boundary).
 *
 * The rollout state is injected; its default (used by direct construction) is
 * the disabled state, so custom roles are denied unless a deployment has
 * explicitly activated the write actions.
 */
@Injectable()
export class MembersWriteService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async create(user: AuthenticatedUser, organizationHeader: unknown, body: unknown): Promise<Member> {
    const deferred = deferredInput(() => createMember(body));
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader, resource: 'members',
        permission: 'members.create',
        alsoRequire: 'members.read',
        rbacRollout: this.rbacRollout,
        resolveSiteId: () => deferred.value().siteId,
      }, async (tx, scope) => {
        const input = deferred.value();
        await requireMemberSite(tx, scope.organizationId, input.siteId);
        const values = memberInsert(scope.organizationId, input);
        // Keep the SQL insert list aligned exactly with the runtime column grant.
        // PostgreSQL supplies id and both timestamps using their defaults.
        const [inserted] = await tx.execute(sql`
          INSERT INTO app.customers (
            organization_id, site_id, first_name, last_name, phone, email, status
          ) VALUES (
            ${values.organizationId}, ${values.siteId}, ${values.firstName},
            ${values.lastName}, ${values.phone}, ${values.email}, ${values.status}
          )
          RETURNING id
        `);
        const memberId = inserted?.['id'];
        if (typeof memberId !== 'string') throw new CustomerDomainError('INTERNAL_ERROR');

        const [row] = await tx.select().from(customers).where(and(
          customerPredicate(scope, customers), eq(customers.id, memberId),
        ));
        if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
        return toMember(row);
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async patch(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    rawMemberId: unknown,
    body: unknown,
  ): Promise<Member> {
    const deferred = deferredInput(() => ({
      memberId: uuid(rawMemberId),
      patch: patchMember(body),
    }));
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader, resource: 'members',
        permission: 'members.update',
        alsoRequire: 'members.read',
        rbacRollout: this.rbacRollout,
      }, async (tx, scope) => {
        const { memberId, patch } = deferred.value();
        const [row] = await tx.update(customers).set(memberUpdate(patch, new Date()))
          .where(and(eq(customers.id, memberId), customerPredicate(scope, customers)))
          .returning();
        if (!row) throw new CustomerDomainError('NOT_FOUND');
        return toMember(row);
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
