import { formatMad, formatSiteDate, formatSiteDateTime, MOROCCO_TIME_ZONE } from "../../../lib/format.ts";
import type { ResponseValidator } from "@/lib/api/customer-api";

export interface ReceiptSummary {
  paymentId: string | null;
  exempt: boolean;
  member: { id: string; firstName: string; lastName: string; phone: string | null; memberNumber: string };
  site: { id: string; name: string };
  plan: { id: string; name: string; durationMonths: number };
  startDate: string;
  endDate: string;
  nextPaymentDate: string;
  amountMinor: string;
  currency: "MAD";
  recordedAt: string;
  recordedAtText?: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const MINOR = /^\d+$/;

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid receipt");
  return value as Record<string, unknown>;
}

function string(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid receipt field");
  return value;
}

function date(value: unknown): string {
  const text = string(value);
  if (!DATE.test(text)) throw new Error("Invalid receipt date");
  return text;
}

function uuid(value: unknown): string {
  const text = string(value);
  if (!UUID.test(text)) throw new Error("Invalid receipt identifier");
  return text;
}

export const parseReceiptSummary: ResponseValidator<ReceiptSummary> = (value) => {
  const row = record(value);
  const member = record(row.member);
  const site = record(row.site);
  const plan = record(row.plan);
  const paymentId = row.paymentId;
  const memberNumber = string(member.memberNumber);
  const amountMinor = string(row.amountMinor);
  if (!(paymentId === null || typeof paymentId === "string") ||
    typeof row.exempt !== "boolean" || !MINOR.test(amountMinor) ||
    row.currency !== "MAD" || !TIMESTAMP.test(string(row.recordedAt)) ||
    ((typeof member.phone !== "string") && member.phone !== null) ||
    !memberNumber.startsWith("GT-") || !MINOR.test(memberNumber.slice(3)) ||
    typeof plan.durationMonths !== "number" || !Number.isSafeInteger(plan.durationMonths) || plan.durationMonths < 1) {
    throw new Error("Invalid receipt summary");
  }
  return {
    paymentId: paymentId === null ? null : uuid(paymentId),
    exempt: row.exempt,
    member: {
      id: uuid(member.id),
      firstName: string(member.firstName),
      lastName: string(member.lastName),
      phone: member.phone,
      memberNumber,
    },
    site: { id: uuid(site.id), name: string(site.name) },
    plan: { id: uuid(plan.id), name: string(plan.name), durationMonths: plan.durationMonths },
    startDate: date(row.startDate),
    endDate: date(row.endDate),
    nextPaymentDate: date(row.nextPaymentDate),
    amountMinor,
    currency: "MAD",
    recordedAt: string(row.recordedAt),
  };
};

export function whatsappDigits(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\s().-]/g, "");
  if (!/^\+?[0-9]+$/.test(cleaned)) return null;
  const international = cleaned.startsWith("+") || cleaned.startsWith("00");
  let digits = cleaned.startsWith("+") ? cleaned.slice(1) : cleaned;
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (/^0[5-7][0-9]{8}$/.test(digits)) digits = "212" + digits.slice(1);
  if (/^[5-7][0-9]{8}$/.test(digits)) digits = "212" + digits;
  if (/^212/.test(digits)) return /^212[5-7][0-9]{8}$/.test(digits) ? digits : null;
  return international && /^\+[1-9][0-9]{7,14}$/.test(cleaned) ? digits : null;
}

export function whatsappHref(phone: string, message: string): string {
  const digits = whatsappDigits(phone);
  if (!digits) return "";
  return "https://wa.me/" + digits + "?text=" + encodeURIComponent(message);
}

export function dayAfter(isoDate: string): string {
  if (!DATE.test(isoDate)) return "";
  const next = new Date(isoDate + "T00:00:00.000Z");
  if (!Number.isFinite(next.getTime())) return "";
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

export function membershipWindow(start: string, months: number): { endDate: string; renewalFrom: string } {
  if (!DATE.test(start) || !Number.isSafeInteger(months) || months < 1) return { endDate: "", renewalFrom: "" };
  const source = new Date(start + "T00:00:00.000Z");
  const target = source.getUTCFullYear() * 12 + source.getUTCMonth() + months;
  const boundary = new Date(0);
  boundary.setUTCFullYear(Math.floor(target / 12), target % 12 + 1, 0);
  boundary.setUTCFullYear(Math.floor(target / 12), target % 12, Math.min(source.getUTCDate(), boundary.getUTCDate()));
  const anniversary = boundary.toISOString().slice(0, 10);
  const last = new Date(anniversary + "T00:00:00.000Z");
  last.setUTCDate(last.getUTCDate() - 1);
  const endDate = last.toISOString().slice(0, 10);
  return { endDate, renewalFrom: dayAfter(endDate) };
}

export function siteToday(timezone: string, instant: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(instant);
    const part = (type: string) => parts.find((item) => item.type === type)?.value;
    return `${part("year")}-${part("month")}-${part("day")}`;
  } catch {
    return "";
  }
}

