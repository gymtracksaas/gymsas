import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { queryRecord } from '../customer-domain/validation/query.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { assertActiveOrganization, isCustomerPermissionEffective, resolveScope, deferredInput, withCustomerRead, withCustomerWrite, type CustomerOperation } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { enumValue, organizationHeader, trimmedText, uuid } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { cashPin, withCashGate } from './cash-code.js';
import { cashHandoverList, cashSessionCommandResult, cashSessionDetails, cashSessionResult, nonnegativeMinor } from './cash-session-result.js';

@Injectable()
export class CashSessionService {
  constructor(private readonly database: DatabaseService,
    private readonly rollout: RbacRolloutState = RbacRolloutState.disabled(),
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database)) {}

  private operation(organizationHeader: unknown, siteId?: unknown): CustomerOperation {
    return { organizationHeader, resource: 'memberships', permission: 'payments.collect', siteId, rbacRollout: this.rollout };
  }
  private async select(tx: DatabaseTransaction, statement: SQL) {
    const [row] = await tx.execute<{ result: unknown }>(statement);
    return cashSessionResult(row?.result);
  }
  async current(user: AuthenticatedUser, org: unknown, site: unknown, budget?: IdentityReadBudget) {
    try {
      const details = await withCustomerRead(this.database, user, this.operation(org, site),
        async (tx, scope) => {
          const [row] = await tx.execute<{ result: unknown }>(sql`SELECT private.cash_session_details(${scope.organizationId}::uuid,${uuid(site)}::uuid) || jsonb_build_object('returns',private.cash_drawer_return_list(${scope.organizationId}::uuid,${uuid(site)}::uuid)->'items','lateOverview',private.cash_late_overview(${scope.organizationId}::uuid,${uuid(site)}::uuid),'needsLateNotice',private.cash_late_notice_needed(${scope.organizationId}::uuid)) AS result`);
          return cashSessionDetails(row?.result);
        },
        undefined, budget);
      if (details.needsLateNotice) {
        try {
          await this.credentialGate.withAllowedIdentityWrite(user, async tx => {
            await tx.execute(sql`SELECT private.sync_cash_late_notices(${organizationHeader(org)}::uuid)`);
          });
        } catch { return details; }
      }
      return details;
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

  async handovers(user: AuthenticatedUser, org: unknown, site: unknown, input: unknown, budget?: IdentityReadBudget) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async tx => {
        const organizationId = organizationHeader(org);
        const scope = await resolveScope(tx, user.id, organizationId);
        assertActiveOrganization(scope);
        const siteId = uuid(site);
        const permitted = (permission: 'payments.collect' | 'cash.handover.read') =>
          isCustomerPermissionEffective(scope, {resource: 'memberships', permission, siteId}, this.rollout);
        const own = permitted('payments.collect');
        const other = scope.role === 'owner' || (scope.role === 'custom' && permitted('cash.handover.read'));
        if (!own && !other) throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
        const query = queryRecord(input, ['before','status']);
        const before = query.before === undefined ? null : uuid(query.before);
        const status = query.status === undefined ? 'all' : enumValue(['all','awaiting','confirmed','reopened'] as const)(query.status);
        await reserveReadStatement(tx, budget);
        const [row] = await tx.execute<{ result: unknown }>(sql`SELECT private.cash_handover_list(${organizationId}::uuid,${siteId}::uuid,${before}::uuid,${status},${other}) AS result`);
        return cashHandoverList(row?.result);
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async handover(user: AuthenticatedUser, org: unknown, session: unknown, input: unknown) {
    const deferred = deferredInput(() => {
      const b = bodyRecord(input, ['requestId','round','action','amountMinor','note']);
      const action = enumValue(['confirmed','reopened','counted','noted'] as const)(b.action);
      const round = b.round;
      if (typeof round !== 'number' || !Number.isInteger(round) || round < 1 || round >= 2147483647) invalidRequest();
      const amount = b.amountMinor === undefined ? null : nonnegativeMinor(b.amountMinor);
      const note = b.note === undefined ? null : trimmedText(b.note,500);
      if ((action === 'counted') !== (amount !== null) || (action === 'noted' || action === 'reopened') !== (note !== null)) invalidRequest();
      return { session: uuid(session), request: uuid(b.requestId), round, action, amount, note };
    });
    try {
      return await withCustomerWrite(this.database, user, this.operation(org), (tx, scope) => {
        const b=deferred.value();
        return this.command(tx,sql`SELECT private.cash_handover_command(${scope.organizationId}::uuid,${b.session}::uuid,${b.request}::uuid,${b.round}::integer,${b.action},${b.amount}::bigint,${b.note}) AS result`);
      },deferred.validate);
    } catch(error) { throw translateCustomerDatabaseError(error); }
  }

  async closingTime(user: AuthenticatedUser, org: unknown, site: unknown, input: unknown) {
    const deferred=deferredInput(()=>{
      const raw=bodyRecord(input,['closingTime']).closingTime;
      if(typeof raw!=='string'||!/^(0[0-9]|1[0-9]|2[0-3]):[0-5][0-9]$/.test(raw))invalidRequest();
      return {siteId:uuid(site),time:raw};
    });
    try {
      return await withCustomerWrite(this.database,user,{organizationHeader:org,resource:'sites'},(tx,scope)=>{
        const b=deferred.value();
        return this.command(tx,sql`SELECT private.set_cash_closing_time(${scope.organizationId}::uuid,${b.siteId}::uuid,${b.time}) AS result`);
      },deferred.validate);
    } catch(error){throw translateCustomerDatabaseError(error);}
  }
  async exceptional(user: AuthenticatedUser, org: unknown, session: unknown, input: unknown) {
    const deferred=deferredInput(()=>{
      const b=bodyRecord(input,['action','amountMinor','reason']);
      const action=enumValue(['count','close'] as const)(b.action);
      const amount=b.amountMinor===undefined?null:nonnegativeMinor(b.amountMinor);
      const reason=b.reason===undefined?null:trimmedText(b.reason,500);
      if((action==='count')!==(amount!==null)||(action==='close')!==(reason!==null))invalidRequest();
      return {sessionId:uuid(session),action,amount,reason};
    });
    try {
      return await withCustomerWrite(this.database,user,{organizationHeader:org,resource:'sites'},(tx,scope)=>{
        const b=deferred.value();
        return this.select(tx,sql`SELECT private.cash_exceptional_closing(${scope.organizationId}::uuid,${b.sessionId}::uuid,${b.action},${b.amount}::bigint,${b.reason}) AS result`);
      },deferred.validate);
    } catch(error){throw translateCustomerDatabaseError(error);}
  }

}
