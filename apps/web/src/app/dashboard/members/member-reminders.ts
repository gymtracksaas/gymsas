import type { ReminderKind } from "../_components/member-message/last-reminder";
import type { Deadline, MemberPeriod } from "../deadlines/contracts";
import type { EffectiveMembershipStatus } from "../memberships/validity";

type ReminderMembership = { id: string; endDate: string; validity: { status: EffectiveMembershipStatus } };
export type ReminderChoice = Pick<Deadline, "membershipId" | "periodId" | "date" | "amountMinor"> & { kind: ReminderKind };

const owes = (period: MemberPeriod) => period.paymentState === "unpaid" || period.paymentState === "overdue";

export function periodReminder(period: MemberPeriod): ReminderChoice | null {
  return owes(period)
    ? { membershipId: period.membershipId, periodId: period.id, date: period.dueDate, amountMinor: period.amountMinor, kind: "overdue" }
    : null;
}

export function membershipReminder(memberships: readonly ReminderMembership[], periods: readonly MemberPeriod[]): ReminderChoice | null {
  let latest: ReminderMembership | null = null;
  for (const membership of memberships) {
    if (membership.validity.status !== "active" && membership.validity.status !== "expired") continue;
    if (!latest || membership.endDate > latest.endDate) latest = membership;
  }
  if (!latest) return null;
  const { id, endDate, validity } = latest;
  const period = periods.find(item => item.membershipId.toLowerCase() === id.toLowerCase() &&
    item.startsOn <= endDate && endDate < item.endsOnExclusive);
  return {
    membershipId: id,
    periodId: period?.id ?? null,
    date: endDate,
    amountMinor: period && owes(period) ? period.amountMinor : null,
    kind: validity.status === "expired" ? "expired" : "expiring",
  };
}