export type ReceiptLocale = "fr" | "en";
export type ReceiptOperation = "registration" | "renewal" | "late-payment";

export function receiptRenewalFrom(
  receipt: Pick<ReceiptSummary, "endDate" | "recordedAt">,
  operation: ReceiptOperation,
  timeZone = MOROCCO_TIME_ZONE,
): string | undefined {
  if (operation === "late-payment") return undefined;
  const candidate = dayAfter(receipt.endDate);
  if (!candidate) return undefined;
  const recordedInstant = new Date(receipt.recordedAt);
  if (!Number.isFinite(recordedInstant.getTime())) return undefined;
  const collectionDay = siteToday(timeZone, recordedInstant);
  if (!collectionDay) return undefined;
  return candidate >= collectionDay ? candidate : undefined;
}

export const receiptLabels = {
  fr: {
    title: "Reçu d’encaissement",
    freeTitle: "Reçu d’inscription",
    member: "Membre",
    site: "Site",
    plan: "Formule",
    period: "Période",
    membershipEnds: "Fin d'abonnement",
    renewalFrom: "Renouvellement à partir du",
    amount: "Montant",
    receipt: "Reçu",
    free: "Formule gratuite",
    cash: "Espèces",
    whatsapp: "Envoyer le reçu WhatsApp",
    copy: "Copier le reçu",
    copied: "Reçu copié.",
    copyFailed: "Copie impossible. Sélectionnez le texte du reçu.",
    recorded: "Encaissé le",
    recordedFree: "Enregistré le",
    exempt: "Exonéré",
  },
  en: {
    title: "Cash receipt",
    freeTitle: "Free plan receipt",
    member: "Member",
    site: "Site",
    plan: "Plan",
    period: "Period",
    membershipEnds: "Membership ends",
    renewalFrom: "Renewal from",
    amount: "Amount",
    receipt: "Receipt",
    free: "Free plan",
    cash: "Cash",
    whatsapp: "Send WhatsApp Receipt",
    copy: "Copy Receipt",
    copied: "Receipt copied.",
    copyFailed: "Copy failed. Select the receipt text instead.",
    recorded: "Collected on",
    recordedFree: "Recorded on",
    exempt: "Exempt",
  },
} as const;

export function receiptAmountLine(receipt: ReceiptSummary, locale: ReceiptLocale): string {
  const amount = formatMad(receipt.amountMinor, locale === "fr" ? "," : ".");
  return receipt.exempt ? `${amount} (${receiptLabels[locale].free})` : amount;
}

function formatRecordedAt(receipt: ReceiptSummary, locale: ReceiptLocale, timeZone: string): string {
  return formatSiteDateTime(receipt.recordedAt, timeZone, locale === "fr" ? "fr-MA" : "en-GB");
}

export function receiptRecordedAt(receipt: ReceiptSummary, locale: ReceiptLocale, timeZone: string): string {
  return receipt.recordedAtText || formatRecordedAt(receipt, locale, timeZone);
}

export function withRecordedAtText(receipt: ReceiptSummary, locale: ReceiptLocale, timeZone: unknown): ReceiptSummary {
  const recordedAtText = typeof timeZone === "string" && timeZone ? formatRecordedAt(receipt, locale, timeZone) : "";
  return recordedAtText ? { ...receipt, recordedAtText } : receipt;
}

export function receiptText(
  receipt: ReceiptSummary,
  locale: ReceiptLocale,
  timeZone = MOROCCO_TIME_ZONE,
  operation: ReceiptOperation = "registration",
): string {
  const copy = receiptLabels[locale];
  const member = `${receipt.member.firstName} ${receipt.member.lastName} (${receipt.member.memberNumber})`;
  const plan = `${receipt.plan.name} · ${receipt.plan.durationMonths} ${locale === "fr" ? "mois" : "month(s)"}`;
  const period = `${formatSiteDate(receipt.startDate)} – ${formatSiteDate(receipt.endDate)}`;
  const renewalFrom = receiptRenewalFrom(receipt, operation, timeZone);
  const recorded = receiptRecordedAt(receipt, locale, timeZone);
  const title = receipt.exempt ? copy.freeTitle : copy.title;
  const recordedLabel = receipt.exempt ? copy.recordedFree : copy.recorded;
  const reference = receipt.paymentId
    ? `${copy.receipt} ${receipt.paymentId}`
    : `${copy.exempt} · ${receipt.exempt ? copy.free : copy.cash}`;
  return [
    `${title} — ${receipt.site.name}`,
    `${copy.member} : ${member}`,
    `${copy.plan} : ${plan}`,
    `${copy.period} : ${period}`,
    `${copy.membershipEnds} : ${formatSiteDate(receipt.endDate)}`,
    ...(renewalFrom ? [`${copy.renewalFrom} : ${formatSiteDate(renewalFrom)}`] : []),
    `${copy.amount} : ${receiptAmountLine(receipt, locale)}`,
    `${reference} · ${recordedLabel} ${recorded}`,
  ].join("\n");
}
