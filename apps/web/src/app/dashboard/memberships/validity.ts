import { validCalendarDate, validUtcTimestamp } from "../../../lib/api/timestamp.ts";
import { isSupportedSiteTimezone } from "../../../lib/api/me-context.ts";
import { quoteField, type Quote } from "../_lib/quote.ts";
import { validateMembership, validateMembershipDetailRelations, type Membership, type MembershipRelations } from "./contracts.ts";

export const EFFECTIVE_MEMBERSHIP_STATUSES = ["scheduled", "active", "expired", "cancelled", "suspended"] as const;
export type EffectiveMembershipStatus = typeof EFFECTIVE_MEMBERSHIP_STATUSES[number];
export interface MembershipValidity {
  status: EffectiveMembershipStatus;
  localDate: string;
  timezone: string;
  evaluatedAt: string;
}
export interface MembershipRead extends Membership { validity: MembershipValidity }
export interface MembershipDetailRead extends MembershipRead { relations: MembershipRelations; agreedPriceMinor: string | null; quote?: Quote }

function validEvaluationInstant(value: unknown): value is string {
  return validUtcTimestamp(value) && value.length <= 24;
}

export function expectedValidityStatus(member: Pick<Membership, "status" | "startDate" | "endDate">, localDate: string): EffectiveMembershipStatus {
  if (member.status !== "active") return member.status;
  if (localDate < member.startDate) return "scheduled";
  return localDate > member.endDate ? "expired" : "active";
}

function calendarDayGap(first: string, second: string): number {
  const firstDay = Date.parse(`${first}T00:00:00Z`);
  const secondDay = Date.parse(`${second}T00:00:00Z`);
  return Math.abs(firstDay - secondDay) / 86_400_000;
}

function siteDateMatchesInstant(localDate: string, evaluatedAt: string): boolean {
  return calendarDayGap(localDate, new Date(evaluatedAt).toISOString().slice(0, 10)) <= 1;
}

function parseValidity(value: unknown, member: Membership): MembershipValidity {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Missing membership validity");
  const row = value as Record<string, unknown>;
  if (!validCalendarDate(row.localDate) || !isSupportedSiteTimezone(row.timezone) ||
      !validEvaluationInstant(row.evaluatedAt)) {
    throw new Error("Invalid membership validity date");
  }
  const status = expectedValidityStatus(member, row.localDate);
  if (row.status !== status) throw new Error("Inconsistent membership validity");
  if (!siteDateMatchesInstant(row.localDate, row.evaluatedAt)) throw new Error("Unexpected site date");
  return { status, localDate: row.localDate, timezone: row.timezone, evaluatedAt: row.evaluatedAt };
}

export function validateMembershipRead(value: unknown): MembershipRead {
  const member = validateMembership(value);
  const row = value as Record<string, unknown>;
  return { ...member, validity: parseValidity(row.validity, member) };
}

function agreedPrice(value: unknown): string | null {
  if (value === undefined) return null;
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,18})$/.test(value)) throw new Error("Invalid agreed membership price");
  return value;
}

export function validateMembershipDetailRead(value: unknown): MembershipDetailRead {
  const read = validateMembershipRead(value);
  const row = value as Record<string, unknown>;
  return { ...read, relations: validateMembershipDetailRelations(row.relations), agreedPriceMinor: agreedPrice(row.agreedPriceMinor), ...quoteField(row.quote) };
}
