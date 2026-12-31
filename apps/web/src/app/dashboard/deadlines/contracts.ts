import { parseLastAnswer, type LastAnswer } from "../_components/member-answer/contracts.ts";
import type { MeContextOrganization } from "@/lib/api/me-context";
import type { StatusTone } from "@/lib/ui/presentation";

import { parseMemberCode } from "../../../lib/member-code.ts";
import { IMPORTED_COVERAGE_LABEL } from "../_lib/membership-payment.ts";
import { canViewDeadlines } from "../_lib/page-access.ts";
import { customGrantedPermissions } from "../members/contracts.ts";
import { DATE, UUID } from "./response-fields.ts";

export const views = [
  { key: "unpaid", label: "À encaisser" },
  { key: "renewal", label: "À renouveler" },
] as const;

export type DeadlineView = typeof views[number]["key"];

export const lateRanges = [
  { key: "1-7", label: "1 à 7 jours" },
  { key: "8-30", label: "8 à 30 jours" },
  { key: "over-30", label: "Plus de 30 jours" },
] as const;

export type LateRange = typeof lateRanges[number]["key"];

export const renewalEnds = [
  { key: "today", label: "Aujourd’hui" },
  { key: "soon", label: "7 prochains jours" },
  { key: "ended", label: "Terminés" },
] as const;

export type RenewalEnd = typeof renewalEnds[number]["key"];

export const dateMeaningLabels = {
  membershipEnds: "Fin d'abonnement",
  validUntil: "Valable jusqu’au",
  expiredOn: "Expiré le",
  renewalFrom: "Renouvellement à partir du",
  paymentDueOn: "Paiement dû le",
} as const;

export const deadlineDateLabels = {
  unpaid: dateMeaningLabels.paymentDueOn,
  renewal: dateMeaningLabels.membershipEnds,
} as const satisfies Record<DeadlineView, string>;

export function deadlineRowDateLabel(view: DeadlineView, row: Pick<Deadline, "ended">): string {
  if (view === "unpaid") return deadlineDateLabels.unpaid;
  return row.ended ? dateMeaningLabels.expiredOn : dateMeaningLabels.validUntil;
}

export function dueDayLabel(daysPast: number): string {
  if (daysPast === 0) return "À payer aujourd’hui";
  const days = Math.abs(daysPast);
  const count = `${days} ${days === 1 ? "jour" : "jours"}`;
  return daysPast > 0 ? `${count} de retard` : `À payer dans ${count}`;
}

export function dueDayTone(daysPast: number): StatusTone {
  if (daysPast > 0) return "critical";
  return daysPast === 0 ? "caution" : "neutral";
}

export const paymentLabels = {
  paid: "Payé",
  unpaid: "Non payé",
  overdue: "Non payé",
  exempt: "Gratuit",
  review: "Règlement non enregistré",
} as const;

export const paymentTones: Record<keyof typeof paymentLabels, StatusTone> = {
  paid: "positive",
  unpaid: "neutral",
  overdue: "critical",
  exempt: "neutral",
  review: "caution",
};

export type Deadline = {
  membershipId: string;
  memberId: string;
  siteId: string;
  periodId: string | null;
  name: string;
  firstName: string | null;
  memberCode: string | null;
  memberNumber: string;
  phone: string | null;
  site: string;
  plan: string | null;
  date: string;
  amountMinor: string | null;
  paymentState: keyof typeof paymentLabels;
  imported: boolean;
  daysPast?: number;
  ended?: boolean;
  lastAnswer?: LastAnswer | null;
};

export type DeadlineTotal = { count: number; amountMinor: string };

export { IMPORTED_COVERAGE_LABEL };
export const PLAN_UNKNOWN_LABEL = "Formule inconnue";

export function deadlinePaymentLabel(row: Pick<Deadline, "paymentState" | "imported">): string {
  return row.imported && row.paymentState === "review" ? IMPORTED_COVERAGE_LABEL : paymentLabels[row.paymentState];
}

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

