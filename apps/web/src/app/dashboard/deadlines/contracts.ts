import type { MeContextOrganization } from "@/lib/api/me-context";

import { customGrantedPermissions } from "../members/contracts.ts";

export const views = [
  { key: "today", label: "Aujourd’hui" },
  { key: "upcoming", label: "7 prochains jours" },
  { key: "overdue", label: "Paiements en retard" },
  { key: "expired", label: "Abonnements expirés" },
] as const;

export type DeadlineView = typeof views[number]["key"];

export const dateMeaningLabels = {
  en: {
    membershipEnds: "Membership ends",
    renewalFrom: "Renewal from",
    paymentDueOn: "Payment due on",
  },
  fr: {
    membershipEnds: "Fin d'abonnement",
    renewalFrom: "Renouvellement à partir du",
    paymentDueOn: "Paiement dû le",
  },
} as const;

export const deadlineDateLabels = {
  today: dateMeaningLabels.fr.membershipEnds,
  upcoming: dateMeaningLabels.fr.membershipEnds,
  expired: dateMeaningLabels.fr.membershipEnds,
  overdue: dateMeaningLabels.fr.paymentDueOn,
} as const satisfies Record<DeadlineView, string>;

export const paymentLabels = {
  paid: "Payé",
  unpaid: "À payer",
  overdue: "En retard",
  exempt: "Exonéré",
  review: "À vérifier",
} as const;

export const dashboardPaymentLabels = {
  paid: "Payment complete",
  unpaid: "Payment due",
  overdue: "Payment overdue",
  exempt: "No payment required",
  review: "Payment to check",
} as const satisfies Record<keyof typeof paymentLabels, string>;

export type Deadline = {
  membershipId: string;
  periodId: string | null;
  name: string;
  memberNumber: string;
  phone: string | null;
  site: string;
  plan: string | null;
  date: string;
  paymentState: keyof typeof paymentLabels;
};

export const PLAN_UNKNOWN_LABEL = "Formule inconnue";

type MembershipPeriod = {
  id: string;
  dueDate: string;
  paymentState: Exclude<keyof typeof paymentLabels, "review">;
};

const periodStates = ["paid", "unpaid", "overdue", "exempt"] as const;

export function membershipPeriodsPage(membershipId: string) {
  return (value: unknown): MembershipPeriod[] => {
    if (!value || typeof value !== "object") throw new Error("Invalid period page");
    const { items } = value as Record<string, unknown>;
    if (!Array.isArray(items)) throw new Error("Invalid period page");
    return items.flatMap((item: unknown) => {
      if (!item || typeof item !== "object") throw new Error("Invalid period");
      const { id, membershipId: owner, dueDate, state } = item as Record<string, unknown>;
      if (typeof id !== "string" || typeof owner !== "string" || owner.toLowerCase() !== membershipId.toLowerCase() ||
        typeof dueDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || typeof state !== "string") {
        throw new Error("Invalid period");
      }
      if (state === "cancelled") return [];
      const paymentState = periodStates.find(known => known === state);
      if (!paymentState) throw new Error("Invalid period");
      return [{ id, dueDate, paymentState }];
    });
  };
}

export function deadlinePage(value: unknown): { items: Deadline[]; hasMore: boolean } {
  if (!value || typeof value !== "object") throw new Error("Invalid deadline page");
  const { items, hasMore } = value as Record<string, unknown>;
  if (!Array.isArray(items) || typeof hasMore !== "boolean") throw new Error("Invalid deadline page");
  return { items: items.map(deadline), hasMore };
}

function deadline(value: unknown): Deadline {
  if (!value || typeof value !== "object") throw new Error("Invalid deadline");
  const { membershipId, periodId, name, memberNumber, phone, site, plan, date, paymentState } = value as Record<string, unknown>;
  if (typeof membershipId !== "string" || !(periodId === null || typeof periodId === "string") ||
    typeof name !== "string" || typeof memberNumber !== "string" || !/^GT-\d{6,}$/.test(memberNumber) ||
    !((phone === null || typeof phone === "string")) ||
    typeof site !== "string" || !((plan === null || typeof plan === "string")) ||
    typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    typeof paymentState !== "string" || !Object.hasOwn(paymentLabels, paymentState)) {
    throw new Error("Invalid deadline");
  }
  return { membershipId, periodId, name, memberNumber, phone, site, plan, date, paymentState: paymentState as keyof typeof paymentLabels };
}

export function deadlineExport(value: unknown): ReadableStream<Uint8Array> {
  if (!(value instanceof ReadableStream)) throw new Error("Invalid deadline export");
  return value;
}

function customRoleHolds(organization: MeContextOrganization, permissions: readonly string[]): boolean {
  const granted = customGrantedPermissions(organization);
  return permissions.every((permission) => granted.includes(permission));
}

function activeStaff(organization: MeContextOrganization): boolean {
  return organization.status === "active" && organization.role !== "custom";
}

export function canViewDeadlines(organization: MeContextOrganization): boolean {
  if (organization.role === "owner") return true;
  if (organization.status !== "active") return false;
  return organization.role === "manager" ||
    customRoleHolds(organization, ["memberships.read", "members.read"]);
}

export function canViewOverduePayments(organization: MeContextOrganization): boolean {
  return canViewDeadlines(organization) && (organization.role !== "custom" || customRoleHolds(organization, ["periods.read"]));
}

export function canReadCashSummary(organization: MeContextOrganization): boolean {
  return organization.role === "owner" ||
    (organization.role === "custom" && customRoleHolds(organization, ["payments.summary.read"]));
}

export function canCollectCash(organization: MeContextOrganization): boolean {
  return activeStaff(organization) || (organization.status === "active" &&
    customRoleHolds(organization, ["payments.collect", "periods.read", "memberships.read", "members.read"]));
}

export function cashSetupNeeded(organization: MeContextOrganization): boolean {
  return organization.cashPinRequired && !organization.hasCashPin && canCollectCash(organization);
}

export function canReadCashReceipts(organization: MeContextOrganization): boolean {
  return activeStaff(organization) || (organization.status === "active" &&
    customRoleHolds(organization, ["payments.read", "periods.read"]));
}

export function canRenewWithCollect(organization: MeContextOrganization): boolean {
  return activeStaff(organization) || (organization.status === "active" && customRoleHolds(organization, [
    "memberships.create", "periods.generate", "memberships.read", "plans.read",
    "payments.collect", "members.read", "periods.read",
  ]));
}

export function canRegisterAndCollect(organization: MeContextOrganization): boolean {
  if (organization.status !== "active" || organization.sites.length === 0) return false;
  return activeStaff(organization) || customRoleHolds(organization, [
    "members.create", "members.read", "plans.read", "memberships.create",
    "memberships.read", "periods.generate", "periods.read", "payments.collect",
  ]);
}

export function canReverseCash(organization: MeContextOrganization): boolean {
  return organization.status === "active" && organization.role === "owner";
}
