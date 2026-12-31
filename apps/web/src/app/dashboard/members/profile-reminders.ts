import { parseLastAnswer, type LastAnswer } from "../_components/member-answer/contracts.ts";
import { parseFeeHistory, type FeeHistory } from './fee-history.ts';
import type { ResponseValidator } from "@/lib/api/customer-api";
import { parseReminder, type Reminder } from "../_components/member-message/last-reminder.ts";
import { parseInsuranceHistory, type InsuranceHistory } from "./insurance-contracts.ts";
import { memberResponseValidator, type Member } from "./contracts.ts";

const PROFILE_REMINDERS_LIMIT = 5;

export type MemberProfile = Member & { reminders: Reminder[] | null; insuranceHistory?: InsuranceHistory; insuranceDue?: true; feeHistory?: FeeHistory; feesAvailable?: boolean; lastAnswer?: LastAnswer|null };

export function memberProfileValidator(organizationId: string, memberId: string): ResponseValidator<MemberProfile> {
  const validateMember = memberResponseValidator(organizationId, memberId);
  return (value) => {
    const member = validateMember(value);
    const record = value as Record<string, unknown>;
    const reminders = record.reminders ?? null;
    const lastAnswer = record.lastAnswer === undefined ? {} : {lastAnswer:parseLastAnswer(record.lastAnswer)};
    const fees = record.feeHistory === undefined ? {} : { feeHistory: parseFeeHistory(record.feeHistory), feesAvailable: record.feesAvailable === true };
    const insurance = record.insuranceHistory === undefined ? {} : { insuranceHistory: parseInsuranceHistory(record.insuranceHistory) };
    if (record.insuranceDue !== undefined && record.insuranceDue !== true) throw new Error("Invalid insurance availability");
    const insuranceDue = record.insuranceDue === true ? { insuranceDue: true as const } : {};
    if (reminders === null) return { ...member, ...fees, ...insurance, ...insuranceDue, ...lastAnswer, reminders };
    if (!Array.isArray(reminders) || reminders.length > PROFILE_REMINDERS_LIMIT) throw new Error("Invalid member reminders");
    return { ...member, ...fees, ...insurance, ...insuranceDue, ...lastAnswer, reminders: reminders.map(parseReminder) };
  };
}
