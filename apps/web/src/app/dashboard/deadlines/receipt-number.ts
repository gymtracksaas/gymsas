import { validCalendarDate } from "../../../lib/api/timestamp.ts";

export type ReceiptSnapshot = {
  receiptNumber: string; gymName: string; siteName: string; memberName: string; memberCode: string;
  memberFirstName: string | null; memberLastName: string | null; collectorName: string;
  planName: string | null; periodStart: string | null; periodEnd: string | null; membershipFree: boolean; namesCopiedOn: string | null;
};

export function receiptNumberField(value: unknown): { receiptNumber?: string } {
  if (value === undefined || value === null) return {};
  if (typeof value !== "string" || !/^[1-9][0-9]{2,18}$/.test(value) || BigInt(value) > BigInt("9223372036854775807")) throw Error("Invalid receipt number");
  return { receiptNumber: value };
}

export function receiptSnapshotFields(row: Record<string,unknown>) {
  const namesCopiedOn = row.namesCopiedOn;
  if (namesCopiedOn !== undefined && namesCopiedOn !== null && !validCalendarDate(namesCopiedOn)) throw Error("Invalid receipt snapshot date");
  return { ...receiptNumberField(row.receiptNumber),
    ...(typeof row.gymName === "string" && row.gymName.trim() ? { gymName: row.gymName } : {}),
    ...(typeof row.collectorName === "string" && row.collectorName.trim() ? { collectorName: row.collectorName } : {}),
    ...(row.membershipFree === true ? { membershipFree: true } : {}),
    ...(typeof namesCopiedOn === "string" ? { namesCopiedOn } : {}) };
}

export function receiptMemberNames(snapshot: ReceiptSnapshot | undefined) {
  return snapshot ? { fullName: snapshot.memberName, firstName: snapshot.memberFirstName ?? snapshot.memberName, lastName: snapshot.memberLastName ?? "" } : {};
}

export function parseReceiptSnapshot(value: unknown): ReceiptSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid receipt snapshot");
  const row = value as Record<string,unknown>;
  const { receiptNumber } = receiptNumberField(row.receiptNumber);
  const { gymName, siteName, memberName, memberCode, memberFirstName, memberLastName, collectorName, planName, periodStart, periodEnd, membershipFree, namesCopiedOn } = row;
  if (!receiptNumber || typeof gymName !== "string" || typeof siteName !== "string" || typeof memberName !== "string" ||
    typeof memberCode !== "string" || !/^\d+$/.test(memberCode) || (memberFirstName !== null && typeof memberFirstName !== "string") ||
    (memberLastName !== null && typeof memberLastName !== "string") || typeof collectorName !== "string" ||
    (planName !== null && typeof planName !== "string") || (periodStart !== null && !validCalendarDate(periodStart)) ||
    (periodEnd !== null && !validCalendarDate(periodEnd)) || typeof membershipFree !== "boolean" ||
    (namesCopiedOn !== null && !validCalendarDate(namesCopiedOn))) throw Error("Invalid receipt snapshot");
  return { receiptNumber, gymName, siteName, memberName, memberCode, memberFirstName, memberLastName, collectorName, planName, periodStart, periodEnd, membershipFree, namesCopiedOn };
}