export type MemberPeriod = {
  id: string;
  membershipId: string;
  startsOn: string;
  endsOnExclusive: string;
  dueDate: string;
  amountMinor: string;
  paymentState: MembershipPeriod["paymentState"];
};

export function memberPeriodsPage(memberId: string, limit: number) {
  return (value: unknown): { items: MemberPeriod[]; hasMore: boolean } => {
    if (!value || typeof value !== "object") throw new Error("Invalid period page");
    const { items, hasMore } = value as Record<string, unknown>;
    if (!Array.isArray(items) || items.length > limit || typeof hasMore !== "boolean") throw new Error("Invalid period page");
    return {
      hasMore,
      items: items.flatMap((item: unknown) => {
        if (!item || typeof item !== "object") throw new Error("Invalid period");
        const { id, membershipId, memberId: owner, startsOn, endsOnExclusive, dueDate, priceMinor, state } = item as Record<string, unknown>;
        if (typeof id !== "string" || !UUID.test(id) || typeof membershipId !== "string" || !UUID.test(membershipId) ||
          typeof owner !== "string" || owner.toLowerCase() !== memberId.toLowerCase() ||
          typeof startsOn !== "string" || !DATE.test(startsOn) || typeof endsOnExclusive !== "string" || !DATE.test(endsOnExclusive) ||
          typeof dueDate !== "string" || !DATE.test(dueDate) || typeof priceMinor !== "string" || !/^\d+$/.test(priceMinor)) {
          throw new Error("Invalid period");
        }
        if (state === "cancelled") return [];
        const paymentState = periodStates.find(known => known === state);
        if (!paymentState) throw new Error("Invalid period");
        return [{ id, membershipId, startsOn, endsOnExclusive, dueDate, amountMinor: priceMinor, paymentState }];
      }),
    };
  };
}

export function deadlinePage(value: unknown): { items: Deadline[]; hasMore: boolean } {
  if (!value || typeof value !== "object") throw new Error("Invalid deadline page");
  const { items, hasMore } = value as Record<string, unknown>;
  if (!Array.isArray(items) || typeof hasMore !== "boolean") throw new Error("Invalid deadline page");
  return { items: items.map(deadlineRow), hasMore };
}

export function deadlineList(value: unknown): { items: Deadline[]; hasMore: boolean; total: DeadlineTotal | null } {
  const page = deadlinePage(value);
  const { unpaidTotal: total } = value as Record<string, unknown>;
  if (total === undefined) return { ...page, total: null };
  if (!total || typeof total !== "object") throw new Error("Invalid deadline total");
  const { count, amountMinor } = total as Record<string, unknown>;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0 ||
    typeof amountMinor !== "string" || !/^\d+$/.test(amountMinor)) throw new Error("Invalid deadline total");
  return { ...page, total: { count, amountMinor } };
}

