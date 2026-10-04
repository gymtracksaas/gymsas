import type {
  customers,
  membershipPlans,
  memberships,
} from '../../database/schema/index.js';

type PublicTimestamps = { createdAt: string; updatedAt: string };
export type Member = Omit<
  typeof customers.$inferSelect,
  keyof PublicTimestamps
> &
  PublicTimestamps;
export type MembershipPlan = Omit<
  typeof membershipPlans.$inferSelect,
  keyof PublicTimestamps
> &
  PublicTimestamps;
export type Membership = Omit<
  typeof memberships.$inferSelect,
  keyof PublicTimestamps | 'customerId' | 'membershipPlanId'
> &
  PublicTimestamps & { memberId: string; planId: string };
export type Page<T> = {
  items: T[];
  limit: number;
  offset: number;
  total: number;
};

export function toMember(row: typeof customers.$inferSelect): Member {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
export function toMembershipPlan(
  row: typeof membershipPlans.$inferSelect,
): MembershipPlan {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
export function toMembership(row: typeof memberships.$inferSelect): Membership {
  const { customerId, membershipPlanId, ...rest } = row;
  return {
    ...rest,
    memberId: customerId,
    planId: membershipPlanId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
