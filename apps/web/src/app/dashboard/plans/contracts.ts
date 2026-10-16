import type { CustomerFailure, ResponseValidator } from "@/lib/api/customer-api";

export interface MembershipPlan {
  id: string;
  organizationId: string;
  name: string;
  description: string | null;
  durationMonths: number;
  price: string;
  currency: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MembershipPlanPage {
  items: MembershipPlan[];
  limit: number;
  offset: number;
  hasMore: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRICE = /^(?:0|[1-9][0-9]{0,9})\.[0-9]{2}$/;
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const isString = (value: unknown): value is string => typeof value === "string";

function isDateTime(value: unknown): value is string {
  if (!isString(value)) return false;
  const match = DATE_TIME.exec(value);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return year > 0 && month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] &&
    hour <= 23 && minute <= 59 && second <= 59;
}

export const validateMembershipPlan: ResponseValidator<MembershipPlan> = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid membership plan");
  const record = value as Record<string, unknown>;
  if (!isString(record.id) || !UUID.test(record.id) || !isString(record.organizationId) || !UUID.test(record.organizationId) ||
      !isString(record.name) || record.name.trim().length < 1 || record.name.length > 150 ||
      !(record.description === null || (isString(record.description) && record.description.length <= 2000)) ||
      typeof record.durationMonths !== "number" || !Number.isInteger(record.durationMonths) || record.durationMonths < 1 || record.durationMonths > 2147483647 ||
      !isString(record.price) || !PRICE.test(record.price) || !isString(record.currency) || !/^[A-Z]{3}$/.test(record.currency) ||
      typeof record.isActive !== "boolean" || !isDateTime(record.createdAt) || !isDateTime(record.updatedAt)) {
    throw new Error("Invalid membership plan");
  }
  return {
    id: record.id,
    organizationId: record.organizationId,
    name: record.name,
    description: record.description,
    durationMonths: record.durationMonths,
    price: record.price,
    currency: record.currency,
    isActive: record.isActive,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
};

export const validateMembershipPlanPage = (
  value: unknown,
  expected: { limit: number; offset: number },
): MembershipPlanPage => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid membership plan page");
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.items) || typeof record.limit !== "number" || !Number.isInteger(record.limit) ||
      record.limit < 1 || record.limit > 100 || record.limit !== expected.limit ||
      typeof record.offset !== "number" || !Number.isInteger(record.offset) || record.offset < 0 ||
      record.offset > 100000 || record.offset !== expected.offset || record.items.length > record.limit ||
      typeof record.hasMore !== "boolean" || (record.hasMore && record.items.length !== record.limit)) {
    throw new Error("Invalid membership plan page");
  }
  return { items: record.items.map(validateMembershipPlan), limit: record.limit, offset: record.offset, hasMore: record.hasMore };
};

export function validPlanUuid(value: string | undefined): value is string {
  return value !== undefined && UUID.test(value);
}

export function planFailureMessage(failure: CustomerFailure): string {
  switch (failure) {
    case "unauthenticated": return "Your session has ended. Sign in again.";
    case "forbidden": return "You do not have access to this organization.";
    case "validation": return "Check the plan details and try again.";
    case "not-found": return "This plan is unavailable in the selected organization.";
    case "organization-inactive": return "This organization is read-only while it is inactive.";
    case "conflict": return "This change conflicts with the current plan records.";
    case "uncertain-mutation": return "We could not confirm whether the plan was saved. Reload the plans before trying again.";
    case "contract-error": return "The service returned an unexpected plan response.";
    case "unavailable": return "Plans are temporarily unavailable. Try again shortly.";
  }
}

export function parsePlanForm(data: FormData):
  | { ok: true; payload: { name: string; description: string | null; durationMonths: number; price: string; currency: string; isActive: boolean } }
  | { ok: false } {
  const name = stringField(data, "name").trim();
  const description = stringField(data, "description").trim();
  const durationRaw = stringField(data, "durationMonths").trim();
  const price = stringField(data, "price").trim();
  const currency = stringField(data, "currency").trim();
  const activeRaw = stringField(data, "isActive");
  const durationMonths = /^(?:[1-9][0-9]*)$/.test(durationRaw) ? Number(durationRaw) : 0;

  if (name.length < 1 || name.length > 150 || description.length > 2000 ||
      !Number.isSafeInteger(durationMonths) || durationMonths < 1 || durationMonths > 2147483647 ||
      !PRICE.test(price) || !/^[A-Z]{3}$/.test(currency) || (activeRaw !== "true" && activeRaw !== "false")) {
    return { ok: false };
  }

  return {
    ok: true,
    payload: { name, description: description || null, durationMonths, price, currency, isActive: activeRaw === "true" },
  };
}

function stringField(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
}