export function deadlineRow(value: unknown): Deadline {
  if (!value || typeof value !== "object") throw new Error("Invalid deadline");
  const { membershipId, memberId, siteId, periodId, name, firstName, memberCode, memberNumber, phone, site, plan, date, amountMinor, paymentState, imported, daysPast, ended, lastAnswer } = value as Record<string, unknown>;
  if (typeof membershipId !== "string" || typeof memberId !== "string" || !UUID.test(memberId) ||
    typeof siteId !== "string" || !UUID.test(siteId) ||
    !(amountMinor === null || (typeof amountMinor === "string" && /^\d+$/.test(amountMinor))) || !(periodId === null || typeof periodId === "string") ||
    typeof name !== "string" || !(firstName === undefined || typeof firstName === "string") || typeof memberNumber !== "string" || !/^GT-\d{6,}$/.test(memberNumber) ||
    !((phone === null || typeof phone === "string")) ||
    typeof site !== "string" || !((plan === null || typeof plan === "string")) ||
    typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    typeof paymentState !== "string" || !Object.hasOwn(paymentLabels, paymentState) ||
    !(daysPast === undefined || (typeof daysPast === "number" && Number.isSafeInteger(daysPast))) ||
    !(ended === undefined || typeof ended === "boolean")) {
    throw new Error("Invalid deadline");
  }
  return {
    membershipId, memberId, siteId, periodId, name, firstName: firstName ?? null, memberCode: parseMemberCode(memberCode), memberNumber, phone, site, plan, date, amountMinor, paymentState: paymentState as keyof typeof paymentLabels, imported: imported === true,
    ...(lastAnswer === undefined ? {} : { lastAnswer: parseLastAnswer(lastAnswer) }),
    ...(daysPast === undefined ? {} : { daysPast }), ...(ended === undefined ? {} : { ended }),
  };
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

export { canViewDeadlines };

export function canViewOverduePayments(organization: MeContextOrganization): boolean {
  return canViewDeadlines(organization) && canReadPeriods(organization);
}

export function canReadPeriods(organization: MeContextOrganization): boolean {
  return organization.role !== "custom" || customRoleHolds(organization, ["periods.read"]);
}

export function canReadPayments(organization: MeContextOrganization): boolean {
  return organization.role !== "custom" || customRoleHolds(organization, ["payments.read", "periods.read"]);
}

export function canReadCashSummary(organization: MeContextOrganization): boolean {
  return organization.role === "owner" ||
    (organization.role === "custom" && customRoleHolds(organization, ["payments.summary.read"]));
}

export function canCollectCash(organization: MeContextOrganization): boolean {
  return activeStaff(organization) || (organization.status === "active" &&
    customRoleHolds(organization, ["payments.collect", "periods.read", "memberships.read", "members.read"]));
}

export function canChangePrice(organization: MeContextOrganization): boolean {
  return organization.status === "active" &&
    (organization.role === "owner" || customRoleHolds(organization, ["payments.price.change"]));
}

export function cashSetupNeeded(organization: MeContextOrganization): boolean {
  return organization.cashPinRequired && !organization.hasCashPin && canCollectCash(organization);
}

export function canReadCashReceipts(organization: MeContextOrganization): boolean {
  return activeStaff(organization) || (organization.status === "active" &&
    customRoleHolds(organization, ["payments.read", "periods.read"]));
}

const RENEWAL_GRANTS = [
  "memberships.create", "periods.generate", "memberships.read", "plans.read",
  "members.read", "periods.read",
] as const;
const REGISTRATION_GRANTS = [
  "members.create", "members.read", "plans.read", "memberships.create",
  "memberships.read", "periods.generate", "periods.read",
] as const;
const SETTLEMENT_GRANTS = [
  "periods.generate", "periods.read", "memberships.read", "members.read", "plans.read",
] as const;

export function canSettleMembershipWithoutCollect(organization: MeContextOrganization): boolean {
  return activeStaff(organization) ||
    (organization.status === "active" && customRoleHolds(organization, SETTLEMENT_GRANTS));
}

export function canSettleMembershipWithCollect(organization: MeContextOrganization): boolean {
  return activeStaff(organization) ||
    (organization.status === "active" && customRoleHolds(organization, [...SETTLEMENT_GRANTS, "payments.collect"]));
}

export function canRenewWithoutCollect(organization: MeContextOrganization): boolean {
  return activeStaff(organization) || (organization.status === "active" && customRoleHolds(organization, RENEWAL_GRANTS));
}

export function canRenewWithCollect(organization: MeContextOrganization): boolean {
  return activeStaff(organization) || (organization.status === "active" && customRoleHolds(organization, [...RENEWAL_GRANTS, "payments.collect"]));
}

export function canRegisterWithoutCollect(organization: MeContextOrganization): boolean {
  if (organization.status !== "active" || organization.sites.length === 0) return false;
  return activeStaff(organization) || customRoleHolds(organization, REGISTRATION_GRANTS);
}

export function canReverseCash(organization: MeContextOrganization): boolean {
  return organization.status === "active" && organization.role === "owner";
}

export function canCancelUnpaidMembership(organization: MeContextOrganization): boolean {
  return organization.status === "active" && organization.role === "owner";
}

export function canCorrectImportedCoverage(organization: MeContextOrganization): boolean {
  return organization.status === "active" && organization.role === "owner";
}
