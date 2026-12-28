import type { PaymentChoice } from "../_lib/membership-payment.ts";

type CheckoutTask =
  | { kind: "code" }
  | { kind: "cash"; row: { membershipId?: string; periodId: string | null } }
  | { kind: "renew"; row: { membershipId: string } }
  | { kind: "settle"; row: { membershipId: string } };

export type CheckoutOperation = "code" | "correction" | "renewal" | "collection" | "settlement" | "none";

export function checkoutOperation(task: CheckoutTask, correction: boolean, hasReceipt: boolean): CheckoutOperation {
  if (task.kind === "code") return "code";
  if (correction && hasReceipt) return "correction";
  if (task.kind === "renew") return "renewal";
  if (task.kind === "settle") return "settlement";
  if (task.row.periodId) return "collection";
  return "none";
}

export type CheckoutMutationFields = { pin: string | null; reason: string; payment: PaymentChoice | null };

export function checkoutMutationFields(
  data: FormData,
  pinShown: boolean,
  locked: CheckoutMutationFields | null,
): CheckoutMutationFields {
  if (locked) return locked;
  const rawPayment = data.get("payment");
  const payment = rawPayment === "cash" || rawPayment === "later" ? rawPayment : null;
  return {
    pin: pinShown ? String(data.get("pin") ?? "") : null,
    reason: String(data.get("reason") ?? "").trim(),
    payment,
  };
}
