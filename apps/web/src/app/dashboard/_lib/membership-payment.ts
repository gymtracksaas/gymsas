import { validCalendarDate } from "../../../lib/api/timestamp.ts";
import { formatMad, formatPrice, formatSiteDate } from "../../../lib/format.ts";

const paymentChoices = ["cash", "later"] as const;
export type PaymentChoice = (typeof paymentChoices)[number];

const paymentChoiceLabels: Readonly<Record<PaymentChoice, string>> = {
  cash: "Encaisser",
  later: "Non payé",
};

export function parsePaymentChoice(value: unknown): PaymentChoice | null {
  return value === "cash" || value === "later" ? value : null;
}

export function paymentChoiceLabel(choice: PaymentChoice): string {
  return paymentChoiceLabels[choice];
}

export function allowedPaymentChoices(canCollect: boolean): readonly PaymentChoice[] {
  return canCollect ? paymentChoices : ["later"];
}

export function freePlanPaymentChoice(canCollect: boolean): PaymentChoice {
  return canCollect ? "cash" : "later";
}

export function paymentSubmitLabel(choice: PaymentChoice, price: string, free: boolean): string {
  if (free) return "Confirmer la formule gratuite";
  if (choice === "cash") return `Encaisser · ${formatPrice(price)}`;
  return `Enregistrer non payé · ${formatPrice(price)}`;
}

export type MembershipPaymentWord = "paid" | "unpaid" | "free" | "unrecorded";

const membershipPaymentWords: Readonly<Record<MembershipPaymentWord, string>> = {
  paid: "Payé",
  unpaid: "Non payé",
  free: "Gratuit",
  unrecorded: "Règlement non enregistré",
};

export interface MembershipSummary {
  membershipId: string | null;
  membershipStatus: "active" | "expired" | "suspended" | null;
  membershipStartDate: string | null;
  membershipEndDate: string | null;
  membershipEnded: boolean | null;
  payment: MembershipPaymentWord;
  imported: boolean;
  dueMembershipId: string | null;
  duePeriodId: string | null;
  dueAmountMinor: string | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MINOR = /^(0|[1-9][0-9]{0,18})$/;
const PAYMENTS = ["paid", "unpaid", "free", "unrecorded"] as const;
const STATUSES = ["active", "expired", "suspended"] as const;

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid membership summary");
  return value as Record<string, unknown>;
}

function uuidOrNull(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !UUID.test(value)) throw new Error("Invalid membership summary identifier");
  return value;
}

function dateOrNull(value: unknown): string | null {
  if (value === null) return null;
  if (!validCalendarDate(value)) throw new Error("Invalid membership summary date");
  return value;
}

export function parseMembershipSummary(value: unknown): MembershipSummary {
  const row = object(value);
  const payment = row.payment;
  if (typeof payment !== "string" || !(PAYMENTS as readonly string[]).includes(payment)) {
    throw new Error("Invalid membership payment word");
  }
  const membershipId = uuidOrNull(row.membershipId);
  const status = row.membershipStatus;
  const startDate = dateOrNull(row.membershipStartDate);
  const endDate = dateOrNull(row.membershipEndDate);
  const ended = row.membershipEnded;
  if (membershipId === null) {
    if (status !== null || startDate !== null || endDate !== null || ended !== null) {
      throw new Error("Inconsistent empty membership summary");
    }
  } else {
    if (typeof status !== "string" || !(STATUSES as readonly string[]).includes(status) ||
      startDate === null || endDate === null || endDate < startDate || typeof ended !== "boolean") {
      throw new Error("Inconsistent membership summary");
    }
  }
  const dueMembershipId = uuidOrNull(row.dueMembershipId);
  const duePeriodId = uuidOrNull(row.duePeriodId);
  const dueAmount = row.dueAmountMinor;
  const dueAmountMinor = dueAmount === null ? null : typeof dueAmount === "string" && MINOR.test(dueAmount) ? dueAmount : undefined;
  if (dueAmountMinor === undefined) throw new Error("Invalid membership summary amount");
  if (payment === "unpaid") {
    if (dueMembershipId === null || duePeriodId === null || dueAmountMinor === null) {
      throw new Error("Missing unpaid membership amount");
    }
  } else if (dueMembershipId !== null || duePeriodId !== null || dueAmountMinor !== null) {
    throw new Error("Unexpected unpaid membership amount");
  }
  return {
    membershipId,
    membershipStatus: status as MembershipSummary["membershipStatus"],
    membershipStartDate: startDate,
    membershipEndDate: endDate,
    membershipEnded: ended as boolean | null,
    payment: payment as MembershipPaymentWord,
    imported: row.imported === true,
    dueMembershipId,
    duePeriodId,
    dueAmountMinor,
  };
}

export function memberMembershipSummaryField(row: Record<string, unknown>, required: boolean): MembershipSummary | null | undefined {
  if (!Object.hasOwn(row, "membershipSummary")) {
    if (required) throw new Error("Missing membership summary");
    return undefined;
  }
  if (row.membershipSummary === null) return null;
  return parseMembershipSummary(row.membershipSummary);
}

export function priceFromMinor(minor: string): string {
  const digits = minor.padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}

export const IMPORTED_COVERAGE_LABEL = "Repris de votre ancien fichier";

export function membershipPaymentText(summary: MembershipSummary): string {
  if (summary.imported && summary.payment === "unrecorded") return IMPORTED_COVERAGE_LABEL;
  if (summary.payment === "unpaid" && summary.dueAmountMinor !== null) {
    return `${membershipPaymentWords.unpaid} · ${formatMad(summary.dueAmountMinor)}`;
  }
  return membershipPaymentWords[summary.payment];
}

export function membershipDateText(summary: MembershipSummary): string {
  if (summary.membershipEndDate === null) return "Sans abonnement";
  if (!summary.imported && summary.payment === "unrecorded" && summary.membershipStartDate !== null) {
    return `Du ${formatSiteDate(summary.membershipStartDate)} au ${formatSiteDate(summary.membershipEndDate)}`;
  }
  if (summary.membershipEnded) return `Expiré le ${formatSiteDate(summary.membershipEndDate)}`;
  return `Valable jusqu’au ${formatSiteDate(summary.membershipEndDate)}`;
}

export function membershipDebtNotice(summary: MembershipSummary | null | undefined): string | null {
  if (!summary || summary.payment !== "unpaid" || summary.dueAmountMinor === null) return null;
  return `Ce membre doit déjà ${formatMad(summary.dueAmountMinor)}`;
}
