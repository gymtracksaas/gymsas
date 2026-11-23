import type {
  createMember,
  createPlan,
  createMembership,
  patchMember,
  patchPlan,
  patchMembership,
  memberQuery,
  planQuery,
  membershipDetailQuery,
  membershipQuery,
} from '../validation/resources.js';

export type CreateMember = ReturnType<typeof createMember>;
export type PatchMember = ReturnType<typeof patchMember>;
export type CreateMembershipPlan = ReturnType<typeof createPlan>;
export type PatchMembershipPlan = ReturnType<typeof patchPlan>;
export type CreateMembership = ReturnType<typeof createMembership>;
export type PatchMembership = ReturnType<typeof patchMembership>;
export type MemberQuery = ReturnType<typeof memberQuery>;
export type MembershipPlanQuery = ReturnType<typeof planQuery>;
export type MembershipQuery = ReturnType<typeof membershipQuery>;
export type MembershipDetailQuery = ReturnType<typeof membershipDetailQuery>;
