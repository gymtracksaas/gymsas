import type { ReminderFacts } from "../_components/member-message/message-state.ts";
import type { Deadline } from "./contracts";

export type ReminderKind = "expiring" | "expired" | "overdue";

export function reminderFacts(row: Pick<Deadline, "periodId" | "date" | "amountMinor">, kind: ReminderKind): ReminderFacts {
  const overdue = kind === "overdue";
  return {
    purpose: "reminder",
    periodId: row.periodId,
    dateKind: overdue ? "payment-due" : "membership-end",
    status: "current",
    ended: kind === "expired",
    endDate: overdue ? null : row.date,
    dueDate: overdue ? row.date : null,
    amountMinor: row.amountMinor,
  };
}
