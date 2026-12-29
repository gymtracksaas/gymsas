import type { ResponseValidator } from "@/lib/api/customer-api";
import { parseReminder, type Reminder } from "../_components/member-message/last-reminder.ts";
import { memberResponseValidator, type Member } from "./contracts.ts";

const PROFILE_REMINDERS_LIMIT = 5;

export type MemberProfile = Member & { reminders: Reminder[] | null };

export function memberProfileValidator(organizationId: string, memberId: string): ResponseValidator<MemberProfile> {
  const validateMember = memberResponseValidator(organizationId, memberId);
  return (value) => {
    const member = validateMember(value);
    const reminders = (value as Record<string, unknown>).reminders ?? null;
    if (reminders === null) return { ...member, reminders };
    if (!Array.isArray(reminders) || reminders.length > PROFILE_REMINDERS_LIMIT) throw new Error("Invalid member reminders");
    return { ...member, reminders: reminders.map(parseReminder) };
  };
}
