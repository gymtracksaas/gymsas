import type { CustomerFailure, ResponseValidator } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";

export interface Member {
  id: string;
  organizationId: string;
  siteId: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  status: "active" | "inactive";
  createdAt: string;
  updatedAt: string;
}

export interface MemberPage {
  items: Member[];
  limit: number;
  offset: number;
  hasMore: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const text = (value: unknown): value is string => typeof value === "string";
const nullableText = (value: unknown): value is string | null => value === null || text(value);

export const validateMember: ResponseValidator<Member> = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid member");
  const record = value as Record<string, unknown>;
  if (!text(record.id) || !UUID.test(record.id) || !text(record.organizationId) || !UUID.test(record.organizationId) ||
      !text(record.siteId) || !UUID.test(record.siteId) || !text(record.firstName) || !text(record.lastName) ||
      !nullableText(record.phone) || !nullableText(record.email) ||
      (record.status !== "active" && record.status !== "inactive") ||
      !validTimestamp(record.createdAt) || !validTimestamp(record.updatedAt)) {
    throw new Error("Invalid member");
  }
  return {
    id: record.id,
    organizationId: record.organizationId,
    siteId: record.siteId,
    firstName: record.firstName,
    lastName: record.lastName,
    phone: record.phone,
    email: record.email,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  } as Member;
};

export const validateMemberPage: ResponseValidator<MemberPage> = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid member page");
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.items) || typeof record.limit !== "number" || !Number.isInteger(record.limit) ||
      typeof record.offset !== "number" || !Number.isInteger(record.offset) || typeof record.hasMore !== "boolean") {
    throw new Error("Invalid member page");
  }
  return { items: record.items.map(validateMember), limit: record.limit, offset: record.offset, hasMore: record.hasMore };
};

function validTimestamp(value: unknown): value is string {
  return text(value) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

export function memberResponseValidator(
  organizationId: string,
  expectedMemberId?: string,
  expectedSiteId?: string,
): ResponseValidator<Member> {
  const expectedOrganizationId = organizationId.toLowerCase();
  return (value) => {
    const member = validateMember(value);
    if (member.organizationId.toLowerCase() !== expectedOrganizationId ||
        (expectedMemberId && member.id.toLowerCase() !== expectedMemberId.toLowerCase()) ||
        (expectedSiteId && member.siteId.toLowerCase() !== expectedSiteId.toLowerCase())) {
      throw new Error("Wrong member identity or organization");
    }
    return member;
  };
}

export function memberPageResponseValidator(organizationId: string, limit: number, offset: number): ResponseValidator<MemberPage> {
  const expectedOrganizationId = organizationId.toLowerCase();
  return (value) => {
    const page = validateMemberPage(value);
    if (page.limit !== limit || page.offset !== offset || page.items.length > limit ||
        page.items.some((member) => member.organizationId.toLowerCase() !== expectedOrganizationId)) {
      throw new Error("Invalid member page scope or bounds");
    }
    return page;
  };
}

export function validUuid(value: string | undefined): value is string {
  return value !== undefined && UUID.test(value);
}

export function memberFailureMessage(failure: CustomerFailure): string {
  switch (failure) {
    case "unauthenticated": return "Your session has ended. Sign in again.";
    case "forbidden": return "You do not have access to this organization or site.";
    case "validation": return "Check the member details and try again.";
    case "not-found": return "This member is unavailable in the selected organization.";
    case "organization-inactive": return "This organization is read-only while it is inactive.";
    case "conflict": return "This change conflicts with the current member record.";
    case "uncertain-mutation": return "We could not confirm whether the change was saved. Reload the member before trying again.";
    case "contract-error": return "The service returned an unexpected member response.";
    case "unavailable": return "Members are temporarily unavailable. Try again shortly.";
  }
}

export function memberListHref(organizationId: string, query = ""): string {
  return `/dashboard/members?organization=${encodeURIComponent(organizationId)}${query}`;
}

export function memberDetailHref(memberId: string, organizationId: string): string {
  return `/dashboard/members/${encodeURIComponent(memberId)}?organization=${encodeURIComponent(organizationId)}`;
}

export function memberEditHref(memberId: string, organizationId: string): string {
  return `/dashboard/members/${encodeURIComponent(memberId)}/edit?organization=${encodeURIComponent(organizationId)}`;
}

/**
 * Whether the selected organization's context permits a Member write at a site.
 *
 * Member create/update is enforced by the API for legacy Owner and Manager staff
 * only: a custom role's write routes declare no action permission yet (GYM-90
 * owns them), so the API denies them. Offering the control anyway would be an
 * untrue affordance, so a custom role is excluded here until that ticket wires
 * real per-role UI. This is a presentation rule, never authorization.
 */
export function canManageMemberSite(organization: MeContextOrganization, siteId: string): boolean {
  return organization.role !== "custom" &&
    organization.status === "active" && organization.sites.some(
      (site) => site.id.toLowerCase() === siteId.toLowerCase(),
    );
}
