import { parseFeeHistory, type FeeHistory } from './fee-history.ts';
import type { ResponseValidator } from "@/lib/api/customer-api";
import { parseReminder, type Reminder } from "../_components/member-message/last-reminder.ts";
import { parseInsuranceHistory, type InsuranceHistory } from "./insurance-contracts.ts";
import { memberResponseValidator, type Member } from "./contracts.ts";

const PROFILE_REMINDERS_LIMIT = 5;

export type MemberProfile = Member & { reminders: Reminder[] | null; insuranceHistory?: InsuranceHistory; insuranceEnabled?: boolean; feeHistory?: FeeHistory; feesAvailable?: boolean };

export function memberProfileValidator(organizationId: string, memberId: string): ResponseValidator<MemberProfile> {
  const validateMember = memberResponseValidator(organizationId, memberId);
  return (value) => {
    const member = validateMember(value);
    const record = value as Record<string, unknown>;
    const reminders = record.reminders ?? null;
    const fees = record.feeHistory === undefined ? {} : { feeHistory: parseFeeHistory(record.feeHistory), feesAvailable: record.feesAvailable === true };
    const insurance = record.insuranceHistory === undefined ? {} : { insuranceHistory: parseInsuranceHistory(record.insuranceHistory) };
    if (record.insuranceEnabled !== undefined && typeof record.insuranceEnabled !== "boolean") throw new Error("Invalid insurance availability");
    const insuranceEnabled = record.insuranceEnabled === undefined ? {} : { insuranceEnabled: record.insuranceEnabled };
    if (reminders === null) return { ...member, ...fees, ...insurance, ...insuranceEnabled, reminders };
    if (!Array.isArray(reminders) || reminders.length > PROFILE_REMINDERS_LIMIT) throw new Error("Invalid member reminders");
    return { ...member, ...fees, ...insurance, ...insuranceEnabled, reminders: reminders.map(parseReminder) };
  };
}
