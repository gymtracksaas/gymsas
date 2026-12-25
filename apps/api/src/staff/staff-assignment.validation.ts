import { createHash } from 'node:crypto';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import type { UpdateStaffAssignment } from './staff.contracts.js';

/**
 * The reassignment body is deliberately narrow: one custom role and the
 * complete desired site set. Identity, organization, legacy role, revocation
 * and per-user permissions are not representable here.
 */
export function updateStaffAssignment(value: unknown): UpdateStaffAssignment {
  const body = bodyRecord(value, ['customRoleId', 'siteIds']);
  required(body, ['customRoleId', 'siteIds']);
  if (!Array.isArray(body.siteIds)) invalidRequest();
  const siteIds = body.siteIds.map(uuid);
  if (new Set(siteIds).size !== siteIds.length) invalidRequest();
  return { customRoleId: uuid(body.customRoleId), siteIds: siteIds.sort(byCodeUnit) };
}

/** A confirmation names the reviewed intent only. */
export function confirmStaffAssignment(value: unknown): { intent: string } {
  const body = bodyRecord(value, ['intent']);
  required(body, ['intent']);
  return { intent: uuid(body.intent) };
}

/** Locale-independent ordering so the digest is stable across environments. */
const byCodeUnit = (a: string, b: string): number =>
  a < b ? -1 : a > b ? 1 : 0;

/**
 * Bind a preview to the exact stored permission state of BOTH roles it
 * reviewed. Editing either the current or the proposed role after the preview
 * changes this digest and invalidates the confirmation.
 */
export function staffAssignmentRolePairFingerprint(
  currentKeys: readonly string[],
  proposedKeys: readonly string[],
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        current: [...currentKeys].sort(byCodeUnit),
        proposed: [...proposedKeys].sort(byCodeUnit),
      }),
    )
    .digest('hex');
}
