import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import { historyChanges } from '../admin-provisioning/history-changes.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { deferredInput, readCustomerScope, withCustomerWrite, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import type { Pagination } from '../customer-domain/validation/query.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { parseFee, type FeeInput } from './fee.js';

type Fee = FeeInput & { id: string; organizationId: string };
const columns = sql`id, organization_id AS "organizationId", name, price_minor::text AS "priceMinor", required, repeatable, active`;

function owner(scope: CustomerScope): void {
  if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN');
}

function terms(fee: FeeInput) {
  return {
    feeName: fee.name, feePriceMinor: fee.priceMinor, feeRequired: fee.required,
    feeRepeatable: fee.repeatable, feeActive: fee.active,
  };
}

@Injectable()
export class FeesService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rollout: RbacRolloutState = RbacRolloutState.disabled(),
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
  ) {}

  async list(user: AuthenticatedUser, organizationHeader: unknown, input: () => Pagination, budget?: IdentityReadBudget) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, tx => readCustomerScope(tx, user, {
        organizationHeader, resource: 'sites', rbacRollout: this.rollout,
      }, async (tx, scope) => {
        owner(scope);
        const { limit, offset } = input();
        await reserveReadStatement(tx, budget);
        const rows = await tx.execute<Fee>(sql`
          SELECT ${columns} FROM app.organization_fees
          WHERE organization_id = ${scope.organizationId}::uuid
          ORDER BY active DESC, created_at DESC, id DESC LIMIT ${limit + 1} OFFSET ${offset}`);
        return { items: rows.slice(0, limit), limit, offset, hasMore: rows.length > limit };
      }), budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async totals(user: AuthenticatedUser, organizationHeader: unknown, input: () => Pagination, budget?: IdentityReadBudget) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, tx => readCustomerScope(tx, user, {
        organizationHeader, resource: 'sites', rbacRollout: this.rollout,
      }, async (tx, scope) => {
        owner(scope);
        const { limit, offset } = input();
        await reserveReadStatement(tx, budget);
        const rows = await tx.execute<{ id: string; name: string; totalMinor: string }>(sql`
          SELECT fee.id, fee.name, COALESCE(sum(paid.amount_minor) FILTER (WHERE paid.cancelled_at IS NULL),0)::text AS "totalMinor"
          FROM app.organization_fees fee JOIN app.member_fee_payments paid
            ON paid.organization_id = fee.organization_id AND paid.fee_id = fee.id
          WHERE fee.organization_id = ${scope.organizationId}::uuid
          GROUP BY fee.id,fee.name ORDER BY fee.id LIMIT ${limit+1} OFFSET ${offset}`);
        return { items: rows.slice(0, limit), limit, offset, hasMore: rows.length > limit };
      }), budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async create(user: AuthenticatedUser, organizationHeader: unknown, raw: unknown): Promise<Fee> {
    const deferred = deferredInput(() => parseFee(raw));
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader, resource: 'sites', rbacRollout: this.rollout,
      }, async (tx, scope) => {
        owner(scope);
        const fee = deferred.value();
        const [saved] = await tx.execute<Fee>(sql`
          INSERT INTO app.organization_fees (organization_id,name,price_minor,required,repeatable,active)
          VALUES (${scope.organizationId}::uuid,${fee.name},${fee.priceMinor}::bigint,${fee.required},${fee.repeatable},${fee.active})
          RETURNING ${columns}`);
        if (!saved) throw new CustomerDomainError('INTERNAL_ERROR');
        await this.audit(tx, user.id, scope.organizationId, saved);
        return saved;
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async update(user: AuthenticatedUser, organizationHeader: unknown, rawId: unknown, raw: unknown): Promise<Fee> {
    const deferred = deferredInput(() => ({ id: uuid(rawId), fee: parseFee(raw) }));
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader, resource: 'sites', rbacRollout: this.rollout,
      }, async (tx, scope) => {
        owner(scope);
        const { id, fee } = deferred.value();
        const [before] = await tx.execute<Fee>(sql`
          SELECT ${columns} FROM app.organization_fees WHERE organization_id = ${scope.organizationId}::uuid AND id = ${id}::uuid`);
        if (!before) throw new CustomerDomainError('NOT_FOUND');
        if (Object.keys(historyChanges(terms(before), terms(fee))).length === 0) return before;
        const [saved] = await tx.execute<Fee>(sql`
          UPDATE app.organization_fees SET name = ${fee.name}, price_minor = ${fee.priceMinor}::bigint,
            required = ${fee.required}, repeatable = ${fee.repeatable}, active = ${fee.active}, updated_at = now()
          WHERE organization_id = ${scope.organizationId}::uuid AND id = ${id}::uuid RETURNING ${columns}`);
        if (!saved) throw new CustomerDomainError('NOT_FOUND');
        await this.audit(tx, user.id, scope.organizationId, saved, before);
        return saved;
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  private async audit(tx: DatabaseTransaction, actorAuthUserId: string, organizationId: string, fee: Fee, before?: Fee) {
    await recordAuditEvent(tx, {
      actorAuthUserId, organizationId,
      eventType: before === undefined ? 'fee.created' : before.active && !fee.active ? 'fee.stopped' : 'fee.updated',
      resourceType: 'fee', resourceId: fee.id,
      metadata: { name: fee.name, changes: historyChanges(before ? terms(before) : null, terms(fee)) },
      history: { category: 'settings' },
    });
  }
}
