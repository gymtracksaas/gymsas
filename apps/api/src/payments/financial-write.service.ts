import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import {
  withCustomerWrite,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { generatePeriod } from './period-command.js';
import type { CreatePeriod } from './validation.js';
import type { CommandIdentity } from './idempotency.js';

@Injectable()
export class FinancialWriteService {
  constructor(private readonly database: DatabaseService) {}

  async period(
    user: AuthenticatedUser,
    organizationId: string,
    key: string,
    input: CreatePeriod,
  ) {
    return this.write(
      user,
      organizationId,
      key,
      'membership-period.create',
      (tx, scope, command) => generatePeriod(tx, scope, command, input),
    );
  }

  private async write<T>(
    user: AuthenticatedUser,
    organizationId: string,
    key: string,
    operation: string,
    work: (
      tx: DatabaseTransaction,
      scope: CustomerScope,
      command: CommandIdentity,
    ) => Promise<T>,
  ): Promise<T> {
    try {
      return await withCustomerWrite(
        this.database,
        user,
        { organizationHeader: organizationId, resource: 'memberships' },
        async (tx, scope) => {
          // All app business mutations share the organization mutex acquired by
          // withCustomerWrite. A period lock additionally names the cash resource
          // without granting UPDATE on immutable period history.
          const command = {
            organizationId: scope.organizationId,
            actorAuthUserId: user.id,
            key,
            operation,
          };
          return work(tx, scope, command);
        },
      );
    } catch (error) {
      let current: unknown = error;
      const seen = new Set<unknown>();
      while (current && typeof current === 'object' && !seen.has(current)) {
        seen.add(current);
        const cause = current as { code?: unknown; cause?: unknown };
        if (cause.code === '23P01')
          throw new CustomerDomainError('BUSINESS_CONFLICT');
        current = cause.cause;
      }
      throw translateCustomerDatabaseError(error);
    }
  }
}

export async function lockPeriod(
  tx: DatabaseTransaction,
  organizationId: string,
  periodId: string,
): Promise<void> {
  await tx.execute(sql`SELECT pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(${'gymtrack:membership-period:' + organizationId + ':' + periodId}, 0)
  )`);
}
