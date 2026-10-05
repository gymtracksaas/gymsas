import type { DatabaseTransaction } from '../database/database.service.js';

/**
 * Verify that a site belongs to the selected organization without exposing
 * site details to the caller.
 */
export async function requireMemberSite(
  tx: DatabaseTransaction,
  organizationId: string,
  siteId: string,
): Promise<void> {
  void tx;
  void organizationId;
  void siteId;
  throw new Error('Not implemented');
}
