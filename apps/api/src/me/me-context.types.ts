/**
 * Response DTO / shared types for GET /v1/me/context.
 *
 * Rendering summary only — never a reusable authorization token. Identity
 * comes exclusively from the verified JWT; role/org/site are always resolved
 * server-side from staff_memberships + site_assignments.
 */

/**
 * `'owner'` and `'manager'` are the legacy staff roles and keep their exact
 * meaning. `'custom'` is an organisation-defined role; it is additive and never
 * reported as `'manager'`. A custom role's `customRole` block carries its id,
 * label and granted catalogue keys so a client can render it truthfully without
 * treating it as a legacy role.
 */
export type StaffRole = 'owner' | 'manager' | 'custom';
export type OrganizationStatus = 'provisioning' | 'active' | 'suspended';

/**
 * Authenticated identity as provided by Agent 2's CurrentUser() decorator
 * (expected path: `../auth/current-user.decorator.js`).
 * `request.user.id` is the Supabase auth user id. Email is included only when
 * the verified JWT carries it.
 */
export type AuthenticatedUser = {
  id: string;
  email?: string | null;
};

export type ContextSite = {
  id: string;
  name: string;
  timezone: string;
};

/**
 * Additive custom-role identity. `permissions` is a render hint only: it is a
 * snapshot of the role's granted catalogue keys and MUST NOT be used as an
 * authorization decision — every operation still resolves access live on the
 * server. Present only when `role === 'custom'`.
 */
export type ContextCustomRole = {
  id: string;
  name: string;
  permissions: string[];
};

export type ContextOrganization = {
  id: string;
  name: string;
  role: StaffRole;
  status: OrganizationStatus;
  sites: ContextSite[];
  cashPinRequired: boolean;
  hasCashPin: boolean;
  /** Present only when `role === 'custom'`. */
  customRole?: ContextCustomRole;
};

export type MeContextResponse = {
  user: {
    id: string;
    email?: string;
  };
  organizations: ContextOrganization[];
  platformAdmin: boolean;
};
