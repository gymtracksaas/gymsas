import { lastMemberAnswer, type LastMemberAnswer } from './member-answer-projection.js';
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { customers } from '../database/schema/customers.schema.js';
import type { MemberQuery } from '../customer-domain/contracts/requests.js';
import { type Member, type Page, toMember } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { assertCustomerPermission, customerPredicate, readCustomerScope, resolveScope, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { organizationHeader, uuid } from '../customer-domain/validation/scalars.js';
import {
  canReadReminders,
  lastReminder,
  lastReminderCoGrants,
  recentReminders,
  type Reminder,
  type ReminderKind,
} from '../member-reminders/member-reminders.js';
import { feeHistoryColumn, type FeeHistory } from '../fees/fee-history.js';
import { feeDecisionColumn } from '../fees/fee-collection.js';
import { insuranceSummaryColumn, insuranceHistoryColumn, insuranceDuePredicate, insuranceEnabledColumn, type InsuranceHistory, type WithInsuranceSummary } from '../insurance/insurance-read.js';
import { memberArchived } from './member-archive.js';
import { requireMemberSite } from './member-site-access.js';
import { memberPageQuery, showsFirstPageOnly, type MemberMatchReason } from './member-search.js';
import {
  canReadMembershipSummary,
  membershipSummaryColumn,
  noMembershipPredicate,
  type WithMembershipSummary,
} from './membership-summary.js';

export const memberIncludes = ['reminders', 'membership-summary', 'profile'] as const;
type MemberInclude = (typeof memberIncludes)[number];

/**
 * `members.read` is the GYM-81 custom-role canary route binding, completed for
 * writes by GYM-90: every Member route now declares its exact action
 * permission. Sibling customer routes (plans, memberships, financial) still
 * declare none, so a custom role can never reach them until their own domain
 * ticket (GYM-91–93) declares and tests one.
 *
 * The rollout state is injected; its default (used by direct construction) is
 * the disabled state, so custom roles are denied unless a deployment has
 * explicitly activated `members.read`.
 */
@Injectable()
export class MembersReadService {
  constructor(
    database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
    @Optional() private readonly config?: ConfigService,
  ) {}

  async listForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; query: MemberQuery },
    budget?: IdentityReadBudget,
  ): Promise<Page<Member & { matchReason?: MemberMatchReason } & WithMembershipSummary & WithInsuranceSummary> & { autoArchive?: true; insuranceEnabled?: true }> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, query } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(scope, {
          resource: 'members',
          permission: 'members.read',
          ...(query.siteId === undefined ? {} : { siteId: query.siteId }),
        }, false, this.rbacRollout);
        const readsSummary = canReadMembershipSummary(scope, this.rbacRollout);
        if (query.coverage === 'none' && !readsSummary) {
          throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
        }
        if (query.siteId !== undefined) await requireMemberSite(tx, scope.organizationId, query.siteId);
        const autoArchive: { autoArchive?: true } = this.config?.get<unknown>('AUTO_ARCHIVE_ENABLED') === 'true'
          && scope.role === 'owner'
          ? { autoArchive: true }
          : {};
        const firstPageOnly = showsFirstPageOnly(query.q);
        if (firstPageOnly && (query.offset > 0 || query.afterId !== undefined)) {
          return { items: [], limit: query.limit, offset: query.offset, hasMore: false, ...autoArchive };
        }
        await reserveReadStatement(tx, budget);

        const filters: SQL[] = [customerPredicate(scope, customers), memberArchived(query.archived === true)];
        if (query.siteId !== undefined) filters.push(eq(customers.siteId, query.siteId));
        if (query.status !== undefined) filters.push(eq(customers.status, query.status));
        if (query.coverage === 'none') filters.push(noMembershipPredicate());
        if (query.insurance === 'due') filters.push(insuranceDuePredicate());
        const summary = query.include !== undefined && readsSummary;
        const insurance = query.include === 'search' || query.insurance === 'due';
        const rows = await memberPageQuery(tx, filters, query, {
          ...(summary ? { membershipSummary: membershipSummaryColumn() } : {}),
          ...(insurance ? { insuranceSummary: insuranceSummaryColumn() } : {}),
          ...(query.include === 'membership-summary' ? { insuranceEnabled: insuranceEnabledColumn() } : {}),
          forPanel: query.include === 'search',
        });
        const hasMore = !firstPageOnly && rows.length > query.limit;
        const items = rows.slice(0, query.limit).map(({ membershipSummary, insuranceSummary, insuranceEnabled: _insuranceEnabled, matchReason, ...member }) => ({
          ...toMember(member),
          ...(matchReason === null ? {} : { matchReason }),
          ...(summary ? { membershipSummary } : {}),
          ...(insurance && insuranceSummary !== null ? { insuranceSummary } : {}),
        }));
        return { items, limit: query.limit, offset: query.offset, hasMore, ...autoArchive,
          ...(rows.some((row) => row.insuranceEnabled === true) ? { insuranceEnabled: true } : {}) };
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async get(user: AuthenticatedUser, organizationId: string, memberId: string): Promise<Member> {
    return this.getForRequest(user, () => ({
      organizationId: organizationHeader(organizationId),
      memberId: uuid(memberId),
    }));
  }

  async getForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; memberId: string; include?: MemberInclude; insuranceAfterId?: string; feeAfterId?: string },
    budget?: IdentityReadBudget,
  ): Promise<Member & { reminders?: Reminder[] | null; insuranceHistory?: InsuranceHistory } & WithMembershipSummary & WithInsuranceSummary> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, memberId, include, insuranceAfterId, feeAfterId } = input();
        return readCustomerScope(tx, user, {
          organizationHeader: organizationId, resource: 'members',
          permission: 'members.read',
          rbacRollout: this.rbacRollout,
        }, async (tx, scope) => {
          await reserveReadStatement(tx, budget);
          const readsSummary = (include === 'membership-summary' || include === 'profile')
            && canReadMembershipSummary(scope, this.rbacRollout);
          const member = await this.findMember(tx, scope, memberId, readsSummary, include === 'profile', insuranceAfterId, feeAfterId);
          if (include !== 'reminders' && include !== 'profile') return member;
          if (!canReadReminders(scope, this.rbacRollout)) return { ...member, reminders: null };
          await reserveReadStatement(tx, budget);
          return { ...member, reminders: await recentReminders(tx, scope, member.id, this.rbacRollout) };
        });
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  private async findMember(tx: DatabaseTransaction, scope: CustomerScope, memberId: string, readsSummary: boolean, readsInsurance: boolean, insuranceAfterId: string | undefined, feeAfterId: string | undefined):
    Promise<Member & WithMembershipSummary & WithInsuranceSummary & { insuranceHistory?: InsuranceHistory; insuranceDue?: true; feeHistory?: FeeHistory; feesAvailable?: boolean; lastAnswer?: LastMemberAnswer | null }> {
    const chosen = and(customerPredicate(scope, customers), eq(customers.id, memberId));
    if (!readsSummary && !readsInsurance) {
      const [row] = await tx.select().from(customers).where(chosen);
      if (!row) throw new CustomerDomainError('NOT_FOUND');
      return toMember(row);
    }
    const [row] = await tx.select({ customer: customers,
      lastAnswer: readsInsurance ? lastMemberAnswer() : sql<null>`NULL::jsonb`,
      membershipSummary: readsSummary ? membershipSummaryColumn() : sql<null>`NULL::jsonb`,
      insuranceSummary: readsInsurance ? insuranceSummaryColumn() : sql<null>`NULL::jsonb`,
      feeHistory: readsInsurance ? feeHistoryColumn(feeAfterId) : sql<null>`NULL::jsonb`,
      feeDecision: readsInsurance ? feeDecisionColumn(customers.organizationId, customers.siteId, customers.id) : sql<null>`NULL::jsonb`,
      insuranceHistory: readsInsurance ? insuranceHistoryColumn(insuranceAfterId, scope.role === 'owner') : sql<null>`NULL::jsonb`,
      insuranceDue: readsInsurance ? insuranceDuePredicate() : sql<null>`NULL::boolean` })
      .from(customers).where(chosen);
    if (!row) throw new CustomerDomainError('NOT_FOUND');
    return { ...toMember(row.customer), ...(readsInsurance ? { lastAnswer: row.lastAnswer } : {}), ...(readsSummary ? { membershipSummary: row.membershipSummary } : {}),
      ...(readsInsurance && row.feeHistory ? { feeHistory: row.feeHistory, feesAvailable: row.feeDecision?.candidates.some(fee => fee.repeatable || !fee.paid) === true } : {}),
      ...(readsInsurance && row.insuranceSummary !== null && row.insuranceHistory !== null ? { insuranceSummary: row.insuranceSummary, insuranceHistory: row.insuranceHistory, ...(row.insuranceDue === true ? { insuranceDue: true } : {}) } : {}) };
  }

  async lastReminderForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; memberId: string; kind: ReminderKind },
    budget?: IdentityReadBudget,
  ): Promise<{ lastReminder: Reminder | null }> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, memberId, kind } = input();
        return readCustomerScope(tx, user, {
          organizationHeader: organizationId, resource: 'members',
          permission: 'members.read',
          alsoRequireAcross: lastReminderCoGrants(kind),
          rbacRollout: this.rbacRollout,
        }, async (tx, scope) => {
          await reserveReadStatement(tx, budget);
          return { lastReminder: await lastReminder(tx, scope, memberId, kind) };
        });
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }
}
