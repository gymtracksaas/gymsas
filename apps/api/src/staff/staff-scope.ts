import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { pagination, queryRecord, rawCustomerQuery } from '../customer-domain/index.js';
import type { CustomerScope } from '../customer-domain/scope/customer-scope.js';
import type { Pagination } from '../customer-domain/validation/query.js';

export type StaffQuery = Pagination;

/** Only bound pagination is accepted; unknown or repeated parameters fail closed. */
export function staffQuery(originalUrl: string): StaffQuery {
  return pagination(queryRecord(rawCustomerQuery(originalUrl), ['limit', 'offset']));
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
 * GYM-81 (custom roles) is deferred: the migration's UPDATE policy hard-codes
 * `role = 'manager'`. When custom roles land the replacement predicate in both
 * USING and WITH CHECK must be `role IS DISTINCT FROM 'owner'`, never
 * `role <> 'owner'` (docs/architecture/gym-74-custom-rbac-catalog.md section 8):
 * legacy NULL-role custom members make `NULL <> 'owner'` evaluate to NULL, so
 * `<>` would silently exclude them and deactivation would no-op. No custom role
 * exists today, so the hard-coded `role = 'manager'` guard is exact for this
 * slice; the NULL-safe switch lands with the GYM-74 migrate phase, not here.
 */
export async function bindStaffAdminScope(
  tx: DatabaseTransaction,
  scope: CustomerScope,
): Promise<void> {
  if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN');
  await tx.execute(
    sql`SELECT set_config('gymtrack.staff_admin_organization_id', ${scope.organizationId}, true)`,
  );
}
