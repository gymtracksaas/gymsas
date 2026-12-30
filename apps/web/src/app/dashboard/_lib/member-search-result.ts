import type { ReminderFacts } from "../_components/member-message/message-state.ts";
import { parseInsuranceSummary, type InsuranceSummary } from "../members/insurance-contracts.ts";
import { memberFullName, type Member } from "../members/contracts.ts";
import { memberMembershipSummaryField, type MembershipSummary } from "./membership-payment.ts";

export const MEMBER_SEARCH_PATH = "/dashboard/member-search";
export const MEMBER_SEARCH_LIMIT = 10;
export const MEMBER_SEARCH_MAX_QUERY = 100;
const MEMBER_SEARCH_UNAVAILABLE = "La recherche des membres est momentanément indisponible. Réessayez.";

const matchReasonLabels = { code: "Code", phone: "Téléphone", name: "Nom" } as const;
export type MemberMatchReason = keyof typeof matchReasonLabels;

export type FoundMember = Pick<
  Member,
  "id" | "siteId" | "fullName" | "firstName" | "lastName" | "memberCode" | "memberNumber" | "phone" | "status" | "archivedAt"
>;

export interface MemberSearchItem {
  member: FoundMember;
  siteName: string;
  matchReason: MemberMatchReason;
  membershipSummary?: MembershipSummary | null;
  insuranceSummary?: InsuranceSummary;
  canMessage: boolean;
  canEditPhone: boolean;
  canAddMembership: boolean;
}

export type MemberSearchAnswer =
  | { ok: true; items: MemberSearchItem[]; hasMore: boolean; newMemberForm: "register" | "new" | null }
  | { ok: false; message: string };

export const MEMBER_SEARCH_FAILED: MemberSearchAnswer = { ok: false, message: MEMBER_SEARCH_UNAVAILABLE };

export function matchReasonLabel(reason: MemberMatchReason): string {
  return matchReasonLabels[reason];
}

export function parseMatchReason(value: unknown): MemberMatchReason {
  if (value !== "code" && value !== "phone" && value !== "name") throw new Error("Invalid match reason");
  return value;
}

export function canRemind(summary: MembershipSummary | null | undefined, today: string): boolean {
  if (!summary?.membershipStartDate || summary.membershipStatus === "suspended" || !today) return false;
  return summary.membershipStartDate <= today;
}

export function searchReminderFacts(summary: MembershipSummary): ReminderFacts {
  return {
    purpose: "reminder",
    periodId: null,
    dateKind: "membership-end",
    status: "current",
    ended: summary.membershipEnded === true || summary.membershipStatus === "expired",
    endDate: summary.membershipEndDate,
    dueDate: null,
    amountMinor: summary.dueMembershipId === summary.membershipId ? summary.dueAmountMinor : null,
  };
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid member search answer");
  return value as Record<string, unknown>;
}

function parseItem(value: unknown): MemberSearchItem {
  const item = record(value);
  const member = record(item.member);
  const texts = [member.id, member.siteId, member.firstName, member.lastName, item.siteName];
  const fullName = typeof member.fullName === "string" && member.fullName.trim() ? member.fullName : memberFullName({ firstName: member.firstName as string, lastName: member.lastName as string });
  const optionalTexts = [member.memberCode, member.memberNumber, member.phone, member.archivedAt ?? null];
  const rights = [item.canMessage, item.canEditPhone, item.canAddMembership];
  if (!texts.every((text) => typeof text === "string") ||
      !optionalTexts.every((text) => text === null || typeof text === "string") ||
      !rights.every((right) => typeof right === "boolean") ||
      (member.status !== "active" && member.status !== "inactive")) {
    throw new Error("Invalid member search result");
  }
  parseMatchReason(item.matchReason);
  memberMembershipSummaryField(item, false);
  const parsed = value as MemberSearchItem;
  return { ...parsed, member: { ...parsed.member, fullName }, ...(item.insuranceSummary === undefined ? {} : { insuranceSummary: parseInsuranceSummary(item.insuranceSummary) }) };
}

export function parseMemberSearchAnswer(value: unknown): MemberSearchAnswer {
  const answer = record(value);
  if (answer.ok === false && typeof answer.message === "string" && answer.message) {
    return { ok: false, message: answer.message };
  }
  const { items, hasMore, newMemberForm } = answer;
  if (answer.ok !== true || !Array.isArray(items) || items.length > MEMBER_SEARCH_LIMIT || typeof hasMore !== "boolean" ||
      (newMemberForm !== null && newMemberForm !== "register" && newMemberForm !== "new")) {
    throw new Error("Invalid member search answer");
  }
  return { ok: true, items: items.map(parseItem), hasMore, newMemberForm };
}
