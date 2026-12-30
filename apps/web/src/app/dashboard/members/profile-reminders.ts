import type { ResponseValidator } from "@/lib/api/customer-api";
import { parseReminder, type Reminder } from "../_components/member-message/last-reminder.ts";
import { parseInsuranceHistory, type InsuranceHistory } from "./insurance-contracts.ts";
import { memberResponseValidator, type Member } from "./contracts.ts";

const PROFILE_REMINDERS_LIMIT = 5;

export type MemberProfile = Member & { reminders: Reminder[] | null; insuranceHistory?: InsuranceHistory; insuranceEnabled?: boolean };

export function memberProfileValidator(organizationId: string, memberId: string): ResponseValidator<MemberProfile> {
  const validateMember = memberResponseValidator(organizationId, memberId);
  return (value) => {
    const member = validateMember(value);
    const record = value as Record<string, unknown>;
    const reminders = record.reminders ?? null;
    const insurance = record.insuranceHistory === undefined ? {} : { insuranceHistory: parseInsuranceHistory(record.insuranceHistory) };
    if (record.insuranceEnabled !== undefined && typeof record.insuranceEnabled !== "boolean") throw new Error("Invalid insurance availability");
    const insuranceEnabled = record.insuranceEnabled === undefined ? {} : { insuranceEnabled: record.insuranceEnabled };
    if (reminders === null) return { ...member, ...insurance, ...insuranceEnabled, reminders };
    if (!Array.isArray(reminders) || reminders.length > PROFILE_REMINDERS_LIMIT) throw new Error("Invalid member reminders");
    return { ...member, ...insurance, ...insuranceEnabled, reminders: reminders.map(parseReminder) };
  };
}
