import { parseMemberCode } from "../../../../lib/member-code.ts";
import { deadlineRow, lateRanges, renewalEnds, views, type Deadline, type DeadlineView, type LateRange, type RenewalEnd } from "../../deadlines/contracts.ts";
import { createResponseReaders } from "../../deadlines/response-fields.ts";
import { exactly, flag, identifier, minorUnits, nullable, oneOf, parseRefusedOutcome, type RefusedOutcome } from "./check.ts";

export const REMINDER_QUEUE_PATH = "/dashboard/deadlines/reminder-queue";
export const REMINDER_STATE_PATH = "/dashboard/deadlines/reminder-state";

const MAX_PEOPLE = 500;
const viewKeys = views.map(({ key }) => key);
const lateKeys = lateRanges.map(({ key }) => key);
const endKeys = renewalEnds.map(({ key }) => key);
const skipReasons = ["paid", "renewed", "moved", "cancelled", "gone"] as const;

export type SkipReason = typeof skipReasons[number];
export type ReminderPerson = Pick<Deadline, "membershipId" | "memberId" | "siteId" | "periodId" | "name" | "phone" | "amountMinor">;
export type ShownReminder = Pick<Deadline, "siteId" | "periodId" | "name" | "firstName" | "memberCode" | "phone" | "date" | "amountMinor"> & { ended: boolean };
export type ReminderQueueRequest = {
  organizationId: string;
  view: DeadlineView;
  siteId: string | null;
  late: LateRange | null;
  ends: RenewalEnd | null;
};
export type ReminderStateRequest = {
  organizationId: string;
  membershipId: string;
  view: DeadlineView;
  siteId: string;
  periodId: string | null;
  owed: boolean;
};
type ReminderPeople = { items: ReminderPerson[]; hasMore: boolean };
type SkippedReminder = { result: "skipped"; reason: SkipReason };
export type ReminderQueueOutcome = ({ result: "ready" } & ReminderPeople) | RefusedOutcome;
export type ReminderStateOutcome = { result: "current"; item: ShownReminder } | SkippedReminder | RefusedOutcome;

const { record, string, date } = createResponseReaders({
  record: () => new Error("Invalid reminder read"),
  field: () => new Error("Invalid reminder read field"),
  date: () => new Error("Invalid reminder read date"),
});

function reminderPerson(value: unknown): ReminderPerson {
  const row = record(value);
  exactly(row, ["membershipId", "memberId", "siteId", "periodId", "name", "phone", "amountMinor"]);
  return {
    membershipId: identifier(row.membershipId),
    memberId: identifier(row.memberId),
    siteId: identifier(row.siteId),
    periodId: nullable(row.periodId, identifier),
    name: string(row.name),
    phone: nullable(row.phone, string),
    amountMinor: nullable(row.amountMinor, minorUnits),
  };
}

export function parseReminderQueueRequest(value: unknown): ReminderQueueRequest | null {
  try {
    const row = record(value);
    exactly(row, ["organizationId", "view", "siteId", "late", "ends"]);
    return {
      organizationId: identifier(row.organizationId),
      view: oneOf(row.view, viewKeys),
      siteId: nullable(row.siteId, identifier),
      late: nullable(row.late, (value) => oneOf(value, lateKeys)),
      ends: nullable(row.ends, (value) => oneOf(value, endKeys)),
    };
  } catch {
    return null;
  }
}

export function parseReminderPeople(value: unknown): ReminderPeople {
  const row = record(value);
  exactly(row, ["items", "hasMore"]);
  if (!Array.isArray(row.items) || row.items.length > MAX_PEOPLE) throw new Error("Invalid reminder people");
  return { items: row.items.map(reminderPerson), hasMore: flag(row.hasMore) };
}

export function parseReminderQueueOutcome(value: unknown): ReminderQueueOutcome {
  const refused = parseRefusedOutcome(value);
  if (refused) return refused;
  const { result, ...people } = record(value);
  return { result: oneOf(result, ["ready"]), ...parseReminderPeople(people) };
}

export function parseReminderStateRequest(value: unknown): ReminderStateRequest | null {
  try {
    const row = record(value);
    exactly(row, ["organizationId", "membershipId", "view", "siteId", "periodId", "owed"]);
    const view = oneOf(row.view, viewKeys);
    if (view === "unpaid" && row.periodId === null) return null;
    return {
      organizationId: identifier(row.organizationId),
      membershipId: identifier(row.membershipId),
      view,
      siteId: identifier(row.siteId),
      periodId: nullable(row.periodId, identifier),
      owed: flag(row.owed),
    };
  } catch {
    return null;
  }
}

function skippedReminder(row: Record<string, unknown>): SkippedReminder {
  exactly(row, ["result", "reason"]);
  return { result: "skipped", reason: oneOf(row.reason, skipReasons) };
}

export function reminderStateAnswer(membershipId: string) {
  return (value: unknown): ReminderStateOutcome => {
    const row = record(value);
    if (oneOf(row.result, ["current", "skipped"]) === "skipped") return skippedReminder(row);
    exactly(row, ["result", "item"]);
    const item = deadlineRow(row.item);
    if (item.membershipId.toLowerCase() !== membershipId.toLowerCase()) throw new Error("Wrong membership");
    const { siteId, periodId, name, firstName, memberCode, phone, date: day, amountMinor, ended = false } = item;
    return { result: "current", item: { siteId, periodId, name, firstName, memberCode, phone, date: day, amountMinor, ended } };
  };
}

export function parseReminderStateOutcome(value: unknown): ReminderStateOutcome {
  const refused = parseRefusedOutcome(value);
  if (refused) return refused;
  const row = record(value);
  if (oneOf(row.result, ["current", "skipped"]) === "skipped") return skippedReminder(row);
  exactly(row, ["result", "item"]);
  const item = record(row.item);
  exactly(item, ["siteId", "periodId", "name", "firstName", "memberCode", "phone", "date", "amountMinor", "ended"]);
  return {
    result: "current",
    item: {
      siteId: identifier(item.siteId),
      periodId: nullable(item.periodId, identifier),
      name: string(item.name),
      firstName: nullable(item.firstName, string),
      memberCode: parseMemberCode(item.memberCode),
      phone: nullable(item.phone, string),
      date: date(item.date),
      amountMinor: nullable(item.amountMinor, minorUnits),
      ended: flag(item.ended),
    },
  };
}
