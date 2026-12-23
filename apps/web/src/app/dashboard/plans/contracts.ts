import type { CustomerFailure, ResponseValidator } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";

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
export const MAX_PLAN_FORM_DURATION_MONTHS = 24;
export const PLAN_FORM_CURRENCY = "MAD";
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

/**
 * Granted catalogue keys for a custom-role organization, from the live
 * `customRole` block of `GET /v1/me/context`. Empty for legacy roles: Owner
 * and Manager access is enforced by the API from the live membership, not from
 * a permission list, so this helper only answers the custom-role question.
 *
 * The context carries EFFECTIVE grants only: the role's stored keys
 * intersected with the actions this deployment has activated. A stored but
 * disabled key therefore never appears here.
 *
 * A render hint only — every operation still resolves access on the server.
 */
export function customGrantedPermissions(
  organization: MeContextOrganization,
): readonly string[] {
  if (organization.role !== "custom") return [];
  return organization.customRole?.permissions ?? [];
}

/**
 * Whether the selected organization may read Plans.
 *
 * Legacy Owner and Manager staff keep their existing behaviour: Plan reads are
 * organization-wide and always permitted for them. A custom role additionally
 * needs the effective `plans.read` grant, because the API denies every Plan
 * read for a custom role that does not hold it.
 *
 * Presentation only: the API enforces the live grant again on every request,
 * so a grant removed after this page was rendered is still denied.
 */
export function canReadPlans(organization: MeContextOrganization): boolean {
  if (organization.role !== "custom") return true;
  return customGrantedPermissions(organization).includes("plans.read");
}

/**
 * The message shown when a Plan read was denied.
 *
 * The API is authoritative: it decides whether the read is allowed. The
 * organization is resolved from fresh context so the copy names the real
 * reason instead of one generic sentence: no access to the organization at
 * all, no Plan-read grant for the role, or a grant that changed between the
 * context read and the request.
 */
export function planReadDeniedMessage(
  organization: MeContextOrganization | undefined,
): string {
  if (!organization) return "You do not have access to this organization.";
  if (organization.role !== "custom") {
    return "You do not have permission to view plans in this organization.";
  }
  if (!canReadPlans(organization)) {
    return "Your role does not include permission to view membership plans.";
  }
  return "Your access to plans changed. Reload the page and try again.";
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

export type PlanPriceError = "empty" | "separator" | "precision" | "format";

export function parsePlanPrice(value: string):
  | { ok: true; price: string }
  | { ok: false; reason: PlanPriceError } {
  const raw = value.trim();
  if (!raw) return { ok: false, reason: "empty" };
  if (!/^[0-9.,]+$/.test(raw)) return { ok: false, reason: "format" };
  const separators = raw.match(/[.,]/g) ?? [];
  if (separators.length > 1) return { ok: false, reason: "separator" };
  const separator = separators[0] ?? "";
  const [whole, fraction = ""] = separator ? raw.split(separator) : [raw, ""];
  if (!/^(?:0|[1-9][0-9]{0,9})$/.test(whole)) return { ok: false, reason: "format" };
  if (separator && !/^[0-9]{1,2}$/.test(fraction)) {
    return { ok: false, reason: /^[0-9]{3,}$/.test(fraction) ? "precision" : "format" };
  }
  return { ok: true, price: `${whole}.${fraction.padEnd(2, "0")}` };
}

export function planPriceMessage(reason: PlanPriceError): string {
  switch (reason) {
    case "empty": return "Enter a price.";
    case "separator": return "Use one decimal separator only: a comma or a dot, not both.";
    case "precision": return "Use at most 2 decimals; thousands separators are not accepted.";
    case "format": return "Enter zero or a positive amount in digits, with an optional comma or dot and up to 2 decimals.";
  }
}

export function parsePlanForm(data: FormData):
  | { ok: true; payload: { name: string; description: string | null; durationMonths: number; price: string; currency: string; isActive: boolean } }
  | { ok: false; priceError?: string } {
  const name = stringField(data, "name").trim();
  const description = stringField(data, "description").trim();
  const durationRaw = stringField(data, "durationMonths").trim();
  const price = parsePlanPrice(stringField(data, "price"));
  const activeRaw = stringField(data, "isActive");
  const durationMonths = /^(?:[1-9][0-9]*)$/.test(durationRaw) ? Number(durationRaw) : 0;

  if (name.length < 1 || name.length > 150 || description.length > 2000 ||
      durationMonths < 1 || durationMonths > MAX_PLAN_FORM_DURATION_MONTHS ||
      !price.ok || (activeRaw !== "true" && activeRaw !== "false")) {
    return { ok: false, ...(price.ok ? {} : { priceError: planPriceMessage(price.reason) }) };
  }

  return {
    ok: true,
    payload: { name, description: description || null, durationMonths, price: price.price, currency: PLAN_FORM_CURRENCY, isActive: activeRaw === "true" },
  };
}

function stringField(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
}

export function findCreatedPlan(
  items: readonly MembershipPlan[],
  createdParam: string | string[] | undefined,
  organizationId: string,
): MembershipPlan | null {
  if (typeof createdParam !== "string" || !validPlanUuid(createdParam)) return null;
  const createdId = createdParam.toLowerCase();
  const orgId = organizationId.toLowerCase();
  return items.find((plan) => plan.id.toLowerCase() === createdId && plan.organizationId.toLowerCase() === orgId) ?? null;
}
