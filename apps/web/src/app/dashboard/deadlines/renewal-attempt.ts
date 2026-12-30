import type { PaymentChoice } from "../_lib/membership-payment.ts";
import type { PriceChange } from "../_lib/price-change.ts";
import { membershipWindow } from "./receipt.ts";

export interface RenewalAttempt {
  planId: string;
  startDate: string;
  endDate: string;
  price: string;
  payment: PaymentChoice;
  quoteVersion?: string;
  priceChange?: PriceChange;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PRICE = /^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

export function captureRenewalAttempt(
  plan: { id: string; price: string; months: number; quote?: { version: string } },
  start: string,
  payment: PaymentChoice,
  priceChange?: PriceChange,
): RenewalAttempt | null {
  if ((payment !== "cash" && payment !== "later") || !UUID.test(plan.id) || !DATE.test(start) || !PRICE.test(plan.price)) return null;
  const window = membershipWindow(start, plan.months);
  if (!window.endDate) return null;
  return { planId: plan.id, startDate: start, endDate: window.endDate, price: plan.price, payment,
    ...(plan.quote ? { quoteVersion: plan.quote.version } : {}),
    ...(priceChange ? { priceChange } : {}) };
}

export function renewalAttemptBody(attempt: RenewalAttempt, pin: string | null): Record<string, unknown> {
  return {
    planId: attempt.planId,
    startDate: attempt.startDate,
    endDate: attempt.endDate,
    price: attempt.price,
    payment: attempt.payment,
    ...(attempt.quoteVersion ? { quoteVersion: attempt.quoteVersion } : {}),
    ...(attempt.priceChange ? { priceChange: attempt.priceChange } : {}),
    ...(pin && attempt.payment === "cash" ? { pin } : {}),
  };
}
