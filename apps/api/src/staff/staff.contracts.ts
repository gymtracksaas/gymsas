import type { Page } from '../customer-domain/contracts/resources.js';

/**
 * Public staff-administration shapes (GYM-85).
 *
 * The directory exposes only staff_memberships, its active site assignments and
 * the lifecycle timestamps. There is no staff profile/email store yet: Owner
 * staff invitation and custom roles are separate, unimplemented work, so the
 * account is identified by its staff membership id and Auth user id. Adding
 * invented display names or emails here would be unverifiable data.
 */
export type StaffRole = 'owner' | 'manager';

/** `active` = revoked_at IS NULL; `deactivated` = revoked_at IS NOT NULL. */
export type StaffAccountStatus = 'active' | 'deactivated';

export type StaffMember = {
  id: string;
  organizationId: string;
  authUserId: string;
  role: StaffRole;
  status: StaffAccountStatus;
  revokedAt: string | null;
  /** Active (non-revoked) site assignments at read time. */
  siteIds: string[];
  createdAt: string;
};

export type StaffPage = Page<StaffMember>;

/**
 * `changed` is false when the staff member was already deactivated: repeat
 * deactivation is a safe no-op with the same observable state, never a crash.
 */
export type DeactivateStaffOutcome = {
  staff: StaffMember;
  changed: boolean;
};
