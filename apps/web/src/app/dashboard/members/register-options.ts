import type { ResponseValidator } from "@/lib/api/customer-api";

import { validatePlanPage } from "../memberships/contracts.ts";
import { offersField, sameOffers, type PlanOffer } from "../_lib/offers.ts";
import { parseQuote, type Quote } from "../_lib/quote.ts";
import type { ReceiptSummary } from "../deadlines/receipt.ts";

export interface RegistrationPlanOption {
  id: string;
  name: string;
  price: string;
  durationMonths: number;
  quote?: Quote;
  offers?: PlanOffer[];
}

export const PLAN_OPTIONS_FRESH_MS = 300_000;
export const PLAN_OPTIONS_FILTERS = { isActive: true, limit: 100 };
export const PLAN_OPTIONS_LIMIT = 100;

const PRICE = /^\d+\.\d{2}$/;
const MINOR = /^\d+$/;

function readableOffers(value: unknown): boolean {
  try {
    offersField(value);
    return true;
  } catch {
    return false;
  }
}

function readableQuote(value: unknown): boolean {
  if (value === undefined) return true;
  try {
    parseQuote(value);
    return true;
  } catch {
    return false;
  }
}

export function isRegistrationPlanOptions(value: unknown): value is RegistrationPlanOption[] {
  return Array.isArray(value) && value.every((item) => typeof item === "object" && item !== null
    && "id" in item && typeof item.id === "string"
    && "name" in item && typeof item.name === "string"
    && "price" in item && typeof item.price === "string"
    && "durationMonths" in item && typeof item.durationMonths === "number"
    && (!("quote" in item) || readableQuote(item.quote))
    && (!("offers" in item) || readableOffers(item.offers)));
}

export function registrationPlanOption({ id, name, price, durationMonths, quote, offers }: RegistrationPlanOption): RegistrationPlanOption {
  return { id, name, price, durationMonths, ...(quote ? { quote } : {}), ...(offers ? { offers } : {}) };
}

export function registrationPlanOptionsValidator(organizationId: string): ResponseValidator<RegistrationPlanOption[]> {
  const expected = organizationId.toLowerCase();
  return (value) => {
    const page = validatePlanPage(value, { limit: PLAN_OPTIONS_LIMIT, offset: 0 });
    if (page.items.some((item) => item.organizationId.toLowerCase() !== expected || !item.isActive)) {
      throw new Error("Invalid registration plan options");
    }
    return page.items.map(registrationPlanOption);
  };
}

export function samePlanOptions(
  previous: readonly RegistrationPlanOption[],
  next: readonly RegistrationPlanOption[],
): boolean {
  return previous.length === next.length && previous.every((plan, index) => {
    const other = next[index];
    return other !== undefined && plan.id.toLowerCase() === other.id.toLowerCase() && plan.name === other.name
      && plan.price === other.price && plan.durationMonths === other.durationMonths
      && plan.quote?.version === other.quote?.version && sameOffers(plan.offers, other.offers);
  });
}

export function receiptContradictsPlanOptions(
  plans: readonly RegistrationPlanOption[],
  receipt: Pick<ReceiptSummary, "amountMinor" | "plan" | "priceChange">,
): boolean {
  const plan = plans.find((item) => item.id.toLowerCase() === receipt.plan.id.toLowerCase());
  if (!plan || !PRICE.test(plan.price) || !MINOR.test(receipt.amountMinor)) return true;
  const normalMinor = receipt.priceChange?.originalMinor ?? receipt.amountMinor;
  return BigInt(plan.price.replace(".", "")) !== BigInt(normalMinor)
    || plan.durationMonths !== receipt.plan.durationMonths
    || plan.name !== receipt.plan.name;
}
