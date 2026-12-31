import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { deferredInput, withCustomerRead, withCustomerWrite, type CustomerOperation } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { trimmedText, uuid } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { cashSessionResult, nonnegativeMinor } from './cash-session-result.js';

@Injectable()
export class CashSessionService {
  constructor(private readonly database: DatabaseService,
    private readonly rollout: RbacRolloutState = RbacRolloutState.disabled()) {}

  private operation(organizationHeader: unknown, siteId?: unknown): CustomerOperation {
    return { organizationHeader, resource: 'memberships', permission: 'payments.collect', siteId, rbacRollout: this.rollout };
  }
  private async select(tx: DatabaseTransaction, statement: SQL) {
    const [row] = await tx.execute<{ result: unknown }>(statement);
    return cashSessionResult(row?.result);
  }
  async current(user: AuthenticatedUser, org: unknown, site: unknown, budget?: IdentityReadBudget) {
    try {
      return await withCustomerRead(this.database, user, this.operation(org, site),
        (tx, scope) => this.select(tx, sql`SELECT private.cash_session_current(${scope.organizationId}::uuid,${uuid(site)}::uuid) AS result`),
        undefined, budget);
    } catch (error) { throw translateCustomerDatabaseError(error); }
  }
  async opening(user: AuthenticatedUser, org: unknown, site: unknown, input: unknown) {
    const deferred = deferredInput(() => nonnegativeMinor(bodyRecord(input, ['amountMinor']).amountMinor));
    try {
      return await withCustomerWrite(this.database, user, this.operation(org, site),
        (tx, scope) => this.select(tx, sql`SELECT private.prepare_cash_opening(${scope.organizationId}::uuid,${uuid(site)}::uuid,${deferred.value()}::bigint) AS result`), deferred.validate);
    } catch (error) { throw translateCustomerDatabaseError(error); }
  }
  async count(user: AuthenticatedUser, org: unknown, session: unknown, input: unknown) {
    const deferred = deferredInput(() => ({ session: uuid(session), amountMinor: nonnegativeMinor(bodyRecord(input, ['amountMinor']).amountMinor) }));
    try {
      return await withCustomerWrite(this.database, user, this.operation(org), (tx, scope) => {
        const body = deferred.value();
        return this.select(tx, sql`SELECT private.count_cash_session(${scope.organizationId}::uuid,${body.session}::uuid,${body.amountMinor}::bigint) AS result`);
      }, deferred.validate);
    } catch (error) { throw translateCustomerDatabaseError(error); }
  }
  async note(user: AuthenticatedUser, org: unknown, session: unknown, input: unknown) {
    const deferred = deferredInput(() => ({ session: uuid(session), note: trimmedText(bodyRecord(input, ['note']).note, 500) }));
    try {
      return await withCustomerWrite(this.database, user, this.operation(org), (tx, scope) => {
        const body = deferred.value();
        return this.select(tx, sql`SELECT private.note_cash_session_difference(${scope.organizationId}::uuid,${body.session}::uuid,${body.note}) AS result`);
      }, deferred.validate);
    } catch (error) { throw translateCustomerDatabaseError(error); }
  }
}
