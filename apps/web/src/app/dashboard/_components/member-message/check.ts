import type { CustomerFailure } from "@/lib/api/customer-api";
import { createResponseReaders, UUID } from "../../deadlines/response-fields.ts";

const MAX_PHONE_LENGTH = 30;
const MINOR = /^\d{1,19}$/;

export type ReminderCheck = {
  purpose: "reminder";
  phone: string | null;
  periodId: string | null;
  dateKind: "membership-end" | "payment-due";
  date: string;
  ended: boolean;
  amountMinor: string | null;
};

export type ReceiptCheck = {
  purpose: "receipt";
  phone: string | null;
  paymentId: string | null;
  startDate: string;
  endDate: string;
};

export type ClosureCheck = {
  purpose: "closure";
  phone: string | null;
  endDate: string;
};

export type MessageCheck = ReminderCheck | ReceiptCheck | ClosureCheck;
export type MessageCheckRequest = { organizationId: string; membershipId: string; check: MessageCheck };

export type ReminderDetails = {
  purpose: "reminder";
  status: "current" | "settled" | "renewed" | "cancelled";
  ended: boolean;
  endDate: string;
  dueDate: string | null;
  amountMinor: string | null;
};

export type ReceiptDetails = {
  purpose: "receipt";
  status: "valid" | "cancelled";
  startDate: string;
  endDate: string;
};

export type ClosureDetails = {
  purpose: "closure";
  endDate: string;
};

export type MessageCheckAnswer =
  | { result: "ready"; phone: string }
  | { result: "phone-changed"; phone: string | null }
  | { result: "details-changed"; phone: string | null; details: ReminderDetails | ReceiptDetails | ClosureDetails }
  | { result: "details-hidden" };

export type RefusedOutcome = { result: "denied"; reason: "session" | "access" } | { result: "unavailable" };
export type MessageCheckOutcome = MessageCheckAnswer | RefusedOutcome;

const { record, string, date } = createResponseReaders({
  record: () => new Error("Invalid message check"),
  field: () => new Error("Invalid message check field"),
  date: () => new Error("Invalid message check date"),
});

export function exactly(row: Record<string, unknown>, keys: string[]) {
  if (Object.keys(row).length !== keys.length || !keys.every((key) => Object.hasOwn(row, key))) {
    throw new Error("Unexpected message check fields");
  }
}

export function oneOf<const T extends string>(value: unknown, choices: readonly T[]): T {
  const found = choices.find((choice) => choice === value);
  if (found === undefined) throw new Error("Unexpected message check value");
  return found;
}

function matching(value: unknown, pattern: RegExp): string {
  const text = string(value);
  if (!pattern.test(text)) throw new Error("Invalid message check value");
  return text;
}

export const nullable = <T>(value: unknown, read: (value: unknown) => T): T | null => value === null ? null : read(value);

function phoneText(value: unknown): string {
  const text = string(value);
  if (!text || text.length > MAX_PHONE_LENGTH) throw new Error("Invalid message check phone");
  return text;
}

export function flag(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Invalid message check state");
  return value;
}

export const identifier = (value: unknown) => matching(value, UUID);
export const minorUnits = (value: unknown) => matching(value, MINOR);

function messageCheck(value: unknown): MessageCheck {
  const row = record(value);
  const purpose = oneOf(row.purpose, ["reminder", "receipt", "closure"]);
  if (purpose === "closure") {
    exactly(row, ["purpose", "phone", "endDate"]);
    return {
      purpose,
      phone: nullable(row.phone, phoneText),
      endDate: date(row.endDate),
    };
  }
  if (purpose === "receipt") {
    exactly(row, ["purpose", "phone", "paymentId", "startDate", "endDate"]);
    return {
      purpose: "receipt",
      phone: nullable(row.phone, phoneText),
      paymentId: nullable(row.paymentId, identifier),
      startDate: date(row.startDate),
      endDate: date(row.endDate),
    };
  }
  exactly(row, ["purpose", "phone", "periodId", "dateKind", "date", "ended", "amountMinor"]);
  return {
    purpose: "reminder",
    phone: nullable(row.phone, phoneText),
    periodId: nullable(row.periodId, identifier),
    dateKind: oneOf(row.dateKind, ["membership-end", "payment-due"]),
    date: date(row.date),
    ended: flag(row.ended),
    amountMinor: nullable(row.amountMinor, minorUnits),
  };
}

export function parseMessageCheckRequest(value: unknown): MessageCheckRequest | null {
  try {
    const row = record(value);
    exactly(row, ["organizationId", "membershipId", "check"]);
    return { organizationId: identifier(row.organizationId), membershipId: identifier(row.membershipId), check: messageCheck(row.check) };
  } catch {
    return null;
  }
}

function messageDetails(value: unknown, purpose: MessageCheck["purpose"]): ReminderDetails | ReceiptDetails | ClosureDetails {
  const row = record(value);
  if (row.purpose !== purpose) throw new Error("Wrong message check purpose");
  if (purpose === "closure") {
    exactly(row, ["purpose", "endDate"]);
    return { purpose, endDate: date(row.endDate) };
  }
  if (purpose === "receipt") {
    exactly(row, ["purpose", "status", "startDate", "endDate"]);
    return { purpose, status: oneOf(row.status, ["valid", "cancelled"]), startDate: date(row.startDate), endDate: date(row.endDate) };
  }
  exactly(row, ["purpose", "status", "ended", "endDate", "dueDate", "amountMinor"]);
  return {
    purpose,
    status: oneOf(row.status, ["current", "settled", "renewed", "cancelled"]),
    ended: flag(row.ended),
    endDate: date(row.endDate),
    dueDate: nullable(row.dueDate, date),
    amountMinor: nullable(row.amountMinor, minorUnits),
  };
}

export function parseMessageCheckAnswer(value: unknown, purpose: MessageCheck["purpose"]): MessageCheckAnswer {
  const row = record(value);
  const result = oneOf(row.result, ["ready", "phone-changed", "details-changed", "details-hidden"]);
  if (result === "details-hidden") {
    exactly(row, ["result"]);
    return { result };
  }
  if (result === "details-changed") {
    exactly(row, ["result", "phone", "details"]);
    return { result, phone: nullable(row.phone, string), details: messageDetails(row.details, purpose) };
  }
  exactly(row, ["result", "phone"]);
  return result === "ready" ? { result, phone: string(row.phone) } : { result, phone: nullable(row.phone, string) };
}

export function refusedOutcome(failure: CustomerFailure): RefusedOutcome {
  if (failure === "unauthenticated") return { result: "denied", reason: "session" };
  if (failure === "forbidden" || failure === "not-found") return { result: "denied", reason: "access" };
  return { result: "unavailable" };
}

export function parseRefusedOutcome(value: unknown): RefusedOutcome | null {
  const row = record(value);
  if (row.result === "unavailable") return { result: "unavailable" };
  if (row.result === "denied") return { result: "denied", reason: oneOf(row.reason, ["session", "access"]) };
  return null;
}

export function parseMessageCheckOutcome(value: unknown, purpose: MessageCheck["purpose"]): MessageCheckOutcome {
  return parseRefusedOutcome(value) ?? parseMessageCheckAnswer(value, purpose);
}
