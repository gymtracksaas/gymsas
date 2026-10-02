/**
 * Response DTO / shared types for GET /v1/me/context.
 *
 * Rendering summary only — never a reusable authorization token. Identity
 * comes exclusively from the verified JWT; role/org/site are always resolved
 * server-side from staff_memberships + site_assignments.
 */

export type StaffRole = 'owner' | 'manager';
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

export type ContextOrganization = {
  id: string;
  name: string;
  role: StaffRole;
  status: OrganizationStatus;
  sites: ContextSite[];
};

export type MeContextResponse = {
  user: {
    id: string;
    email?: string;
  };
  organizations: ContextOrganization[];
  platformAdmin: boolean;
};
