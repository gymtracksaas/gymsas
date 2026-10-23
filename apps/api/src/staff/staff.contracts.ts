import type { Page } from '../customer-domain/contracts/resources.js';

/**
 * Public staff-administration shapes (GYM-85).
 *
 * The directory exposes staff membership, its active site assignments,
 * lifecycle timestamps and the profile fields stored on the membership. The
 * custom role label and grant administration remain separate work (GYM-84).
 */
export type StaffRole = 'owner' | 'manager';

/** `active` = revoked_at IS NULL; `deactivated` = revoked_at IS NOT NULL. */
export type StaffAccountStatus = 'active' | 'deactivated';

export type StaffMember = {
  id: string;
  organizationId: string;
  authUserId: string;
  displayName: string | null;
  contactEmail: string | null;
  /**
   * The legacy role, or `null` for a membership governed by a custom role
   * (`staff_memberships.custom_role_id`). A custom role is never reported as
   * `'manager'`. The custom role's identity/label is not exposed by this
   * directory yet; that is GYM-84 work.
   */
  role: StaffRole | null;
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

export type CreateStaffMember = {
  displayName: string;
  email: string;
  customRoleId: string;
  siteIds: string[];
};

export type CreateStaffMemberOutcome = {
  operationId: string;
  status: 'provisioned' | 'reconciliation_required';
};
