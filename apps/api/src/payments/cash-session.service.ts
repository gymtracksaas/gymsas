import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { deferredInput, withCustomerRead, withCustomerWrite, type CustomerOperation } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { enumValue, trimmedText, uuid } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { cashPin, withCashGate } from './cash-code.js';
import { cashSessionCommandResult, cashSessionDetails, cashSessionResult, nonnegativeMinor } from './cash-session-result.js';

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
        async (tx, scope) => {
          const [row] = await tx.execute<{ result: unknown }>(sql`SELECT private.cash_session_details(${scope.organizationId}::uuid,${uuid(site)}::uuid) || jsonb_build_object('returns',private.cash_drawer_return_list(${scope.organizationId}::uuid,${uuid(site)}::uuid)->'items') AS result`);
          return cashSessionDetails(row?.result);
        },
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
  private async command(tx: DatabaseTransaction, statement: SQL) {
    const [row] = await tx.execute<{ result: unknown }>(statement);
    return cashSessionCommandResult(row?.result);
  }
  async adjust(user: AuthenticatedUser, org: unknown, session: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const b = bodyRecord(input, ['requestId','action','giverId','amountMinor','relatedId','reason']);
      return { session: uuid(session), requestId: uuid(b.requestId), action: enumValue(['added','cancelled_opening','cancelled_addition','contested'] as const)(b.action),
        giver: b.giverId == null ? null : uuid(b.giverId), amount: b.amountMinor == null ? null : nonnegativeMinor(b.amountMinor),
        related: b.relatedId == null ? null : uuid(b.relatedId), reason: trimmedText(b.reason,500) };
    });
    try {
      return await withCustomerWrite(this.database,user,this.operation(org), (tx,scope) => {
        const b=deferred.value();
        return this.command(tx,sql`SELECT private.cash_session_adjustment(${scope.organizationId}::uuid,${b.session}::uuid,${b.requestId}::uuid,${b.action},${b.giver}::uuid,${b.amount}::bigint,${b.related}::uuid,${b.reason}) AS result`);
      },deferred.validate);
    } catch(error) { throw translateCustomerDatabaseError(error); }
  }
  async authorizeReturn(user: AuthenticatedUser, org: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const b=bodyRecord(input,['paymentId','staffMembershipId','siteId','amountMinor','requestId','pin']);
      return { payment:uuid(b.paymentId), staff:uuid(b.staffMembershipId), site:uuid(b.siteId), amount:nonnegativeMinor(b.amountMinor), request:uuid(b.requestId), pin:b.pin===undefined?null:cashPin(b.pin) };
    });
    try {
      return await withCashGate(this.database,user,{ organizationHeader:org,resource:'membership-deadlines' },()=>deferred.value().pin,
        async()=>({applies:true}), (tx,scope)=>{
          const b=deferred.value();
          return this.command(tx,sql`SELECT private.authorize_cash_drawer_return(${scope.organizationId}::uuid,${b.payment}::uuid,${b.staff}::uuid,${b.site}::uuid,${b.amount}::bigint,${b.request}::uuid) AS result`);
        },deferred.validate);
    } catch(error) { throw translateCustomerDatabaseError(error); }
  }
  async confirmReturn(user: AuthenticatedUser, org:unknown, authorization:unknown,input:unknown) {
    const deferred=deferredInput(()=>{
      const b=bodyRecord(input,['openingMinor','pin']);
      return { id:uuid(authorization),opening:b.openingMinor==null?null:nonnegativeMinor(b.openingMinor),pin:b.pin===undefined?null:cashPin(b.pin) };
    });
    try {
      return await withCashGate(this.database,user,this.operation(org),()=>deferred.value().pin,async()=>({applies:true}),(tx,scope)=>{
        const b=deferred.value();
        return this.command(tx,sql`SELECT private.confirm_cash_drawer_return(${scope.organizationId}::uuid,${b.id}::uuid,${b.opening}::bigint) AS result`);
      },deferred.validate);
    } catch(error) { throw translateCustomerDatabaseError(error); }
  }
  async revokeReturn(user:AuthenticatedUser,org:unknown,authorization:unknown,input:unknown) {
    const deferred=deferredInput(()=>{bodyRecord(input,[]);return uuid(authorization);});
    try {
      return await withCustomerWrite(this.database,user,{organizationHeader:org,resource:'membership-deadlines'},
        (tx,scope)=>this.command(tx,sql`SELECT private.revoke_cash_drawer_return(${scope.organizationId}::uuid,${deferred.value()}::uuid) AS result`),deferred.validate);
    } catch(error) { throw translateCustomerDatabaseError(error); }
  }

}
