import type { CustomerFailure, ResponseValidator } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";

export const MEMBERSHIP_STATUSES = ["active", "expired", "cancelled", "suspended"] as const;
export type MembershipStatus = typeof MEMBERSHIP_STATUSES[number];

export interface Membership {
  id: string;
  organizationId: string;
  siteId: string;
  memberId: string;
  planId: string;
  startDate: string;
  endDate: string;
  status: MembershipStatus;
  createdAt: string;
  updatedAt: string;
}

export type MembershipMutationExpectation = Omit<Membership, "id" | "createdAt" | "updatedAt"> & { id?: string };

export interface Member {
  id: string;
  organizationId: string;
  siteId: string;
  firstName: string;
  lastName: string;
  status: "active" | "inactive";
}

export interface Plan {
  id: string;
  organizationId: string;
  name: string;
  price: string;
  currency: string;
  durationMonths: number;
  isActive: boolean;
}

export interface Page<T> {
  items: T[];
  limit: number;
  offset: number;
  hasMore: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const record = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid resource");
  return value as Record<string, unknown>;
};
const uuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const text = (value: unknown): value is string => typeof value === "string";
const timestamp = (value: unknown): value is string => text(value) && Number.isFinite(Date.parse(value));

export function validMembershipDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  if (year < 1 || month < 1 || month > 12) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const monthDays = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= monthDays[month - 1];
}

export const validateMembership: ResponseValidator<Membership> = (value) => {
  const item = record(value);
  if (!uuid(item.id) || !uuid(item.organizationId) || !uuid(item.siteId) || !uuid(item.memberId) || !uuid(item.planId) ||
      !validMembershipDate(item.startDate) || !validMembershipDate(item.endDate) || item.endDate < item.startDate ||
      !MEMBERSHIP_STATUSES.includes(item.status as MembershipStatus) || !timestamp(item.createdAt) || !timestamp(item.updatedAt)) {
    throw new Error("Invalid membership");
  }
  return {
    id: item.id, organizationId: item.organizationId, siteId: item.siteId, memberId: item.memberId, planId: item.planId,
    startDate: item.startDate, endDate: item.endDate, status: item.status as MembershipStatus,
    createdAt: item.createdAt, updatedAt: item.updatedAt,
  };
};

function page<T>(value: unknown, validateItem: ResponseValidator<T>, expected: { limit: number; offset: number }): Page<T> {
  const result = record(value);
  if (!Array.isArray(result.items) || result.items.length > expected.limit || result.limit !== expected.limit || result.offset !== expected.offset || typeof result.hasMore !== "boolean") {
    throw new Error("Invalid page");
  }
  return { items: result.items.map(validateItem), limit: result.limit, offset: result.offset, hasMore: result.hasMore };
}

export const validateMembershipPage = (value: unknown, expected: { limit: number; offset: number }): Page<Membership> => page(value, validateMembership, expected);

export const validateMember: ResponseValidator<Member> = (value) => {
  const item = record(value);
  if (!uuid(item.id) || !uuid(item.organizationId) || !uuid(item.siteId) || !text(item.firstName) || !text(item.lastName) ||
      (item.status !== "active" && item.status !== "inactive")) throw new Error("Invalid member");
  return { id: item.id, organizationId: item.organizationId, siteId: item.siteId, firstName: item.firstName, lastName: item.lastName, status: item.status };
};

export const validateMemberPage = (value: unknown, expected: { limit: number; offset: number }): Page<Member> => page(value, validateMember, expected);

export const validatePlan: ResponseValidator<Plan> = (value) => {
  const item = record(value);
  if (!uuid(item.id) || !uuid(item.organizationId) || !text(item.name) || !text(item.price) || !/^(0|[1-9]\d{0,9})\.\d{2}$/.test(item.price) ||
      !text(item.currency) || !/^[A-Z]{3}$/.test(item.currency) || !Number.isInteger(item.durationMonths) || (item.durationMonths as number) < 1 || typeof item.isActive !== "boolean") throw new Error("Invalid plan");
  return { id: item.id, organizationId: item.organizationId, name: item.name, price: item.price, currency: item.currency, durationMonths: item.durationMonths as number, isActive: item.isActive };
};

export const validatePlanPage = (value: unknown, expected: { limit: number; offset: number }): Page<Plan> => page(value, validatePlan, expected);

export function validUuid(value: string | undefined): value is string {
  return value !== undefined && UUID.test(value);
}

/**
 * Whether the selected organization's context permits a Membership write at a site.
 *
 * Membership create/update is enforced by the API for legacy Owner and Manager
 * staff only: a custom role's write routes declare no action permission yet
 * (GYM-92 owns them), so the API denies them. Offering the control anyway would
 * be an untrue affordance, so a custom role is excluded here until that ticket
 * wires real per-role UI. This is a presentation rule, never authorization.
 */
export function canManageMembershipSite(organization: MeContextOrganization, siteId: string): boolean {
  return organization.role !== "custom" && organization.status === "active" &&
    organization.sites.some((site) => site.id.toLowerCase() === siteId.toLowerCase());
}

export function canDisplayMembershipSite(organization: MeContextOrganization, siteId: string): boolean {
  return (organization.status === "suspended" && organization.role !== "owner") ||
    organization.sites.some((site) => site.id.toLowerCase() === siteId.toLowerCase());
}

export function membershipRelationsMatch(membership: Membership, member: Member, plan: Plan, organizationId: string): boolean {
  const organization = organizationId.toLowerCase();
  return membership.organizationId.toLowerCase() === organization &&
    member.id.toLowerCase() === membership.memberId.toLowerCase() &&
    member.organizationId.toLowerCase() === organization &&
    member.siteId.toLowerCase() === membership.siteId.toLowerCase() &&
    plan.id.toLowerCase() === membership.planId.toLowerCase() &&
    plan.organizationId.toLowerCase() === organization;
}

export function membershipMutationMatches(membership: Membership, expected: MembershipMutationExpectation): boolean {
  return (!expected.id || membership.id.toLowerCase() === expected.id.toLowerCase()) &&
    membership.organizationId.toLowerCase() === expected.organizationId.toLowerCase() &&
    membership.siteId.toLowerCase() === expected.siteId.toLowerCase() &&
    membership.memberId.toLowerCase() === expected.memberId.toLowerCase() &&
    membership.planId.toLowerCase() === expected.planId.toLowerCase() &&
    membership.startDate === expected.startDate && membership.endDate === expected.endDate && membership.status === expected.status;
}

export function membershipPlanOptions(plans: Plan[], currentPlanId: string): Plan[] {
  return plans.filter((plan) => plan.isActive || plan.id.toLowerCase() === currentPlanId.toLowerCase());
}

export function membershipFailureMessage(failure: CustomerFailure): string {
  switch (failure) {
    case "unauthenticated": return "Your session has ended. Sign in again.";
    case "forbidden": return "You do not have access to this organization or site.";
    case "validation": return "Check the membership details and try again.";
    case "not-found": return "This membership or a related record is unavailable in the selected organization.";
    case "organization-inactive": return "This organization is read-only while it is inactive.";
    case "conflict": return "This change conflicts with the current member, plan, or membership.";
    case "uncertain-mutation": return "We could not confirm whether the membership was saved. Reload it before trying again.";
    case "contract-error": return "The service returned an unexpected membership response.";
    case "unavailable": return "Memberships are temporarily unavailable. Try again shortly.";
  }
}
