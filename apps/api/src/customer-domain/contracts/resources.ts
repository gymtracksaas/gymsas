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
  keyof PublicTimestamps | 'calendarRuleId'
> &
  PublicTimestamps;
export type Membership = Omit<
  typeof memberships.$inferSelect,
  | keyof PublicTimestamps
  | 'customerId'
  | 'membershipPlanId'
  | 'priceMinor'
  | 'intervalMonths'
  | 'calendarRuleId'
  | 'currency'
> &
  PublicTimestamps & { memberId: string; planId: string };

export type MembershipWithRelations = Membership & {
  member: { id: string; firstName: string; lastName: string } | null;
  plan: { id: string; name: string } | null;
};
/**
 * Frozen list envelope for GET /members, GET /membership-plans and
 * GET /memberships. There is deliberately no `total`: GYM-39 requires `hasMore`
 * to be computed by fetching one extra authorized row, so an exact count is
 * neither returned nor implied. Offset pagination is not a stable snapshot
 * during concurrent inserts.
 */
export type Page<T> = {
  items: T[];
  limit: number;
  offset: number;
  hasMore: boolean;
};

function withPublicTimestamps<T extends { createdAt: Date; updatedAt: Date }>(
  row: T,
): Omit<T, keyof PublicTimestamps> & PublicTimestamps {
  const { createdAt, updatedAt, ...fields } = row;
  return {
    ...fields,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
}
export const toMember = withPublicTimestamps<typeof customers.$inferSelect>;
export function toMembershipPlan(
  row: typeof membershipPlans.$inferSelect,
): MembershipPlan {
  return withPublicTimestamps({
    id: row.id,
    organizationId: row.organizationId,
    name: row.name,
    description: row.description,
    durationMonths: row.durationMonths,
    price: row.price,
    currency: row.currency,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}
export function toMembership(row: typeof memberships.$inferSelect): Membership {
  return withPublicTimestamps({
    id: row.id,
    organizationId: row.organizationId,
    siteId: row.siteId,
    memberId: row.customerId,
    planId: row.membershipPlanId,
    startDate: row.startDate,
    endDate: row.endDate,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });
}
