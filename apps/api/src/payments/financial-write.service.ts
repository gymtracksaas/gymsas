import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import {
  deferredInput,
  withCustomerWrite,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { generatePeriod } from './period-command.js';
import { createPeriod, idempotencyKey as parseIdempotencyKey } from './validation.js';
import type { CommandIdentity } from './idempotency.js';

/**
 * Financial writes for legacy Owner/Manager staff and, since GYM-93, for
 * custom roles holding the exact action permission of the route.
 *
 * `POST /membership-periods` declares `periods.generate` as its action. It
 * also declares the co-grants its own work needs, and each of them is
 * source-backed:
 *
 * - `periods.read` (same resource). The contracted response is the created
 *   period, read back through `app.membership_periods`, whose SELECT policy is
 *   keyed on `periods.read`. A write grant never implies general read, so the
 *   co-grant is required.
 * - `memberships.read` (cross resource). The command reads the agreement it
 *   generates the period for, and the database trigger
 *   `private.validate_membership_period()` reads `app.memberships` under RLS
 *   as well, so a membership read grant is genuinely required.
 * - `members.read` (cross resource). The command reads the Member behind the
 *   agreement and requires an active Member before it writes.
 *
 * A missing grant is a FORBIDDEN denial raised before the work callback runs,
 * so a denied call writes no period, no idempotency receipt and no audit
 * event.
 *
 * The rollout state is injected; its default (used by direct construction) is
 * the disabled state, so custom roles are denied unless a deployment has
 * explicitly activated the exact action.
 */
@Injectable()
export class FinancialWriteService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async period(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    rawKey: unknown,
    body: unknown,
  ) {
    const deferred = deferredInput(() => ({
      key: parseIdempotencyKey(rawKey),
      input: createPeriod(body),
    }));
    return this.write(
      user,
      organizationHeader,
      () => deferred.value().key,
      'membership-period.create',
      (tx, scope, command) => generatePeriod(tx, scope, command, deferred.value().input),
      deferred.validate,
    );
  }

  private async write<T>(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    key: () => string,
    operation: string,
    work: (
      tx: DatabaseTransaction,
      scope: CustomerScope,
      command: CommandIdentity,
    ) => Promise<T>,
    validate?: () => void,
  ): Promise<T> {
    try {
      return await withCustomerWrite(
        this.database,
        user,
        {
          organizationHeader,
          // Financial routes share the `memberships` customer resource, which
          // owns `periods.*` and `payments.read` in the catalogue.
          resource: 'memberships',
          permission: 'periods.generate',
          alsoRequire: 'periods.read',
          // The same-resource co-grant slot is already used by periods.read, so
          // the agreement read is declared through the co-grant list: it names
          // the resource that owns its key, and memberships.read belongs to
          // this operation's own memberships namespace. Only members.read is
          // genuinely cross-resource. Both are read grants.
          alsoRequireAcross: [
            { resource: 'memberships', permission: 'memberships.read' },
            { resource: 'members', permission: 'members.read' },
          ],
          rbacRollout: this.rbacRollout,
          // No site is declared: the command scopes itself to the agreement it
          // resolves, and a legacy Manager keeps its existing behaviour.
        },
        async (tx, scope) => {
          // All app business mutations share the organization mutex acquired by
          // withCustomerWrite. A period lock additionally names the cash resource
          // without granting UPDATE on immutable period history.
          const command = {
            organizationId: scope.organizationId,
            actorAuthUserId: user.id,
            key: key(),
            operation,
          };
          return work(tx, scope, command);
        },
        validate,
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

async function lockPeriod(
  tx: DatabaseTransaction,
  organizationId: string,
  periodId: string,
): Promise<void> {
  await tx.execute(sql`SELECT pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(${'gymtrack:membership-period:' + organizationId + ':' + periodId}, 0)
  )`);
}
