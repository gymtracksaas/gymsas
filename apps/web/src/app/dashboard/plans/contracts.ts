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
const isString = (value: unknown): value is string => typeof value === "string";

export const validateMembershipPlan: ResponseValidator<MembershipPlan> = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid membership plan");
  const record = value as Record<string, unknown>;
  if (!isString(record.id) || !UUID.test(record.id) || !isString(record.organizationId) || !UUID.test(record.organizationId) ||
      !isString(record.name) || !(record.description === null || isString(record.description)) ||
      typeof record.durationMonths !== "number" || !Number.isSafeInteger(record.durationMonths) || record.durationMonths < 1 ||
      !isString(record.price) || !PRICE.test(record.price) || !isString(record.currency) || !/^[A-Z]{3}$/.test(record.currency) ||
      typeof record.isActive !== "boolean" || !isString(record.createdAt) || !isString(record.updatedAt)) {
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
      typeof record.hasMore !== "boolean") {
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
