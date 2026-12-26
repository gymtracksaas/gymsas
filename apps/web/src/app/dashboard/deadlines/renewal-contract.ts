import type { ResponseValidator } from "@/lib/api/customer-api";

import { parseReceiptSummary, type ReceiptSummary } from "./receipt.ts";
import { createResponseReaders, UUID } from "./response-fields.ts";

export interface RenewalPlan {
  id: string;
  name: string;
  price: string;
  months: number;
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

export interface RenewalResult {
  id: string;
  periodId: string;
  receipt: ReceiptSummary;
}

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
      return { id: string(plan.id), name: string(plan.name), price, months };
    }),
  };
};

export const parseRenewalResult: ResponseValidator<RenewalResult> = (value) => {
  const row = record(value);
  return {
    id: string(row.id),
    periodId: string(row.periodId),
    receipt: parseReceiptSummary(row.receipt),
  };
};
