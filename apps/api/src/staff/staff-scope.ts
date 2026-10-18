import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import { pagination, queryRecord, rawCustomerQuery } from '../customer-domain/index.js';
import type { Pagination } from '../customer-domain/validation/query.js';

export type StaffQuery = Pagination;

/** Only bound pagination is accepted; unknown or repeated parameters fail closed. */
export function staffQuery(originalUrl: string): StaffQuery {
  return pagination(queryRecord(rawCustomerQuery(originalUrl), ['limit', 'offset']));
}

/**
 * Bind the transaction-scoped staff-administration organization.
 *
 * Call this only after `withCustomerRead`/`withCustomerWrite` has resolved the
 * caller's live membership and accepted the Owner-only `staff` permission for
 * the same organization id. It carries the already-verified organization into
 * the database policies (`owner_staff_directory_select` /
 * `owner_staff_deactivate_update`) so those policies never trust request input.
 * `set_config(..., true)` is transaction-local and is cleared on commit or
 * rollback.
 */
export async function bindStaffAdminScope(
  tx: DatabaseTransaction,
  organizationId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT set_config('gymtrack.staff_admin_organization_id', ${organizationId}, true)`,
  );
}
