import type { ReminderKind } from "../_components/member-message/last-reminder.ts";
import type { ReminderFacts } from "../_components/member-message/message-state.ts";
import type { Deadline, DeadlineView } from "./contracts";

export function viewReminderKind(view: DeadlineView): ReminderKind {
  return view === "overdue" || view === "expired" ? view : "expiring";
}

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
