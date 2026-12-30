import type {
  customers,
  membershipPlans,
  memberships,
} from '../../database/schema/index.js';
import { formatMemberNumber } from './member-number.js';

type PublicTimestamps = { createdAt: string; updatedAt: string };
/**
 * The published Member shape is a fixed key set, so a new `customers` column
 * cannot widen the public response. The row type stays the source of truth for
 * each field's type and nullability.
 */
export type PublicMemberNames = {
  fullName: string;
  firstName: string;
  lastName: string;
};

export function publicMemberNames(row: {
  fullName: string;
  firstName: string | null;
  lastName: string | null;
}): PublicMemberNames {
  return {
    fullName: row.fullName,
    firstName: row.firstName ?? row.fullName,
    lastName: row.lastName ?? '',
  };
}

export type MemberRow = Omit<typeof customers.$inferSelect, 'importDraftId'>;
export type Member = Pick<
  typeof customers.$inferSelect,
  | 'id'
  | 'organizationId'
  | 'siteId'
  | 'phone'
  | 'email'
  | 'status'
  | 'photoVersion'
> &
  PublicMemberNames &
  PublicTimestamps & { memberNumber: string; memberCode: string; archivedAt: string | null };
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
  | 'importedFromFile'
> &
  PublicTimestamps & { memberId: string; planId: string };

export type MembershipWithRelations = Membership & {
  member: ({ id: string } & PublicMemberNames) | null;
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
/**
 * Explicit allowlist projection: only the published Member keys are copied
 * from the row, so an internal column or any other row property can never
 * reach the API response.
 */
export function toMember(row: MemberRow): Member {
  return {
    id: row.id,
    organizationId: row.organizationId,
    siteId: row.siteId,
    memberNumber: formatMemberNumber(row.memberNumber),
    memberCode: String(row.memberCode),
    ...publicMemberNames(row),
    phone: row.phone,
    email: row.email,
    status: row.status,
    photoVersion: row.photoVersion,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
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
