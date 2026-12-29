import { validCalendarDate } from "../../../lib/api/timestamp.ts";
import { parseMemberCode } from "../../../lib/member-code.ts";
import { asRecord } from "../../../lib/record.ts";
import type { ResponseValidator } from "@/lib/api/customer-api";
import { memberFullName, validUuid } from "./contracts.ts";

export interface PossibleDuplicate {
  id: string;
  memberCode: string;
  fullName: string;
  firstName: string;
  lastName: string;
  siteId: string;
  siteName: string;
  samePhone: boolean;
  sameName: boolean;
  archived?: true;
  membershipEndDate?: string | null;
}

export interface DuplicateWarning {
  possibleDuplicates: PossibleDuplicate[];
}

const MAX_DUPLICATES = 5;

const text = (value: unknown): value is string => typeof value === "string";

function possibleDuplicate(value: unknown): PossibleDuplicate {
  const row = asRecord(value);
  const memberCode = parseMemberCode(row?.memberCode);
  if (!row || memberCode === null || !text(row.id) || !validUuid(row.id) || !text(row.siteId) || !validUuid(row.siteId) ||
      !text(row.firstName) || !text(row.lastName) || !text(row.siteName) ||
      typeof row.samePhone !== "boolean" || typeof row.sameName !== "boolean") {
    throw new Error("Invalid possible duplicate");
  }
  const fullName = text(row.fullName) && row.fullName.trim() ? row.fullName : memberFullName({ firstName: row.firstName, lastName: row.lastName });
  const match: PossibleDuplicate = {
    id: row.id, memberCode, fullName, firstName: row.firstName, lastName: row.lastName,
    siteId: row.siteId, siteName: row.siteName, samePhone: row.samePhone, sameName: row.sameName,
    ...(row.archived === true ? { archived: true } : {}),
  };
  const endDate = row.membershipEndDate;
  if (endDate === undefined) return match;
  if (endDate !== null && !validCalendarDate(endDate)) throw new Error("Invalid possible duplicate");
  return { ...match, membershipEndDate: endDate };
}

export function createdOrDuplicateWarning<T>(validateCreated: ResponseValidator<T>): ResponseValidator<T | DuplicateWarning> {
  return (value) => {
    const row = asRecord(value);
    if (!row || !Object.hasOwn(row, "possibleDuplicates")) return validateCreated(value);
    const matches = row.possibleDuplicates;
    if (!Array.isArray(matches) || matches.length === 0 || matches.length > MAX_DUPLICATES) throw new Error("Invalid possible duplicates");
    const possibleDuplicates = matches.map(possibleDuplicate);
    if (new Set(possibleDuplicates.map(({ id }) => id.toLowerCase())).size !== matches.length) throw new Error("Invalid possible duplicates");
    return { possibleDuplicates };
  };
}

export function isDuplicateWarning(data: object): data is DuplicateWarning {
  return "possibleDuplicates" in data;
}

export function setConfirmedDuplicates(data: FormData, ids: readonly string[]): void {
  data.set("confirmedDuplicateIds", ids.join(","));
}

export function confirmedDuplicates(data: FormData): string[] | null {
  const entry = data.get("confirmedDuplicateIds");
  if (entry === null || entry === "") return [];
  if (typeof entry !== "string") return null;
  const ids = entry.split(",");
  return ids.length <= MAX_DUPLICATES && ids.every(validUuid) && new Set(ids).size === ids.length ? ids : null;
}
