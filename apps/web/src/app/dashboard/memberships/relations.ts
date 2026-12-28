import type { ResponseValidator } from "@/lib/api/customer-api";
import { validateMembershipPage } from "./contracts.ts";
import { memberFullName } from "../members/contracts.ts";
import { validateMembershipRead, type MembershipRead } from "./validity.ts";

export interface MembershipWithRelations extends MembershipRead {
  member: { id: string; fullName: string; firstName: string; lastName: string } | null;
  plan: { id: string; name: string } | null;
}

function relation(value: unknown, expectedId: string): Record<string, unknown> | null {
  if (value === null) return null;
  if (typeof value !== "object" || !value || Array.isArray(value)) throw new Error("Missing relation");
  const row = value as Record<string, unknown>;
  if (typeof row.id !== "string" || row.id.toLowerCase() !== expectedId.toLowerCase()) {
    throw new Error("Mismatched relation");
  }
  return row;
}

export const validateMembershipRelations: ResponseValidator<MembershipWithRelations> = (value) => {
  const membership = validateMembershipRead(value);
  const row = value as Record<string, unknown>;
  const member = relation(row.member, membership.memberId);
  const plan = relation(row.plan, membership.planId);
  if (member && (typeof member.firstName !== "string" || typeof member.lastName !== "string")) {
    throw new Error("Invalid member summary");
  }
  if (plan && typeof plan.name !== "string") throw new Error("Invalid plan summary");
  return {
    ...membership,
    member: member
      ? {
          id: membership.memberId,
          fullName: typeof member.fullName === "string" && member.fullName.trim() ? member.fullName : memberFullName({ firstName: member.firstName as string, lastName: member.lastName as string }),
          firstName: member.firstName as string,
          lastName: member.lastName as string,
        }
      : null,
    plan: plan ? { id: membership.planId, name: plan.name as string } : null,
  };
};

export function membershipRelationsPageValidator(
  organizationId: string,
  expected: { limit: number; offset: number; memberId?: string; siteId?: string; status?: string },
) {
  return (value: unknown) => {
    const page = validateMembershipPage(value, expected);
    const raw = value as { items: unknown[] };
    const items = raw.items.map(validateMembershipRelations);
    if (items.some((item) =>
      item.organizationId.toLowerCase() !== organizationId.toLowerCase() ||
      (expected.memberId && item.memberId.toLowerCase() !== expected.memberId.toLowerCase()) ||
      (expected.siteId && item.siteId.toLowerCase() !== expected.siteId.toLowerCase()) ||
      (expected.status && item.validity.status !== expected.status))) {
      throw new Error("Unexpected membership scope");
    }
    return { ...page, items };
  };
}
