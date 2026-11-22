import { isSupportedSiteTimezone } from "../../../lib/api/me-context.ts";
import { validateMembership, validateMembershipDetailRelations, validMembershipDate, type Membership, type MembershipRelations } from "./contracts.ts";

export const EFFECTIVE_MEMBERSHIP_STATUSES = ["scheduled", "active", "expired", "cancelled", "suspended"] as const;
export type EffectiveMembershipStatus = typeof EFFECTIVE_MEMBERSHIP_STATUSES[number];
export interface MembershipValidity {
  status: EffectiveMembershipStatus;
  localDate: string;
  timezone: string;
  evaluatedAt: string;
}
export interface MembershipRead extends Membership { validity: MembershipValidity }
export interface MembershipDetailRead extends MembershipRead { relations: MembershipRelations }

function validEvaluationInstant(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value));
}

export function expectedValidityStatus(member: Pick<Membership, "status" | "startDate" | "endDate">, localDate: string): EffectiveMembershipStatus {
  if (member.status !== "active") return member.status;
  if (localDate < member.startDate) return "scheduled";
  return localDate > member.endDate ? "expired" : "active";
}

function parseValidity(value: unknown, member: Membership): MembershipValidity {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Missing membership validity");
  const row = value as Record<string, unknown>;
  if (!validMembershipDate(row.localDate) || !isSupportedSiteTimezone(row.timezone) ||
      !validEvaluationInstant(row.evaluatedAt)) {
    throw new Error("Invalid membership validity date");
  }
  const status = expectedValidityStatus(member, row.localDate);
  if (row.status !== status) throw new Error("Inconsistent membership validity");
  const dateParts = new Intl.DateTimeFormat("en-CA", { timeZone: row.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(row.evaluatedAt));
  const parts = Object.fromEntries(dateParts.map((part) => [part.type, part.value]));
  if (`${parts.year}-${parts.month}-${parts.day}` !== row.localDate) throw new Error("Unexpected site date");
  return { status, localDate: row.localDate, timezone: row.timezone, evaluatedAt: row.evaluatedAt };
}

export function validateMembershipRead(value: unknown): MembershipRead {
  const member = validateMembership(value);
  const row = value as Record<string, unknown>;
  return { ...member, validity: parseValidity(row.validity, member) };
}

export function validateMembershipDetailRead(value: unknown): MembershipDetailRead {
  const read = validateMembershipRead(value);
  const row = value as Record<string, unknown>;
  return { ...read, relations: validateMembershipDetailRelations(row.relations) };
}

export function membershipStatusLabel(status: EffectiveMembershipStatus): string {
  return status === "scheduled" ? "Upcoming" : status[0].toUpperCase() + status.slice(1);
}
