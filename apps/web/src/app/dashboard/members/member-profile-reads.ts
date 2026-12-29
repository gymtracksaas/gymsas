import type { CustomerApiRequester } from "@/lib/api/customer-api";
import { memberPeriodsPage } from "../deadlines/contracts";
import { MEMBERSHIP_PAGE_SIZE, pageOffset, type SearchValue } from "../memberships/navigation";
import { membershipRelationsPageValidator } from "../memberships/relations";

export const MEMBER_PERIODS_LIMIT = 12;

type SectionRead = { request: CustomerApiRequester; organizationId: string; memberId: string; offset: number };

export function sectionOffset(value: SearchValue): number | null {
  try {
    return pageOffset(value);
  } catch {
    return null;
  }
}

export function readMemberMemberships({ request, organizationId, memberId, offset }: SectionRead) {
  const query = new URLSearchParams({ memberId, limit: String(MEMBERSHIP_PAGE_SIZE), offset: String(offset), include: "relations" });
  return request({
    path: `/memberships?${query}`, organizationId,
    validateResponse: membershipRelationsPageValidator(organizationId, { memberId, limit: MEMBERSHIP_PAGE_SIZE, offset }),
  });
}

export function readMemberPeriods({ request, organizationId, memberId, offset }: SectionRead) {
  const query = new URLSearchParams({ memberId, limit: String(MEMBER_PERIODS_LIMIT), offset: String(offset) });
  return request({
    path: `/membership-periods?${query}`, organizationId,
    validateResponse: memberPeriodsPage(memberId, MEMBER_PERIODS_LIMIT),
  });
}

export type MemberMembershipsRead = ReturnType<typeof readMemberMemberships>;
export type MemberPeriodsRead = ReturnType<typeof readMemberPeriods>;
