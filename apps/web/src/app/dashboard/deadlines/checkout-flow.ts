import type { PaymentChoice } from "../_lib/membership-payment.ts";
import type { PriceChange } from "../_lib/price-change.ts";

type CheckoutTask =
  | { kind: "code" }
  | { kind: "cash"; row: { membershipId?: string; periodId: string | null } }
  | { kind: "renew"; row: { membershipId: string } }
  | { kind: "settle"; row: { membershipId: string } };

export type CheckoutOperation = "code" | "renewal" | "collection" | "settlement" | "none";

export function checkoutOperation(task: CheckoutTask): CheckoutOperation {
  if (task.kind === "code") return "code";
  if (task.kind === "renew") return "renewal";
  if (task.kind === "settle") return "settlement";
  if (task.row.periodId) return "collection";
  return "none";
}

export type CheckoutMutationFields = { pin: string | null; payment: PaymentChoice | null; priceChange?: PriceChange };

export function checkoutMutationFields(
  data: FormData,
  pinShown: boolean,
  locked: CheckoutMutationFields | null,
  priceChange?: PriceChange,
): CheckoutMutationFields {
  if (locked) return locked;
  const rawPayment = data.get("payment");
  const payment = rawPayment === "cash" || rawPayment === "later" ? rawPayment : null;
  return {
    pin: pinShown ? String(data.get("pin") ?? "") : null,
    payment,
    ...(priceChange ? { priceChange } : {}),
  };
}
