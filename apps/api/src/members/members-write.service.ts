import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import { historyChanges } from '../admin-provisioning/history-changes.js';
import { DatabaseService } from '../database/database.service.js';
import { customers } from '../database/schema/customers.schema.js';
import { memberInsert, memberUpdate, toMember } from '../customer-domain/index.js';
import type { Member } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import { createMember, patchMember } from '../customer-domain/validation/resources.js';
import { customerPredicate, deferredInput, withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import { previousRequestColumn, recordCommand, replayDecision, type PreviousRequest } from '../payments/idempotency.js';
import { idempotencyKey } from '../payments/validation.js';
import { setMemberArchived } from './member-archive.js';
import {
  archiveMembersBatch,
  notifyOwnerLimitReached,
  readMemberLimitCandidates,
} from './member-limit.js';
import type { IdentityReadBudget } from '../database/database.service.js';
import { moveMemberSite } from './member-site-move.js';
import { requireMemberSite } from './member-site-access.js';
import {
  duplicateWarning,
  possibleDuplicatesColumn,
  recordConfirmedDuplicates,
  type FoundDuplicate,
  type PossibleDuplicates,
} from './possible-duplicates.js';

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
    @Optional() private readonly config?: ConfigService,
  ) {}

  async create(user: AuthenticatedUser, organizationHeader: unknown, body: unknown, rawKey?: unknown):
    Promise<Member | PossibleDuplicates> {
    const deferred = deferredInput(() => ({
      input: createMember(body),
      key: rawKey === undefined ? undefined : idempotencyKey(rawKey),
    }));
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader, resource: 'members',
        permission: 'members.create',
        alsoRequire: 'members.read',
        rbacRollout: this.rbacRollout,
        resolveSiteId: () => deferred.value().input.siteId,
      }, async (tx, scope) => {
        const { input, key } = deferred.value();
        await requireMemberSite(tx, scope.organizationId, input.siteId);
        const values = memberInsert(scope.organizationId, input);
        const command = key === undefined
          ? undefined
          : { organizationId: scope.organizationId, actorAuthUserId: user.id, operation: 'member.create', key };
        const saved = command === undefined && input.confirmedDuplicateIds === undefined
          ? undefined
          : (await tx.execute<{ previous: PreviousRequest; duplicates: FoundDuplicate[] | null }>(sql`
            SELECT ${command === undefined ? sql`NULL::jsonb` : previousRequestColumn(command)} AS previous,
              ${possibleDuplicatesColumn(scope, input, this.rbacRollout)} AS duplicates`))[0];
        const { resourceId, hash } = replayDecision(saved?.previous, {
          siteId: values.siteId,
          firstName: values.firstName,
          lastName: values.lastName,
          phone: values.phone,
          email: values.email,
          status: values.status,
        });
        if (resourceId !== undefined) {
          const [member] = await tx.select().from(customers)
            .where(and(eq(customers.id, resourceId), customerPredicate(scope, customers)));
          if (!member) throw new CustomerDomainError('NOT_FOUND');
          return toMember(member);
        }
        const warning = duplicateWarning(saved?.duplicates, input.confirmedDuplicateIds);
        if (warning) return warning;
        const [inserted] = await tx.execute<{
          id: string;
          organizationId: string;
          siteId: string;
          memberNumber: bigint | string;
          memberCode: number;
          fullName: string;
          firstName: string | null;
          lastName: string | null;
          phone: string | null;
          email: string | null;
          status: 'active' | 'inactive';
          createdAt: Date | string;
          updatedAt: Date | string;
        }>(sql`
          INSERT INTO app.customers (
            organization_id, site_id, full_name, first_name, last_name, phone, email, status
          ) VALUES (
            ${values.organizationId}, ${values.siteId}, ${values.fullName}, ${values.firstName},
            ${values.lastName}, ${values.phone}, ${values.email}, ${values.status}
          )
          RETURNING id, organization_id AS "organizationId", site_id AS "siteId",
            member_number AS "memberNumber", member_code AS "memberCode", full_name AS "fullName",
            first_name AS "firstName", last_name AS "lastName", phone, email, status,
            created_at AS "createdAt", updated_at AS "updatedAt"
        `);
        if (!inserted || inserted.organizationId !== scope.organizationId || inserted.siteId !== input.siteId) {
          throw new CustomerDomainError('INTERNAL_ERROR');
        }
        if (command) await recordCommand(tx, command, hash, 'member', inserted.id);
        await recordConfirmedDuplicates(tx, {
          organizationId: scope.organizationId, siteId: inserted.siteId, memberId: inserted.id, actorAuthUserId: user.id,
        }, saved?.duplicates, input.confirmedDuplicateIds);
        return toMember({
          ...inserted,
          memberNumber: BigInt(inserted.memberNumber),
          photoVersion: null,
          archivedAt: null,
          createdAt: inserted.createdAt instanceof Date ? inserted.createdAt : new Date(inserted.createdAt),
          updatedAt: inserted.updatedAt instanceof Date ? inserted.updatedAt : new Date(inserted.updatedAt),
        });
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  moveSite(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    memberId: unknown,
    key: unknown,
    body: unknown,
  ): Promise<Member> {
    return moveMemberSite(this.database, this.rbacRollout, user, { organizationHeader, memberId, key, body });
  }

  limitCandidates(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    budget?: IdentityReadBudget,
  ) {
    return readMemberLimitCandidates(this.database, this.rbacRollout, user, organizationHeader, budget);
  }

  archiveBatch(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    key: unknown,
    body: unknown,
  ) {
    return archiveMembersBatch(this.database, this.rbacRollout, user, { organizationHeader, key, body });
  }

  notifyLimitReached(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    body: unknown,
  ) {
    return notifyOwnerLimitReached(this.database, this.rbacRollout, user, organizationHeader, body);
  }

  setArchived(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    memberId: unknown,
    key: unknown,
    body: unknown,
    archived: boolean,
  ): Promise<Member> {
    return setMemberArchived(
      this.database, this.rbacRollout, user,
      { organizationHeader, memberId, key, body, archived },
      this.config,
    );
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
        const [previous] = await tx.select({
          fullName: customers.fullName,
          firstName: customers.firstName,
          lastName: customers.lastName,
          phone: customers.phone,
          email: customers.email,
          status: customers.status,
        }).from(customers).where(and(eq(customers.id, memberId), customerPredicate(scope, customers)));
        if (!previous) throw new CustomerDomainError('NOT_FOUND');
        const [row] = await tx.update(customers).set(memberUpdate(patch, new Date(), previous))
          .where(and(eq(customers.id, memberId), customerPredicate(scope, customers)))
          .returning();
        if (!row) throw new CustomerDomainError('NOT_FOUND');
        const { status: previousStatus } = previous;
        const legacyNamePatch = !Object.hasOwn(patch, 'fullName')
          && (Object.hasOwn(patch, 'firstName') || Object.hasOwn(patch, 'lastName'));
        const personal = legacyNamePatch
          ? historyChanges(
              { firstName: previous.firstName, lastName: previous.lastName, phone: previous.phone, email: previous.email },
              { firstName: row.firstName, lastName: row.lastName, phone: row.phone, email: row.email },
            )
          : historyChanges(
              { fullName: previous.fullName, phone: previous.phone, email: previous.email },
              { fullName: row.fullName, phone: row.phone, email: row.email },
            );
        const changes = historyChanges({ status: previousStatus }, { status: row.status });
        if (Object.keys(personal).length > 0 || Object.keys(changes).length > 0) {
          await recordAuditEvent(tx, {
            actorAuthUserId: user.id,
            eventType: 'member.updated',
            organizationId: scope.organizationId,
            resourceType: 'member',
            resourceId: row.id,
            metadata: { changes },
            history: { category: 'member', siteId: row.siteId, memberId: row.id, personal },
          });
        }
        return toMember(row);
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
