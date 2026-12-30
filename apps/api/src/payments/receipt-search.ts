import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { assertCustomerPermission, isCustomerPermissionEffective, resolveScope, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { queryRecord } from '../customer-domain/validation/query.js';
import { organizationHeader, uuid } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';

function receiptNumber(value: string): string {
  if (!/^[1-9][0-9]{2,18}$/.test(value) || BigInt(value) > 9223372036854775807n) invalidRequest();
  return value;
}

export function parseReceiptSearch(raw: unknown) {
  const query = queryRecord(raw, ['number', 'memberId', 'before']);
  const number = query.number === undefined ? null : receiptNumber(query.number);
  const memberId = query.memberId === undefined ? null : uuid(query.memberId);
  const before = query.before === undefined ? null : receiptNumber(query.before);
  if ((number === null) === (memberId === null) || (number !== null && before !== null)) invalidRequest();
  return { number, memberId, before };
}

export function canFindReceipts(scope: CustomerScope, rollout: RbacRolloutState): boolean {
  const allowed = (permission: 'receipts.find' | 'payments.read' | 'periods.read') =>
    isCustomerPermissionEffective(scope, { resource: 'memberships', permission }, rollout);
  return allowed('receipts.find') || (allowed('payments.read') && allowed('periods.read'));
}

@Injectable()
export class ReceiptSearchService {
  constructor(
    database: DatabaseService,
    private readonly rollout: RbacRolloutState = RbacRolloutState.disabled(),
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
  ) {}

  async search(user: AuthenticatedUser, org: unknown, input: () => unknown, budget?: IdentityReadBudget) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async tx => {
        const organizationId = organizationHeader(org);
        const scope = await resolveScope(tx, user.id, organizationId);
        if (!canFindReceipts(scope, this.rollout)) throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
        const { number, memberId, before } = parseReceiptSearch(input());
        if (memberId !== null) assertCustomerPermission(scope, { resource: 'members', permission: 'members.read' }, false, this.rollout);
        const limit = number === null ? 25 : 1;
        const phoneAllowed = isCustomerPermissionEffective(scope, { resource: 'members', permission: 'members.read' }, this.rollout);
        await reserveReadStatement(tx, budget);
        const rows = await tx.execute<{ receipt: { receiptNumber: string; phone: string | null } }>(sql`
          SELECT receipt FROM private.find_payment_receipts(${organizationId}::uuid,${number}::bigint,${memberId}::uuid,${before}::bigint,${limit + (memberId === null ? 0 : 1)}::integer)`);
        const items = rows.slice(0, limit).map(({ receipt }) => phoneAllowed ? receipt : { ...receipt, phone: null });
        return { items, nextBefore: rows.length > limit ? items.at(-1)?.receiptNumber ?? null : null };
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }
}
