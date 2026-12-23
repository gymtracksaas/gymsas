import { sql } from 'drizzle-orm';

import type { DatabaseTransaction } from '../database/database.service.js';

export type RecoveryAccountState = 'active' | 'pending' | 'none';

type RecoveryAccountFacts = {
  readonly gateState: string | null;
  readonly gateOrganizationStatus: string | null;
  readonly activeMembership: boolean;
  readonly platformAdmin: boolean;
};

function recoveryAccountState(facts: RecoveryAccountFacts): RecoveryAccountState {
  const hasAccess =
    facts.platformAdmin ||
    facts.activeMembership ||
    facts.gateOrganizationStatus !== null;
  if (!hasAccess) return 'none';
  if (facts.gateState === null || facts.gateState === 'completed') return 'active';
  return facts.gateState === 'change_required' ? 'pending' : 'none';
}

export async function readRecoveryAccountState(
  tx: DatabaseTransaction,
  authUserId: string,
): Promise<RecoveryAccountState> {
  const [row] = await tx.execute<{
    gate_state: string | null;
    gate_organization_status: string | null;
    active_membership: boolean;
    platform_admin: boolean;
  }>(sql`
    SELECT
      (SELECT g.state::text FROM private.credential_gates g
        WHERE g.auth_user_id = ${authUserId}) AS gate_state,
      private.credential_onboarding_organization_status() AS gate_organization_status,
      EXISTS (SELECT 1 FROM app.staff_memberships m
        WHERE m.auth_user_id = ${authUserId} AND m.revoked_at IS NULL) AS active_membership,
      EXISTS (SELECT 1 FROM private.platform_admins pa
        WHERE pa.auth_user_id = ${authUserId} AND pa.revoked_at IS NULL) AS platform_admin
  `);
  if (!row) throw new Error('password recovery account facts missing');
  return recoveryAccountState({
    gateState: row.gate_state,
    gateOrganizationStatus: row.gate_organization_status,
    activeMembership: row.active_membership,
    platformAdmin: row.platform_admin,
  });
}
