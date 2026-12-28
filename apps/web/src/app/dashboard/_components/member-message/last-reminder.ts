import { validCalendarDate, validUtcTimestamp } from "../../../../lib/api/timestamp.ts";
import { createResponseReaders } from "../../deadlines/response-fields.ts";
import { exactly, identifier, oneOf } from "./check.ts";
import { messageLanguages, type MessageLanguage } from "./texts.ts";

export const LAST_REMINDER_PATH = "/dashboard/deadlines/last-reminder";

const reminderKinds = ["expiring", "expired", "overdue"] as const;
const languages = messageLanguages.map(({ key }) => key);

export type ReminderKind = typeof reminderKinds[number];
export type SentReminder = { kind: ReminderKind; language: MessageLanguage; periodId: string | null };
export type Reminder = {
  id: string;
  kind: ReminderKind;
  language: MessageLanguage;
  subjectDate: string;
  sentAt: string;
  sentByName: string | null;
};
export type LastReminderRequest = { organizationId: string; memberId: string; siteId: string; kind: ReminderKind };
export type LastReminderOutcome = { result: "ready"; warning: string | null } | { result: "unavailable" };

const { record, string } = createResponseReaders({
  record: () => new Error("Invalid reminder"),
  field: () => new Error("Invalid reminder field"),
  date: () => new Error("Invalid reminder date"),
});

export function parseReminder(value: unknown): Reminder {
  const row = record(value);
  exactly(row, ["id", "kind", "language", "subjectDate", "sentAt", "sentByName"]);
  if (!validCalendarDate(row.subjectDate) || !validUtcTimestamp(row.sentAt)) throw new Error("Invalid reminder date");
  return {
    id: identifier(row.id),
    kind: oneOf(row.kind, reminderKinds),
    language: oneOf(row.language, languages),
    subjectDate: row.subjectDate,
    sentAt: row.sentAt,
    sentByName: row.sentByName === null ? null : string(row.sentByName),
  };
}

export function lastReminderAnswer(kind: ReminderKind) {
  return (value: unknown): Reminder | null => {
    const row = record(value);
    exactly(row, ["lastReminder"]);
    if (row.lastReminder === null) return null;
    const reminder = parseReminder(row.lastReminder);
    if (reminder.kind !== kind) throw new Error("Wrong reminder kind");
    return reminder;
  };
}

export function parseLastReminderRequest(value: unknown): LastReminderRequest | null {
  try {
    const row = record(value);
    exactly(row, ["organizationId", "memberId", "siteId", "kind"]);
    return {
      organizationId: identifier(row.organizationId),
      memberId: identifier(row.memberId),
      siteId: identifier(row.siteId),
      kind: oneOf(row.kind, reminderKinds),
    };
  } catch {
    return null;
  }
}

export function parseSentReminder(value: unknown): SentReminder | null {
  try {
    const row = record(value);
    exactly(row, ["kind", "language", "periodId"]);
    const kind = oneOf(row.kind, reminderKinds);
    if (kind === "overdue" && row.periodId === null) return null;
    return { kind, language: oneOf(row.language, languages), periodId: row.periodId === null ? null : identifier(row.periodId) };
  } catch {
    return null;
  }
}

export function parseLastReminderOutcome(value: unknown): LastReminderOutcome {
  const row = record(value);
  if (row.result === "unavailable") return { result: "unavailable" };
  if (row.result !== "ready") throw new Error("Invalid last reminder");
  return { result: "ready", warning: row.warning === null ? null : string(row.warning) };
}
