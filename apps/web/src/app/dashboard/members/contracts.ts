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
  if (!value || typeof value !== "object") throw new Error("Invalid member");
  const record = value as Record<string, unknown>;
  if (!text(record.id) || !UUID.test(record.id) || !text(record.organizationId) || !UUID.test(record.organizationId) ||
      !text(record.siteId) || !UUID.test(record.siteId) || !text(record.firstName) || !text(record.lastName) ||
      !nullableText(record.phone) || !nullableText(record.email) ||
      (record.status !== "active" && record.status !== "inactive") || !text(record.createdAt) || !text(record.updatedAt)) {
    throw new Error("Invalid member");
  }
  return record as unknown as Member;
};

export const validateMemberPage: ResponseValidator<MemberPage> = (value) => {
  if (!value || typeof value !== "object") throw new Error("Invalid member page");
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.items) || typeof record.limit !== "number" || !Number.isInteger(record.limit) ||
      typeof record.offset !== "number" || !Number.isInteger(record.offset) || typeof record.hasMore !== "boolean") {
    throw new Error("Invalid member page");
  }
  return { items: record.items.map(validateMember), limit: record.limit, offset: record.offset, hasMore: record.hasMore };
};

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

export function canManageMemberSite(organization: MeContextOrganization, siteId: string): boolean {
  return organization.status === "active" && organization.sites.some(
    (site) => site.id.toLowerCase() === siteId.toLowerCase() && site.isActive,
  );
}
