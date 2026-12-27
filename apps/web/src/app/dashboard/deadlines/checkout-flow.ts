type CheckoutTask =
  | { kind: "code" }
  | { kind: "cash"; row: { membershipId?: string; periodId: string | null } }
  | { kind: "renew"; row: { membershipId: string } };

export type CheckoutOperation = "code" | "correction" | "renewal" | "collection" | "none";

export function checkoutOperation(task: CheckoutTask, correction: boolean, hasReceipt: boolean): CheckoutOperation {
  if (task.kind === "code") return "code";
  if (correction && hasReceipt) return "correction";
  if (task.kind === "renew") return "renewal";
  if (task.row.periodId) return "collection";
  return "none";
}

export type CheckoutMutationFields = { pin: string | null; reason: string };

export function checkoutMutationFields(
  data: FormData,
  pinShown: boolean,
  locked: CheckoutMutationFields | null,
): CheckoutMutationFields {
  return locked ?? { pin: pinShown ? String(data.get("pin") ?? "") : null, reason: String(data.get("reason") ?? "").trim() };
}
