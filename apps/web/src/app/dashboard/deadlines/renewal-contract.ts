import type { ResponseValidator } from "@/lib/api/customer-api";

import { parseMembershipCreationAnswer, type MembershipCreationAnswer } from "../_lib/membership-creation.ts";
import type { PaymentChoice } from "../_lib/membership-payment.ts";
import { offersField, type PlanOffer } from "../_lib/offers.ts";
import { quoteField, type Quote } from "../_lib/quote.ts";
import { createResponseReaders, UUID } from "./response-fields.ts";

export interface RenewalPlan {
  id: string;
  name: string;
  price: string;
  months: number;
  quote?: Quote;
  offers?: PlanOffer[];
}

export interface RenewalOptions {
  start: string;
  isLate: boolean;
  expiredOn: string | null;
  defaultStart: string;
  contiguousStart: string;
  todayStart: string;
  planId: string;
  plans: RenewalPlan[];
}

export type RenewalResult = MembershipCreationAnswer;

const PRICE = /^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

const { record, string, date } = createResponseReaders({
  record: () => new Error("Invalid renewal response"),
  field: () => new Error("Invalid renewal field"),
  date: () => new Error("Invalid renewal date"),
});

function nullableDate(value: unknown): string | null {
  return value === null ? null : date(value);
}

export const parseRenewalOptions: ResponseValidator<RenewalOptions> = (value) => {
  const row = record(value);
  const plans = row.plans;
  const isLate = row.isLate;
  if (!Array.isArray(plans)) throw new Error("Missing plans");
  if (typeof isLate !== "boolean") throw new Error("Invalid renewal signal");
  const expiredOn = nullableDate(row.expiredOn);
  const defaultStart = date(row.defaultStart);
  const contiguousStart = date(row.contiguousStart);
  const todayStart = date(row.todayStart);
  const planId = string(row.planId);
  if (date(row.start) !== defaultStart || defaultStart !== (isLate ? todayStart : contiguousStart) || isLate !== (expiredOn !== null)) {
    throw new Error("Inconsistent renewal default");
  }
  if (!UUID.test(planId)) throw new Error("Invalid renewal plan reference");
  return {
    start: defaultStart,
    isLate,
    expiredOn,
    defaultStart,
    contiguousStart,
    todayStart,
    planId,
    plans: plans.map((raw) => {
      const plan = record(raw);
      const months = plan.months;
      const price = string(plan.price);
      if (typeof months !== "number" || !Number.isSafeInteger(months) || months <= 0 || !PRICE.test(price)) {
        throw new Error("Invalid renewal plan");
      }
      return { id: string(plan.id), name: string(plan.name), price, months, ...quoteField(plan.quote), ...offersField(plan.offers) };
    }),
  };
};

export function parseRenewalResult(value: unknown, payment: PaymentChoice): RenewalResult {
  return parseMembershipCreationAnswer(value, payment);
}
