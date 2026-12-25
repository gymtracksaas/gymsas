import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { pagination, queryRecord, rawCustomerQuery } from '../customer-domain/index.js';
import { enumValue, uuid } from '../customer-domain/validation/scalars.js';
import { statementTimeoutConfigSql } from '../database/read-budget.js';
import type { CustomerScope } from '../customer-domain/scope/customer-scope.js';
import type { Pagination } from '../customer-domain/validation/query.js';

export type StaffQuery = Pagination & { authUserId?: string; search?: string; excludeOwner?: boolean; activeOnly?: boolean };

function flag(value: string | undefined): boolean | undefined {
  return value === undefined ? undefined : enumValue(['true', 'false'] as const)(value) === 'true';
}

export function staffQuery(originalUrl: string): StaffQuery {
  const record = queryRecord(rawCustomerQuery(originalUrl), ['limit', 'offset', 'authUserId', 'q', 'excludeOwner', 'activeOnly']);
  const search = typeof record.q === 'string' ? record.q.trim() : undefined;
  if (search !== undefined && (search.length > 100 || search.includes('\0'))) {
    invalidRequest();
  }
  return {
    ...pagination(record),
    authUserId: record.authUserId === undefined ? undefined : uuid(record.authUserId),
    search,
    excludeOwner: flag(record.excludeOwner),
    activeOnly: flag(record.activeOnly),
  };
}

/**
 * Bind the transaction-scoped staff-administration organization.
 *
 * Call this only with a scope that `withCustomerRead`/`withCustomerWrite` has
 * already resolved as a live membership and `assertCustomerPermission(...,
 * 'staff', ...)` has already accepted as an Owner. It carries the
 * already-verified organization into the database policies
 * (`owner_staff_directory_select` / `owner_staff_deactivate_update`) so those
 * policies never trust request input.
 *
 * Audited boundary (GYM-85 review): those two policies authorize on this
 * transaction-local setting plus a non-empty `gymtrack.auth_user_id`; they do
 * not themselves prove the caller is an Owner. A policy on
 * `app.staff_memberships` cannot subquery `app.staff_memberships` to prove it
 * either (PostgreSQL rejects that with "infinite recursion detected in policy"),
 * and this repository forbids a `SECURITY DEFINER` shortcut, so this function is
 * the single place allowed to write the privileged setting. The explicit Owner
 * guard below is the belt-and-braces check at that write: a Manager scope can
 * never reach the elevated scope, even if a future caller skips the resource
 * permission check. The integration suite pins the same boundary from the
 * database side with a non-Owner identity and a hand-set setting.
 *
 * `set_config(..., true)` is transaction-local and is cleared on commit or
 * rollback.
 *
 * GYM-81 landed the NULL-safe replacement. The migration's UPDATE policy
 * (`owner_staff_deactivate_update`) and the Drizzle write predicate both use
 * `role IS DISTINCT FROM 'owner'`, so a custom-role membership (whose `role` is
 * NULL) is still deactivable. It must never be narrowed back to
 * `role = 'manager'` (which silently skips custom staff) nor written as
 * `role <> 'owner'` (NULL-safe only in the other direction: `NULL <> 'owner'` is
 * NULL, and a USING predicate that is not TRUE admits nothing). See
 * docs/architecture/gym-81-rbac-foundation.md#gym-85-compatibility.
 */
export async function bindStaffAdminScope(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  statementTimeoutMs?: number,
): Promise<void> {
  if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN');
  await tx.execute(statementTimeoutMs === undefined
    ? sql`SELECT set_config('gymtrack.staff_admin_organization_id', ${scope.organizationId}, true)`
    : sql`SELECT set_config('gymtrack.staff_admin_organization_id', ${scope.organizationId}, true),
        ${statementTimeoutConfigSql(statementTimeoutMs)}`);
}
